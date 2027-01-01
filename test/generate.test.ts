import { afterEach, describe, expect, it } from "bun:test";
import { readdirSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { formatGeneratedCases, formatStressStopped } from "@/feature/generate";
import type { Config } from "@/lib/project/config";
import {
    findFreeCaseSpecs,
    GenerateInterruptedError,
    requireGenerateSettings,
    runGenerate,
} from "@/lib/project/generate";

let testRoot: string | undefined;

afterEach(async () => {
    if (testRoot !== undefined) {
        // A child process that just exited can keep its directory busy for a
        // moment on Windows, so retry instead of failing the test.
        await rm(testRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
        testRoot = undefined;
    }
});

async function createProject(): Promise<string> {
    testRoot = await mkdtemp(join(tmpdir(), "neoj-generate-"));
    // runGenerate realpaths the project root, so derive test expectations from
    // the same source: macOS resolves /var to /private/var and Windows may
    // return 8.3 short names for the temp directory.
    return realpath(testRoot);
}

function createConfig(options: {
    gen?: string;
    naive?: string;
    alias?: Config["alias"];
    source?: Config["source"];
    generate?: Partial<Config["generate"]>;
    languages?: Config["languages"];
    testcase?: Partial<Config["testcase"]>;
}): Config {
    return {
        source: options.source ?? {},
        alias: options.alias ?? {},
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
        testcase: { folder: "test", filename: "sample-{}", ...options.testcase },
        handmade: { filename: "handmade-{}" },
        generate: {
            gen: options.gen,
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
        languages:
            options.languages ??
            ({
                echo: {
                    source: "judge/*.{js,ts}",
                    run: [process.execPath, "run", "{source}"],
                },
                fail: {
                    source: "judge/fail/*.{js,ts}",
                    run: [process.execPath, "run", "{source}"],
                },
            } satisfies Config["languages"]),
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

function capture(options: { isTTY?: boolean; columns?: number } = {}): {
    stream: { write(chunk: string): boolean; isTTY?: boolean; columns?: number };
    text(): string;
} {
    let text = "";
    return {
        stream: {
            write(chunk: string) {
                text += chunk;
                return true;
            },
            isTTY: options.isTTY,
            columns: options.columns,
        },
        text() {
            return text;
        },
    };
}

/** Write a generator that prints `number` and a naive solution that echoes it. */
async function writeTools(
    projectRoot: string,
    options: {
        genExit?: number;
        naiveExit?: number;
        genHang?: boolean;
        naiveHang?: boolean;
    } = {},
): Promise<void> {
    await mkdir(join(projectRoot, "judge"), { recursive: true });
    await Bun.write(
        join(projectRoot, "judge", "gen.ts"),
        options.genHang
            ? "setInterval(() => {}, 1000);\n"
            : `if (process.argv[2] === undefined) throw new Error("missing seed");
console.log("seed " + process.argv[2]);
process.exitCode = ${options.genExit ?? 0};
`,
    );
    await Bun.write(
        join(projectRoot, "judge", "naive.ts"),
        options.naiveHang
            ? "setInterval(() => {}, 1000);\n"
            : `const input = await Bun.stdin.text();
console.log("answer " + input.trim());
process.exitCode = ${options.naiveExit ?? 0};
`,
    );
}

describe("requireGenerateSettings", () => {
    it("reports a missing generator with the config key", () => {
        expect(() => requireGenerateSettings(createConfig({}), false)).toThrow(
            "neoj generate needs generate.gen",
        );
        expect(() => requireGenerateSettings(createConfig({}), true)).toThrow(
            "neoj generate needs generate.gen",
        );
    });

    it("reports a missing naive solution unless input-only", () => {
        const config = createConfig({ gen: "judge/gen.ts" });
        expect(() => requireGenerateSettings(config, false)).toThrow("needs generate.naive");
        expect(requireGenerateSettings(config, true)).toEqual({
            gen: "judge/gen.ts",
            naive: undefined,
        });
    });

    it("keeps both settings when they are configured", () => {
        const config = createConfig({ gen: "judge/gen.ts", naive: "judge/naive.ts" });
        expect(requireGenerateSettings(config, false)).toEqual({
            gen: "judge/gen.ts",
            naive: "judge/naive.ts",
        });
    });
});

describe("findFreeCaseSpecs", () => {
    it("starts at 1 when the directory does not exist", async () => {
        const root = await createProject();

        await expect(findFreeCaseSpecs(join(root, "test"), "random-{}", 2)).resolves.toEqual([
            { number: 1, baseName: "random-1" },
            { number: 2, baseName: "random-2" },
        ]);
    });

    it("skips numbers used by either extension and continues the sequence", async () => {
        const root = await createProject();
        const directory = join(root, "test");
        await mkdir(directory, { recursive: true });
        await Bun.write(join(directory, "random-1.in"), "1");
        await Bun.write(join(directory, "random-2.out"), "2");

        await expect(findFreeCaseSpecs(directory, "random-{}", 2)).resolves.toEqual([
            { number: 3, baseName: "random-3" },
            { number: 4, baseName: "random-4" },
        ]);
    });

    it("avoids names that differ only by case", async () => {
        const root = await createProject();
        const directory = join(root, "test");
        await mkdir(directory, { recursive: true });
        await Bun.write(join(directory, "Random-1.in"), "1");

        await expect(findFreeCaseSpecs(directory, "random-{}", 1)).resolves.toEqual([
            { number: 2, baseName: "random-2" },
        ]);
    });

    it("applies the configured pattern", async () => {
        const root = await createProject();
        const directory = join(root, "test");
        await mkdir(directory, { recursive: true });
        await Bun.write(join(directory, "case-1.in"), "1");

        await expect(findFreeCaseSpecs(directory, "case-{}", 1)).resolves.toEqual([
            { number: 2, baseName: "case-2" },
        ]);
    });

    it("rejects a pattern without a placeholder instead of looping", async () => {
        const root = await createProject();

        await expect(findFreeCaseSpecs(join(root, "test"), "random", 1)).rejects.toThrow(
            'The generate file name pattern "random" must contain {}.',
        );
    });
});

describe("runGenerate", () => {
    it("creates numbered .in and .out pairs from gen and naive", async () => {
        const projectRoot = await createProject();
        await writeTools(projectRoot);
        const stderr = capture();

        const result = await runGenerate({
            projectRoot,
            config: createConfig({
                gen: "judge/gen.ts",
                naive: "judge/naive.ts",
                generate: { count: 2 },
            }),
            stderr: stderr.stream,
        });

        const directory = join(projectRoot, "test");
        expect(result.cases.map((testCase) => testCase.baseName)).toEqual(["random-1", "random-2"]);
        expect(await readFile(join(directory, "random-1.in"), "utf8")).toBe("seed 1\n");
        expect(await readFile(join(directory, "random-1.out"), "utf8")).toBe("answer seed 1\n");
        expect(await readFile(join(directory, "random-2.in"), "utf8")).toBe("seed 2\n");
        expect(await readFile(join(directory, "random-2.out"), "utf8")).toBe("answer seed 2\n");
        expect(readdirSyncNames(directory).sort()).toEqual([
            "random-1.in",
            "random-1.out",
            "random-2.in",
            "random-2.out",
        ]);
        expect(stderr.text()).toBe("");
    });

    it("creates only inputs with inputOnly and needs no naive solution", async () => {
        const projectRoot = await createProject();
        await writeTools(projectRoot);
        const stderr = capture();

        const result = await runGenerate({
            projectRoot,
            config: createConfig({ gen: "judge/gen.ts", naive: undefined }),
            inputOnly: true,
            stderr: stderr.stream,
        });

        const directory = join(projectRoot, "test");
        expect(result.cases).toEqual([
            {
                number: 1,
                baseName: "random-1",
                inputPath: join(directory, "random-1.in"),
                outputPath: undefined,
            },
        ]);
        expect(readdirSyncNames(directory)).toEqual(["random-1.in"]);
    });

    it("keeps the naive output as-is, including an empty output", async () => {
        const projectRoot = await createProject();
        await mkdir(join(projectRoot, "judge"), { recursive: true });
        await Bun.write(join(projectRoot, "judge", "gen.ts"), 'console.log("x");\n');
        await Bun.write(join(projectRoot, "judge", "naive.ts"), "");

        const result = await runGenerate({
            projectRoot,
            config: createConfig({ gen: "judge/gen.ts", naive: "judge/naive.ts" }),
        });

        expect(await readFile(result.cases[0]!.inputPath, "utf8")).toBe("x\n");
        expect(await readFile(result.cases[0]!.outputPath!, "utf8")).toBe("");
    });

    it("stops at the first tool failure and keeps completed cases", async () => {
        const projectRoot = await createProject();
        await writeTools(projectRoot);
        const directory = join(projectRoot, "test");
        // Force case 2 to fail while case 1 succeeds.
        await Bun.write(
            join(projectRoot, "judge", "gen.ts"),
            'if (process.argv[2] === "2") process.exit(3);\nconsole.log("seed " + process.argv[2]);\n',
        );

        await expect(
            runGenerate({
                projectRoot,
                config: createConfig({
                    gen: "judge/gen.ts",
                    naive: "judge/naive.ts",
                    generate: { count: 3, parallel: false },
                }),
            }),
        ).rejects.toThrow('Generator failed on "random-2" (exit code 3).');

        expect(readdirSyncNames(directory).sort()).toEqual(["random-1.in", "random-1.out"]);
    });

    it("reports the failing tool's stderr in the error", async () => {
        const projectRoot = await createProject();
        await writeTools(projectRoot, { naiveExit: 1 });
        await Bun.write(
            join(projectRoot, "judge", "naive.ts"),
            'console.error("boom");\nprocess.exit(1);\n',
        );

        await expect(
            runGenerate({
                projectRoot,
                config: createConfig({ gen: "judge/gen.ts", naive: "judge/naive.ts" }),
            }),
        ).rejects.toThrow('Naive solution failed on "random-1" (exit code 1).\n\nboom');
    });

    it("fails when the generator exceeds its time limit", async () => {
        const projectRoot = await createProject();
        await writeTools(projectRoot, { genHang: true });

        await expect(
            runGenerate({
                projectRoot,
                config: createConfig({
                    gen: "judge/gen.ts",
                    naive: "judge/naive.ts",
                    generate: { timeout: 0.2 },
                }),
            }),
        ).rejects.toThrow('Generator timed out after 0.2 s on "random-1".');
    });

    it("refuses to overwrite a case file that appears after the scan", async () => {
        const projectRoot = await createProject();
        await writeTools(projectRoot);
        const directory = join(projectRoot, "test");
        await Bun.write(
            join(projectRoot, "judge", "gen.ts"),
            `import { mkdirSync, writeFileSync } from "node:fs";
mkdirSync("test", { recursive: true });
writeFileSync("test/random-1.in", "existing");
console.log("seed " + process.argv[2]);
`,
        );

        await expect(
            runGenerate({
                projectRoot,
                config: createConfig({
                    gen: "judge/gen.ts",
                    naive: "judge/naive.ts",
                    generate: { count: 1, parallel: false },
                }),
            }),
        ).rejects.toThrow("Cannot write");

        expect(await readFile(join(directory, "random-1.in"), "utf8")).toBe("existing");
        expect(readdirSyncNames(directory).sort()).toEqual(["random-1.in"]);
    });

    it("stops a hanging compile when the signal is already aborted", async () => {
        const projectRoot = await createProject();
        await writeTools(projectRoot);
        const controller = new AbortController();
        controller.abort();
        const languages = {
            slow: {
                source: "judge/*.ts",
                compile: [process.execPath, "-e", "setInterval(() => {}, 1000)", "{outfile}"],
                run: [process.execPath, "{outfile}"],
            },
        } satisfies Config["languages"];

        await expect(
            runGenerate({
                projectRoot,
                config: createConfig({
                    gen: "judge/gen.ts",
                    naive: "judge/naive.ts",
                    languages,
                    generate: { count: 1, parallel: false },
                }),
                signal: controller.signal,
            }),
        ).rejects.toBeInstanceOf(GenerateInterruptedError);

        expect(await exists(join(projectRoot, ".neoj", "build"))).toBe(false);
    });

    it("stops when the generator exceeds the output limit", async () => {
        const projectRoot = await createProject();
        await writeTools(projectRoot);
        await Bun.write(
            join(projectRoot, "judge", "gen.ts"),
            'process.stdout.write("x".repeat(2 * 1024 * 1024));\n',
        );

        await expect(
            runGenerate({
                projectRoot,
                config: createConfig({
                    gen: "judge/gen.ts",
                    naive: "judge/naive.ts",
                    generate: { output_limit: 1 },
                }),
            }),
        ).rejects.toThrow('Generator exceeded the 1 MiB output limit on "random-1".');
    });

    it("reports a missing generator source file", async () => {
        const projectRoot = await createProject();

        await expect(
            runGenerate({
                projectRoot,
                config: createConfig({ gen: "judge/missing.ts", naive: "judge/naive.ts" }),
            }),
        ).rejects.toThrow('Generator source "judge/missing.ts" does not exist.');
    });

    it("removes incomplete files when the signal is already aborted", async () => {
        const projectRoot = await createProject();
        await writeTools(projectRoot);
        const directory = join(projectRoot, "test");
        const controller = new AbortController();
        controller.abort();

        await expect(
            runGenerate({
                projectRoot,
                config: createConfig({
                    gen: "judge/gen.ts",
                    naive: "judge/naive.ts",
                    generate: { count: 2, parallel: false },
                }),
                signal: controller.signal,
            }),
        ).rejects.toBeInstanceOf(GenerateInterruptedError);

        expect(readdirSyncNames(directory).sort()).toEqual([]);
    });

    it("aborts a hanging naive solution and removes only its partial files", async () => {
        const projectRoot = await createProject();
        await writeTools(projectRoot, { naiveHang: true });
        const directory = join(projectRoot, "test");
        const controller = new AbortController();
        // Abort once the first case's naive solution is hanging mid-run.
        setTimeout(() => controller.abort(), 150);

        await expect(
            runGenerate({
                projectRoot,
                config: createConfig({
                    gen: "judge/gen.ts",
                    naive: "judge/naive.ts",
                    generate: { count: 2, timeout: 30 },
                }),
                signal: controller.signal,
            }),
        ).rejects.toBeInstanceOf(GenerateInterruptedError);

        expect(readdirSyncNames(directory).sort()).toEqual([]);
    });

    it("reuses cached builds without leaving build directories behind", async () => {
        const projectRoot = await createProject();
        await writeTools(projectRoot);
        const stderr = capture();
        // A compiled language so the build cache has entries to keep.
        const languages = {
            bundled: {
                source: "judge/*.ts",
                compile: [process.execPath, "build", "--outfile", "{outfile}", "{source}"],
                run: [process.execPath, "{outfile}"],
            },
        } satisfies Config["languages"];
        const config = (count: number) =>
            createConfig({
                gen: "judge/gen.ts",
                naive: "judge/naive.ts",
                languages,
                generate: { count },
            });

        const first = await runGenerate({
            projectRoot,
            config: config(2),
            cache: true,
            stderr: stderr.stream,
        });
        const second = await runGenerate({
            projectRoot,
            config: config(2),
            cache: true,
            stderr: stderr.stream,
        });

        expect(first.cases[0]!.baseName).toBe("random-1");
        expect(second.cases[0]!.baseName).toBe("random-3");
        expect(await exists(join(projectRoot, ".neoj", "build"))).toBe(true);
        await runGenerate({ projectRoot, config: config(1) });
        expect(await readdir(join(projectRoot, ".neoj", "build"))).toEqual([]);
    });

    it("keeps only the cases whose output differs from the stress solution", async () => {
        const projectRoot = await createProject();
        await writeTools(projectRoot);
        await mkdir(join(projectRoot, "judge"), { recursive: true });
        await Bun.write(
            join(projectRoot, "judge", "stress.ts"),
            `const input = (await Bun.stdin.text()).trim();
if (input === "seed 2" || input === "seed 4") {
    console.log("wrong");
} else {
    console.log("answer " + input);
}
`,
        );
        const stderr = capture();

        const result = await runGenerate({
            projectRoot,
            config: createConfig({
                gen: "judge/gen.ts",
                naive: "judge/naive.ts",
                generate: { count: 2, parallel: false },
            }),
            stress: "judge/stress.ts",
            stderr: stderr.stream,
        });

        const directory = join(projectRoot, "test");
        expect(result.cases.map((testCase) => testCase.baseName)).toEqual(["random-2", "random-4"]);
        expect(result.attempts).toBe(4);
        expect(result.stressTimedOut).toBe(false);
        expect(await readFile(join(directory, "random-2.in"), "utf8")).toBe("seed 2\n");
        expect(await readFile(join(directory, "random-2.out"), "utf8")).toBe("answer seed 2\n");
        expect(readdirSyncNames(directory).sort()).toEqual([
            "random-2.in",
            "random-2.out",
            "random-4.in",
            "random-4.out",
        ]);
        expect(stderr.text()).toBe("");
    });

    it("uses source.default when --stress has no value", async () => {
        const projectRoot = await createProject();
        await writeTools(projectRoot);
        await mkdir(join(projectRoot, "judge"), { recursive: true });
        await Bun.write(
            join(projectRoot, "judge", "stress.ts"),
            'const input = await Bun.stdin.text();\nconsole.log("different");\n',
        );

        const result = await runGenerate({
            projectRoot,
            config: createConfig({
                gen: "judge/gen.ts",
                naive: "judge/naive.ts",
                source: { folder: "judge", default: "judge/stress.ts" },
                generate: { count: 1 },
            }),
            stress: true,
        });

        expect(result.cases.map((testCase) => testCase.baseName)).toEqual(["random-1"]);
        expect(result.attempts).toBe(1);
    });

    it("treats source.default as a literal path, not an alias", async () => {
        const projectRoot = await createProject();
        await writeTools(projectRoot);
        await mkdir(join(projectRoot, "judge"), { recursive: true });
        await Bun.write(
            join(projectRoot, "judge", "stress.ts"),
            'const input = await Bun.stdin.text();\nconsole.log("different");\n',
        );

        await expect(
            runGenerate({
                projectRoot,
                config: createConfig({
                    gen: "judge/gen.ts",
                    naive: "judge/naive.ts",
                    alias: { solution: "judge/stress.ts" },
                    source: { folder: "judge", default: "solution" },
                }),
                stress: true,
            }),
        ).rejects.toThrow('Stress solution "solution" does not exist.');
    });

    it("resolves the stress solution through an alias", async () => {
        const projectRoot = await createProject();
        await writeTools(projectRoot);
        await mkdir(join(projectRoot, "judge"), { recursive: true });
        await Bun.write(
            join(projectRoot, "judge", "stress.ts"),
            'const input = await Bun.stdin.text();\nconsole.log("different");\n',
        );

        const result = await runGenerate({
            projectRoot,
            config: createConfig({
                gen: "judge/gen.ts",
                naive: "judge/naive.ts",
                alias: { solution: "judge/stress.ts" },
                generate: { count: 1 },
            }),
            stress: "solution",
        });

        expect(result.cases.map((testCase) => testCase.baseName)).toEqual(["random-1"]);
    });

    it("compares outputs exactly instead of using the test tolerance", async () => {
        const projectRoot = await createProject();
        await mkdir(join(projectRoot, "judge"), { recursive: true });
        await Bun.write(join(projectRoot, "judge", "gen.ts"), 'console.log("0.5");\n');
        await Bun.write(join(projectRoot, "judge", "naive.ts"), 'console.log("1.000000");\n');
        await Bun.write(join(projectRoot, "judge", "stress.ts"), 'console.log("1.0000001");\n');

        const result = await runGenerate({
            projectRoot,
            config: createConfig({
                gen: "judge/gen.ts",
                naive: "judge/naive.ts",
                generate: { count: 1, parallel: false },
            }),
            stress: "judge/stress.ts",
        });

        expect(result.cases.map((testCase) => testCase.baseName)).toEqual(["random-1"]);
    });

    it("rejects --stress with --input", async () => {
        const projectRoot = await createProject();
        await writeTools(projectRoot);

        await expect(
            runGenerate({
                projectRoot,
                config: createConfig({ gen: "judge/gen.ts", naive: "judge/naive.ts" }),
                inputOnly: true,
                stress: "judge/naive.ts",
            }),
        ).rejects.toThrow(
            "neoj generate --stress compares outputs, so it cannot be combined with --input.",
        );
    });

    it("reports a missing source.default for a bare --stress", async () => {
        const projectRoot = await createProject();
        await writeTools(projectRoot);

        await expect(
            runGenerate({
                projectRoot,
                config: createConfig({ gen: "judge/gen.ts", naive: "judge/naive.ts" }),
                stress: true,
            }),
        ).rejects.toThrow(
            'neoj generate --stress needs a solution to compare with. Set source.default in neoj.toml, or pass a file or alias after --stress:\n\n  [source]\n  default = "judge/solution.cpp"',
        );
    });

    it("keeps cases where the stress solution fails and continues searching", async () => {
        const projectRoot = await createProject();
        await writeTools(projectRoot);
        const directory = join(projectRoot, "test");
        await Bun.write(
            join(projectRoot, "judge", "stress.ts"),
            `const input = (await Bun.stdin.text()).trim();
if (input === "seed 1") {
    console.log("answer " + input);
} else if (input === "seed 2") {
    console.error("boom");
    process.exit(1);
} else {
    console.log("wrong");
}
`,
        );

        const result = await runGenerate({
            projectRoot,
            config: createConfig({
                gen: "judge/gen.ts",
                naive: "judge/naive.ts",
                generate: { count: 2, parallel: false },
            }),
            stress: "judge/stress.ts",
        });

        expect(result.cases.map((testCase) => testCase.baseName)).toEqual(["random-2", "random-3"]);
        expect(result.cases[0]?.stressFailure).toBe("RE");
        expect(result.cases[1]?.stressFailure).toBeUndefined();
        expect(result.attempts).toBe(3);
        expect(result.stressTimedOut).toBe(false);
        expect(await readFile(join(directory, "random-2.in"), "utf8")).toBe("seed 2\n");
        expect(await readFile(join(directory, "random-2.out"), "utf8")).toBe("answer seed 2\n");
        expect(readdirSyncNames(directory).sort()).toEqual([
            "random-2.in",
            "random-2.out",
            "random-3.in",
            "random-3.out",
        ]);
    });

    it("keeps a case where the stress solution times out", async () => {
        const projectRoot = await createProject();
        await writeTools(projectRoot);
        const directory = join(projectRoot, "test");
        await Bun.write(
            join(projectRoot, "judge", "stress.ts"),
            'const input = await Bun.stdin.text();\nif (input.trim() === "seed 1") {\n    setInterval(() => {}, 1000);\n}\nconsole.log("wrong");\n',
        );

        const result = await runGenerate({
            projectRoot,
            config: createConfig({
                gen: "judge/gen.ts",
                naive: "judge/naive.ts",
                generate: { count: 1, parallel: false, timeout: 0.2 },
            }),
            stress: "judge/stress.ts",
        });

        expect(result.cases.map((testCase) => testCase.baseName)).toEqual(["random-1"]);
        expect(result.cases[0]?.stressFailure).toBe("TLE");
        expect(await readFile(join(directory, "random-1.out"), "utf8")).toBe("answer seed 1\n");
    });

    it("discards candidates whose naive solution fails in stress mode", async () => {
        const projectRoot = await createProject();
        await mkdir(join(projectRoot, "judge"), { recursive: true });
        await Bun.write(join(projectRoot, "judge", "gen.ts"), "console.log(process.argv[2]);\n");
        await Bun.write(
            join(projectRoot, "judge", "naive.ts"),
            'const input = await Bun.stdin.text();\nif (input.trim() === "1") {\n    process.exit(1);\n}\nconsole.log("answer " + input.trim());\n',
        );
        await Bun.write(join(projectRoot, "judge", "stress.ts"), 'console.log("different");\n');

        const result = await runGenerate({
            projectRoot,
            config: createConfig({
                gen: "judge/gen.ts",
                naive: "judge/naive.ts",
                generate: { count: 1, parallel: false },
            }),
            stress: "judge/stress.ts",
        });

        expect(result.cases.map((testCase) => testCase.baseName)).toEqual(["random-2"]);
        expect(result.attempts).toBe(2);
        expect(readdirSyncNames(join(projectRoot, "test")).sort()).toEqual([
            "random-2.in",
            "random-2.out",
        ]);
    });

    it("still stops when the generator fails in stress mode", async () => {
        const projectRoot = await createProject();
        await writeTools(projectRoot, { genExit: 1 });
        await Bun.write(join(projectRoot, "judge", "stress.ts"), 'console.log("different");\n');

        await expect(
            runGenerate({
                projectRoot,
                config: createConfig({
                    gen: "judge/gen.ts",
                    naive: "judge/naive.ts",
                    generate: { count: 1, parallel: false },
                }),
                stress: "judge/stress.ts",
            }),
        ).rejects.toThrow('Generator failed on "random-1" (exit code 1).');
    });

    it("stops when no differing case appears within stress_timeout", async () => {
        const projectRoot = await createProject();
        await mkdir(join(projectRoot, "judge"), { recursive: true });
        await Bun.write(
            join(projectRoot, "judge", "gen.ts"),
            'await Bun.sleep(80);\nconsole.log("same");\n',
        );
        await Bun.write(
            join(projectRoot, "judge", "naive.ts"),
            'const input = await Bun.stdin.text();\nconsole.log("answer " + input.trim());\n',
        );
        await Bun.write(
            join(projectRoot, "judge", "stress.ts"),
            'const input = await Bun.stdin.text();\nconsole.log("answer " + input.trim());\n',
        );

        const result = await runGenerate({
            projectRoot,
            config: createConfig({
                gen: "judge/gen.ts",
                naive: "judge/naive.ts",
                generate: { count: 3, parallel: false, stress_timeout: 0.05 },
            }),
            stress: "judge/stress.ts",
        });

        expect(result.cases).toEqual([]);
        expect(result.attempts).toBe(1);
        expect(result.stressTimedOut).toBe(true);
        expect(readdirSyncNames(join(projectRoot, "test"))).toEqual([]);
    });

    it("stops in-flight stress candidates as soon as count cases are saved", async () => {
        const projectRoot = await createProject();
        await mkdir(join(projectRoot, "judge"), { recursive: true });
        await Bun.write(
            join(projectRoot, "judge", "gen.ts"),
            `const seed = process.argv[2];
if (seed === "2") {
    await Bun.sleep(10_000);
}
console.log("seed " + seed);
`,
        );
        await Bun.write(
            join(projectRoot, "judge", "naive.ts"),
            "console.log((await Bun.stdin.text()).trim());\n",
        );
        await Bun.write(join(projectRoot, "judge", "stress.ts"), 'console.log("different");\n');

        const started = performance.now();
        const result = await runGenerate({
            projectRoot,
            config: createConfig({
                gen: "judge/gen.ts",
                naive: "judge/naive.ts",
                generate: { count: 2, parallel: true },
            }),
            jobs: 2,
            stress: "judge/stress.ts",
        });
        const elapsed = performance.now() - started;

        expect(result.cases.map((testCase) => testCase.baseName)).toEqual(["random-1", "random-3"]);
        expect(result.attempts).toBe(2);
        expect(result.stressTimedOut).toBe(false);
        expect(elapsed).toBeLessThan(5000);
        expect(readdirSyncNames(join(projectRoot, "test")).sort()).toEqual([
            "random-1.in",
            "random-1.out",
            "random-3.in",
            "random-3.out",
        ]);
    });

    it("keeps exactly count cases when every candidate differs", async () => {
        const projectRoot = await createProject();
        await writeTools(projectRoot);
        await mkdir(join(projectRoot, "judge"), { recursive: true });
        await Bun.write(
            join(projectRoot, "judge", "stress.ts"),
            'const input = await Bun.stdin.text();\nconsole.log("different");\n',
        );
        const stderr = capture();

        const result = await runGenerate({
            projectRoot,
            config: createConfig({
                gen: "judge/gen.ts",
                naive: "judge/naive.ts",
                generate: { count: 3, parallel: true },
            }),
            stress: "judge/stress.ts",
            stderr: stderr.stream,
        });

        const directory = join(projectRoot, "test");
        expect(result.cases.map((testCase) => testCase.baseName)).toEqual([
            "random-1",
            "random-2",
            "random-3",
        ]);
        expect(readdirSyncNames(directory).sort()).toEqual([
            "random-1.in",
            "random-1.out",
            "random-2.in",
            "random-2.out",
            "random-3.in",
            "random-3.out",
        ]);
    });
});

describe("generate report", () => {
    const cases = [
        {
            number: 2,
            baseName: "random-2",
            inputPath: "test/random-2.in",
            outputPath: "test/random-2.out",
        },
    ];

    it("reports the number of tried candidates after a stress run", () => {
        expect(formatGeneratedCases(cases, { inputOnly: false, attempts: 5 })).toBe(
            "Created 1 test case(s): random-2. Tried 5 candidate(s).",
        );
    });

    it("omits the names once the kept cases exceed the list limit", () => {
        expect(formatGeneratedCases(cases, { inputOnly: false, attempts: 9, listLimit: 0 })).toBe(
            "Created 1 test case(s). Tried 9 candidate(s).",
        );
    });

    it("reports the timeout and the cases kept so far", () => {
        expect(
            formatStressStopped(
                { directory: "test", cases, attempts: 5, stressTimedOut: true },
                { timeoutSeconds: 10 },
            ),
        ).toBe(
            "Stopped after 10 s without a new differing case: kept 1 test case(s): random-2. Tried 5 candidate(s). Raise generate.stress_timeout to search longer.",
        );
    });

    it("reports the cases kept because the stress solution failed", () => {
        const failed = [
            ...cases,
            {
                number: 3,
                baseName: "random-3",
                inputPath: "test/random-3.in",
                outputPath: "test/random-3.out",
                stressFailure: "TLE" as const,
            },
        ];
        expect(formatGeneratedCases(failed, { inputOnly: false, attempts: 6 })).toBe(
            "Created 2 test case(s): random-2, random-3. Tried 6 candidate(s). Kept 1 case(s) where the stress solution failed: random-3 (TLE).",
        );
        expect(
            formatStressStopped(
                { directory: "test", cases: failed, attempts: 6, stressTimedOut: true },
                { timeoutSeconds: 10, listLimit: 0 },
            ),
        ).toBe(
            "Stopped after 10 s without a new differing case: kept 2 test case(s). Tried 6 candidate(s). Kept 1 case(s) where the stress solution failed. Raise generate.stress_timeout to search longer.",
        );
    });

    it("reports a timeout that kept no case", () => {
        expect(
            formatStressStopped(
                { directory: "test", cases: [], attempts: 3, stressTimedOut: true },
                { timeoutSeconds: 0.05 },
            ),
        ).toBe(
            "Stopped after 0.05 s without a new differing case: no test case was kept. Tried 3 candidate(s). Raise generate.stress_timeout to search longer.",
        );
    });
});

function readdirSyncNames(directory: string): string[] {
    try {
        return readdirSync(directory);
    } catch {
        return [];
    }
}
async function exists(path: string): Promise<boolean> {
    try {
        await realpath(path);
        return true;
    } catch {
        return false;
    }
}
