import { afterEach, describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import { createHandmadePrompt, runHandmade, runHandmadeCases } from "@/feature/handmade";
import type { Config } from "@/lib/project/config";
import {
    buildHandmadeNaiveRunner,
    findNextHandmadeTarget,
    formatHandmadeContents,
    HandmadeAbortError,
    readHandmadeBlock,
    requireHandmadeNaiveSource,
    saveHandmadeCase,
    type HandmadePrompt,
} from "@/lib/project/handmade";

let testRoot: string | undefined;

afterEach(async () => {
    if (testRoot !== undefined) {
        // A child process that just exited can keep its directory busy for a
        // moment on Windows, so retry instead of failing the test.
        await rm(testRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
        testRoot = undefined;
    }
});

function createConfig(
    options: { naive?: string; generate?: Partial<Config["generate"]> } = {},
): Config {
    return {
        source: {},
        alias: {},
        login: { open_browser: true, auto_login: true },
        submit: {
            confirm: true,
            wait: 3,
            open: true,
            watch: false,
            preview_lines: 5,
            presubmit_timeout: 30,
            presubmit_output_limit: 8,
            check_limit: true,
            fallback: "clip",
            browser_timeout: 120,
        },
        testcase: { folder: "test", filename: "sample-{}" },
        handmade: { filename: "handmade-{}" },
        generate: {
            gen: undefined,
            naive: options.naive,
            filename: "random-{}",
            count: 1,
            timeout: 10,
            stress_timeout: 10,
            output_limit: 64,
            parallel: true,
            ...options.generate,
        },
        run: { silent: false },
        test: {
            timeout: 10,
            memory: 1024,
            output_limit: 64,
            parallel: true,
            cache: false,
            error: 6,
            ignore_trailing_space: false,
            ignore_trailing_newline: false,
            show_stderr: "always",
            display_lines: 30,
            show_line_numbers: true,
            diff_background: "none",
        },
        languages: {
            echo: {
                source: "judge/*.{js,ts}",
                run: [process.execPath, "run", "{source}"],
            },
        },
        update: { enabled: true, interval: 259_200 },
        download: { show_sample: false },
        stash: {
            auto_stash: false,
            auto_apply: false,
            force: true,
            expire_days: 0,
            include: ["src/**/*", "judge/**/*", "test/**/*"],
        },
        progress: { osc: "auto" },
        template: { enable: false, exclude: [], mode: "overlay" },
    };
}

async function createRoot(): Promise<string> {
    testRoot = await mkdtemp(join(tmpdir(), "neoj-handmade-test-"));
    return testRoot;
}

interface FakePrompt extends HandmadePrompt {
    prompts: string[];
    writes: string[];
}

function createPrompt(lines: readonly (string | undefined)[]): FakePrompt {
    const queue = [...lines];
    const prompts: string[] = [];
    const writes: string[] = [];
    return {
        prompts,
        writes,
        write: (text) => {
            writes.push(text);
        },
        readLine: async (prompt) => {
            prompts.push(prompt);
            return queue.shift();
        },
    };
}

function targetFor(directory: string, baseName: string) {
    return {
        directory,
        baseName,
        inputPath: join(directory, `${baseName}.in`),
        outputPath: join(directory, `${baseName}.out`),
    };
}

describe("findNextHandmadeTarget", () => {
    it("uses the first number when the directory does not exist", async () => {
        const root = await createRoot();

        await expect(findNextHandmadeTarget(join(root, "test"), "handmade-{}")).resolves.toEqual({
            directory: join(root, "test"),
            baseName: "handmade-1",
            inputPath: join(root, "test", "handmade-1.in"),
            outputPath: join(root, "test", "handmade-1.out"),
        });
    });

    it("skips numbers used by either file and ignores unrelated names", async () => {
        const root = await createRoot();
        const directory = join(root, "test");
        await mkdir(directory, { recursive: true });
        await Bun.write(join(directory, "handmade-1.in"), "1");
        await Bun.write(join(directory, "handmade-2.out"), "2");
        await Bun.write(join(directory, "sample-1.in"), "3");

        const target = await findNextHandmadeTarget(directory, "handmade-{}");

        expect(target.baseName).toBe("handmade-3");
    });

    it("skips entries that only look like case files", async () => {
        const root = await createRoot();
        const directory = join(root, "test");
        await mkdir(join(directory, "handmade-1.in"), { recursive: true });

        const target = await findNextHandmadeTarget(directory, "handmade-{}");

        expect(target.baseName).toBe("handmade-2");
    });

    it("applies the configured pattern", async () => {
        const root = await createRoot();
        const directory = join(root, "test");
        await mkdir(directory, { recursive: true });
        await Bun.write(join(directory, "case-1.in"), "1");

        const target = await findNextHandmadeTarget(directory, "case-{}");

        expect(target.baseName).toBe("case-2");
    });

    it("rejects a pattern without a placeholder instead of looping", async () => {
        const root = await createRoot();

        await expect(findNextHandmadeTarget(join(root, "test"), "handmade")).rejects.toThrow(
            'The handmade file name pattern "handmade" must contain {}.',
        );
    });
});

describe("formatHandmadeContents", () => {
    it("joins lines with a trailing newline", () => {
        expect(formatHandmadeContents(["1 2", "3 4"])).toBe("1 2\n3 4\n");
    });

    it("writes an empty file for an empty block", () => {
        expect(formatHandmadeContents([])).toBe("");
    });
});

describe("readHandmadeBlock", () => {
    it("reads until a blank line and prompts before each line", async () => {
        const prompt = createPrompt(["1 2", "3 4", "", "5"]);

        await expect(readHandmadeBlock(prompt, (line) => `${line}> `)).resolves.toEqual([
            "1 2",
            "3 4",
        ]);
        expect(prompt.prompts).toEqual(["1> ", "2> ", "3> "]);
    });

    it("returns an empty block when the first line is blank", async () => {
        await expect(
            readHandmadeBlock(createPrompt(["", "x"]), (line) => `${line}> `),
        ).resolves.toEqual([]);
    });

    it("aborts when the input ends before the blank line", async () => {
        const prompt = createPrompt(["1 2", undefined]);

        await expect(readHandmadeBlock(prompt, (line) => `${line}> `)).rejects.toBeInstanceOf(
            HandmadeAbortError,
        );
    });
});

describe("buildHandmadeNaiveRunner", () => {
    it("reports a missing naive solution with the config key", () => {
        expect(() => requireHandmadeNaiveSource(createConfig())).toThrow(
            "neoj handmade --naive needs generate.naive",
        );
        expect(requireHandmadeNaiveSource(createConfig({ naive: "judge/naive.ts" }))).toBe(
            "judge/naive.ts",
        );
    });

    it("runs the naive solution and returns its raw output", async () => {
        const root = await realpath(await createRoot());
        await mkdir(join(root, "judge"), { recursive: true });
        await Bun.write(
            join(root, "judge", "naive.ts"),
            'const input = await Bun.stdin.text();\nprocess.stdout.write("answer:" + input.trim());\n',
        );
        const config = createConfig({ naive: "judge/naive.ts" });
        const runner = await buildHandmadeNaiveRunner({
            projectRoot: root,
            config,
            stderr: { write: () => true },
        });

        try {
            await expect(runner.run("1 2\n", "handmade-1")).resolves.toBe("answer:1 2");
        } finally {
            await runner.cleanup();
        }
    });

    it("reports a failing naive solution with its stderr", async () => {
        const root = await realpath(await createRoot());
        await mkdir(join(root, "judge"), { recursive: true });
        await Bun.write(
            join(root, "judge", "naive.ts"),
            'console.error("boom");\nprocess.exitCode = 2;\n',
        );
        const config = createConfig({ naive: "judge/naive.ts" });
        const runner = await buildHandmadeNaiveRunner({
            projectRoot: root,
            config,
            stderr: { write: () => true },
        });

        try {
            await expect(runner.run("1\n", "handmade-1")).rejects.toThrow(
                'Naive solution failed on "handmade-1" (exit code 2).\n\nboom',
            );
        } finally {
            await runner.cleanup();
        }
    });

    it("reports a timed-out naive solution", async () => {
        const root = await realpath(await createRoot());
        await mkdir(join(root, "judge"), { recursive: true });
        await Bun.write(join(root, "judge", "naive.ts"), "setInterval(() => {}, 1000);\n");
        const config = createConfig({
            naive: "judge/naive.ts",
            generate: { timeout: 0.05 },
        });
        const runner = await buildHandmadeNaiveRunner({
            projectRoot: root,
            config,
            stderr: { write: () => true },
        });

        try {
            await expect(runner.run("1\n", "handmade-1")).rejects.toThrow(
                'Naive solution timed out after 0.05 s on "handmade-1".',
            );
        } finally {
            await runner.cleanup();
        }
    });
});

describe("saveHandmadeCase", () => {
    it("creates the directory and writes both files", async () => {
        const root = await createRoot();
        const directory = join(root, "test");
        const target = await findNextHandmadeTarget(directory, "handmade-{}");

        await saveHandmadeCase(target, "1 2\n", "3\n");

        expect(await Bun.file(target.inputPath).text()).toBe("1 2\n");
        expect(await Bun.file(target.outputPath).text()).toBe("3\n");
    });

    it("writes only the input when no output is given", async () => {
        const root = await createRoot();
        const directory = join(root, "test");
        const target = await findNextHandmadeTarget(directory, "handmade-{}");

        await saveHandmadeCase(target, "1 2\n");

        expect(await Bun.file(target.inputPath).text()).toBe("1 2\n");
        expect(await Bun.file(target.outputPath).exists()).toBe(false);
    });

    it("does not replace existing files", async () => {
        const root = await createRoot();
        const directory = join(root, "test");
        await mkdir(directory, { recursive: true });
        await Bun.write(join(directory, "handmade-1.in"), "keep");
        const target = targetFor(directory, "handmade-1");

        await expect(saveHandmadeCase(target, "new\n", "out\n")).rejects.toThrow(
            'Test case "handmade-1" already exists',
        );
        expect(await Bun.file(join(directory, "handmade-1.in")).text()).toBe("keep");
        expect(await Bun.file(join(directory, "handmade-1.out")).exists()).toBe(false);
    });

    it("does not write the input file when the output path is occupied", async () => {
        const root = await createRoot();
        const directory = join(root, "test");
        await mkdir(join(directory, "handmade-1.out"), { recursive: true });
        const target = targetFor(directory, "handmade-1");

        await expect(saveHandmadeCase(target, "1\n", "2\n")).rejects.toThrow(
            'Test case "handmade-1" already exists',
        );
        expect(await Bun.file(target.inputPath).exists()).toBe(false);
    });
});

function createTerminal() {
    const source = new PassThrough() as PassThrough & {
        isTTY: boolean;
        setRawMode: () => void;
    };
    source.isTTY = true;
    source.setRawMode = () => {};
    const sink = new PassThrough() as PassThrough & { isTTY: boolean };
    sink.isTTY = true;
    const chunks: Buffer[] = [];
    sink.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
    });

    return { source, sink, chunks };
}

describe("createHandmadePrompt", () => {
    it("keeps the numbered gutter when a block is pasted at once", async () => {
        const root = await createRoot();
        const { source, sink, chunks } = createTerminal();
        const session = createHandmadePrompt(source, sink);

        try {
            const run = runHandmade({
                projectRoot: root,
                folder: "test",
                filename: "handmade-{}",
                prompt: session.prompt,
            });
            source.write("1 2\r\n3 4\r\n\r\n5\r\n\r\n");
            await run;
        } finally {
            session.close();
        }

        const output = Buffer.concat(chunks)
            .toString("utf8")
            .replace(/\r\n/gu, "\n")
            // oxlint-disable-next-line no-control-regex -- terminal sequences start with ESC
            .replace(/\u001B\[[0-9;?]*[ -/]*[@-~]/gu, "");
        expect(output).toContain("Input (handmade-1.in)\n  1 │ 1 2\n  2 │ 3 4\n");
        expect(output).toContain("Output (handmade-1.out)\n  1 │ 5\n");
        expect(await Bun.file(join(root, "test", "handmade-1.in")).text()).toBe("1 2\n3 4\n");
        expect(await Bun.file(join(root, "test", "handmade-1.out")).text()).toBe("5\n");
        expect(source.isPaused()).toBe(true);
    });

    it("erases the blank line that ends each block while keeping the file newline", async () => {
        const root = await createRoot();
        const { source, sink, chunks } = createTerminal();
        const session = createHandmadePrompt(source, sink);

        try {
            const run = runHandmade({
                projectRoot: root,
                folder: "test",
                filename: "handmade-{}",
                prompt: session.prompt,
            });
            source.write("5\r\n\r\n9\r\n\r\n");
            await run;
        } finally {
            session.close();
        }

        const output = Buffer.concat(chunks).toString("utf8");
        const eraseSequence = "\u001B[1A\r\u001B[2K";
        expect(output.split(eraseSequence).length - 1).toBe(2);
        expect(await Bun.file(join(root, "test", "handmade-1.in")).text()).toBe("5\n");
        expect(await Bun.file(join(root, "test", "handmade-1.out")).text()).toBe("9\n");
    });

    it("keeps one blank numbered line for an empty block", async () => {
        const root = await createRoot();
        const { source, sink, chunks } = createTerminal();
        const session = createHandmadePrompt(source, sink);

        try {
            const run = runHandmade({
                projectRoot: root,
                folder: "test",
                filename: "handmade-{}",
                prompt: session.prompt,
            });
            source.write("\r\n\r\n");
            await run;
        } finally {
            session.close();
        }

        const output = Buffer.concat(chunks).toString("utf8");
        const eraseSequence = "\u001B[1A\r\u001B[2K";
        expect(output.split(eraseSequence).length - 1).toBe(0);
        expect(output.split("  1 │ ").length - 1).toBe(2);
        expect(await Bun.file(join(root, "test", "handmade-1.in")).text()).toBe("");
        expect(await Bun.file(join(root, "test", "handmade-1.out")).text()).toBe("");
    });

    it("aborts on Ctrl-C and pauses the input", async () => {
        const { source, sink } = createTerminal();
        const session = createHandmadePrompt(source, sink);

        try {
            const run = readHandmadeBlock(session.prompt, (line) => `${line}> `);
            source.write("\u0003");
            await expect(run).rejects.toBeInstanceOf(HandmadeAbortError);
        } finally {
            session.close();
        }

        expect(source.isPaused()).toBe(true);
    });
});

describe("runHandmade", () => {
    it("writes the case into the configured folder and pattern", async () => {
        const root = await createRoot();
        const prompt = createPrompt(["1 2", "3 4", "", "9", ""]);

        const target = await runHandmade({
            projectRoot: root,
            folder: "cases",
            filename: "hand-{}",
            prompt,
        });

        expect(target.baseName).toBe("hand-1");
        expect(await Bun.file(join(root, "cases", "hand-1.in")).text()).toBe("1 2\n3 4\n");
        expect(await Bun.file(join(root, "cases", "hand-1.out")).text()).toBe("9\n");
        expect(prompt.prompts).toEqual(["  1 │ ", "  2 │ ", "  3 │ ", "  1 │ ", "  2 │ "]);
        expect(prompt.writes).toEqual(["Input (hand-1.in)\n", "\n", "Output (hand-1.out)\n"]);
    });

    it("writes only the input file with inputOnly", async () => {
        const root = await createRoot();
        const prompt = createPrompt(["1 2", "3 4", ""]);

        const target = await runHandmade({
            projectRoot: root,
            folder: "cases",
            filename: "hand-{}",
            inputOnly: true,
            prompt,
        });

        expect(target.baseName).toBe("hand-1");
        expect(await Bun.file(join(root, "cases", "hand-1.in")).text()).toBe("1 2\n3 4\n");
        expect(await Bun.file(join(root, "cases", "hand-1.out")).exists()).toBe(false);
        expect(prompt.prompts).toEqual(["  1 │ ", "  2 │ ", "  3 │ "]);
        expect(prompt.writes).toEqual(["Input (hand-1.in)\n"]);
    });

    it("computes the expected output with naive instead of prompting for it", async () => {
        const root = await createRoot();
        const prompt = createPrompt(["1 2", "3 4", ""]);
        const received: Array<{ input: string; baseName: string }> = [];

        const target = await runHandmade({
            projectRoot: root,
            folder: "cases",
            filename: "hand-{}",
            prompt,
            naive: async (input, baseName) => {
                received.push({ input, baseName });
                return "5\n7";
            },
        });

        expect(target.baseName).toBe("hand-1");
        expect(received).toEqual([{ input: "1 2\n3 4\n", baseName: "hand-1" }]);
        expect(await Bun.file(join(root, "cases", "hand-1.in")).text()).toBe("1 2\n3 4\n");
        expect(await Bun.file(join(root, "cases", "hand-1.out")).text()).toBe("5\n7");
        expect(prompt.prompts).toEqual(["  1 │ ", "  2 │ ", "  3 │ "]);
        expect(prompt.writes).toEqual([
            "Input (hand-1.in)\n",
            "\n",
            "Output (hand-1.out)\n",
            "  1 │ 5\n",
            "  2 │ 7\n",
        ]);
    });

    it("hides the trailing newline visually but keeps it in the file", async () => {
        const root = await createRoot();
        const prompt = createPrompt(["1", ""]);

        await runHandmade({
            projectRoot: root,
            folder: "test",
            filename: "handmade-{}",
            prompt,
            naive: async () => "5\r\n",
        });

        expect(await Bun.file(join(root, "test", "handmade-1.out")).text()).toBe("5\r\n");
        expect(prompt.writes).toEqual([
            "Input (handmade-1.in)\n",
            "\n",
            "Output (handmade-1.out)\n",
            "  1 │ 5\n",
        ]);
    });

    it("saves an empty output as empty and shows one blank numbered line", async () => {
        const root = await createRoot();
        const prompt = createPrompt([""]);

        await runHandmade({
            projectRoot: root,
            folder: "test",
            filename: "handmade-{}",
            prompt,
            naive: async () => "",
        });

        expect(await Bun.file(join(root, "test", "handmade-1.in")).text()).toBe("");
        expect(await Bun.file(join(root, "test", "handmade-1.out")).text()).toBe("");
        expect(prompt.writes).toEqual([
            "Input (handmade-1.in)\n",
            "\n",
            "Output (handmade-1.out)\n",
            "  1 │ \n",
        ]);
    });

    it("keeps the blank lines of a blank-only output", async () => {
        const root = await createRoot();
        const prompt = createPrompt(["1", ""]);

        await runHandmade({
            projectRoot: root,
            folder: "test",
            filename: "handmade-{}",
            prompt,
            naive: async () => "\n\n\n",
        });

        expect(await Bun.file(join(root, "test", "handmade-1.out")).text()).toBe("\n\n\n");
        expect(prompt.writes).toEqual([
            "Input (handmade-1.in)\n",
            "\n",
            "Output (handmade-1.out)\n",
            "  1 │ \n",
            "  2 │ \n",
            "  3 │ \n",
        ]);
    });

    it("rejects naive with inputOnly before prompting", async () => {
        const root = await createRoot();
        const prompt = createPrompt([""]);

        await expect(
            runHandmade({
                projectRoot: root,
                folder: "test",
                filename: "handmade-{}",
                prompt,
                inputOnly: true,
                naive: async () => "out\n",
            }),
        ).rejects.toThrow("neoj handmade --naive cannot be combined with --input.");
        expect(prompt.prompts).toEqual([]);
        expect(await readdir(root)).toEqual([]);
    });

    it("writes nothing when naive fails", async () => {
        const root = await createRoot();
        const prompt = createPrompt(["1 2", ""]);

        await expect(
            runHandmade({
                projectRoot: root,
                folder: "test",
                filename: "handmade-{}",
                prompt,
                naive: async () => {
                    throw new Error('Naive solution failed on "handmade-1" (exit code 1).');
                },
            }),
        ).rejects.toThrow("Naive solution failed");
        expect(await readdir(root)).toEqual([]);
    });

    it("writes nothing when the output block is aborted", async () => {
        const root = await createRoot();

        await expect(
            runHandmade({
                projectRoot: root,
                folder: "test",
                filename: "handmade-{}",
                prompt: createPrompt(["1 2", "", "9", undefined]),
            }),
        ).rejects.toBeInstanceOf(HandmadeAbortError);

        expect(await readdir(root)).toEqual([]);
    });

    it("uses the next free number instead of overwriting a case", async () => {
        const root = await createRoot();
        const directory = join(root, "test");
        await mkdir(directory, { recursive: true });
        await Bun.write(join(directory, "handmade-1.in"), "keep");

        const target = await runHandmade({
            projectRoot: root,
            folder: "test",
            filename: "handmade-{}",
            prompt: createPrompt(["", "", ""]),
        });

        expect(target.baseName).toBe("handmade-2");
        expect(await Bun.file(join(directory, "handmade-1.in")).text()).toBe("keep");
        expect(await Bun.file(join(directory, "handmade-2.in")).text()).toBe("");
        expect(await Bun.file(join(directory, "handmade-2.out")).text()).toBe("");
    });

    it("rejects a folder outside the project", async () => {
        const root = await createRoot();

        await expect(
            runHandmade({
                projectRoot: root,
                folder: "../outside",
                filename: "handmade-{}",
                prompt: createPrompt([""]),
            }),
        ).rejects.toThrow("testcase.folder must resolve to a directory inside the project");
    });

    it("rejects a folder that overlaps source.folder", async () => {
        const root = await createRoot();
        await mkdir(join(root, "src"));

        await expect(
            runHandmade({
                projectRoot: root,
                folder: "src",
                sourceFolder: "src",
                filename: "handmade-{}",
                prompt: createPrompt([""]),
            }),
        ).rejects.toThrow("testcase.folder and source.folder must not overlap");
    });
});

describe("runHandmadeCases", () => {
    it("creates the requested number of cases in order", async () => {
        const root = await createRoot();
        const prompt = createPrompt(["1", "", "10", "", "2", "", "20", "", "3", "", "30", ""]);

        const targets = await runHandmadeCases({
            projectRoot: root,
            folder: "test",
            filename: "hand-{}",
            prompt,
            count: 3,
        });

        expect(targets.map((target) => target.baseName)).toEqual(["hand-1", "hand-2", "hand-3"]);
        expect(await Bun.file(join(root, "test", "hand-1.in")).text()).toBe("1\n");
        expect(await Bun.file(join(root, "test", "hand-1.out")).text()).toBe("10\n");
        expect(await Bun.file(join(root, "test", "hand-2.out")).text()).toBe("20\n");
        expect(await Bun.file(join(root, "test", "hand-3.out")).text()).toBe("30\n");
    });

    it("keeps completed cases when a later case is cancelled", async () => {
        const root = await createRoot();
        const prompt = createPrompt(["1", "", "10", "", "2", "", undefined]);

        await expect(
            runHandmadeCases({
                projectRoot: root,
                folder: "test",
                filename: "hand-{}",
                prompt,
                count: 3,
            }),
        ).rejects.toBeInstanceOf(HandmadeAbortError);

        expect(await Bun.file(join(root, "test", "hand-1.in")).text()).toBe("1\n");
        expect(await Bun.file(join(root, "test", "hand-1.out")).text()).toBe("10\n");
        expect(await Bun.file(join(root, "test", "hand-2.in")).exists()).toBe(false);
        expect(await Bun.file(join(root, "test", "hand-2.out")).exists()).toBe(false);
        expect(await Bun.file(join(root, "test", "hand-3.in")).exists()).toBe(false);
    });
});
