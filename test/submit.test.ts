import { afterEach, describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AtCoderTurnstileError } from "@neoj/api/atcoder";
import { ShareOjApiError } from "@neoj/api/shareoj";

import {
    describeAtCoderFallback,
    describeCodeforcesSubmitUnavailable,
    describeShareOjSubmissionError,
    describeSubmissionSize,
    formatSubmitPreview,
    getAtCoderFallbackReason,
    getOfflineSubmitWarnings,
    prepareSubmissionSource,
    resolveFallbackPlan,
    resolveBridgeLanguageId,
    resolveSubmitLanguage,
    runSubmit,
    splitSourceLines,
    waitBeforeSubmit,
    type SubmissionTarget,
} from "@/feature/submit";
import type { TestLanguage } from "@/lib/judge/test-runner";
import type { Config } from "@/lib/project/config";
import type { ProblemMetadata } from "@/lib/project/problem-metadata";
import { createAnsiStyles } from "@/lib/util/ansi";

const originalCwd = process.cwd();
let testRoot: string | undefined;

afterEach(async () => {
    process.chdir(originalCwd);
    if (testRoot !== undefined) {
        await rm(testRoot, { recursive: true, force: true, maxRetries: 3 });
        testRoot = undefined;
    }
});

function createCapture(): {
    stream: { write(chunk: string): boolean; isTTY?: boolean };
    text(): string;
} {
    let text = "";
    return {
        stream: {
            write(chunk: string) {
                text += chunk;
                return true;
            },
        },
        text: () => text,
    };
}

function createLanguage(overrides: Partial<TestLanguage> = {}): TestLanguage {
    return {
        key: "cpp",
        sourcePatterns: ["src/*.cpp"],
        compile: undefined,
        run: ["{outfile}"],
        timeoutSeconds: undefined,
        memoryMiB: undefined,
        cacheFiles: [],
        presubmit: undefined,
        submit: {},
        ...overrides,
    };
}

function createConfig(overrides: Partial<Config["submit"]> = {}): Config {
    return {
        source: { default: "src/main.cpp" },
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
            ...overrides,
        },
        testcase: { folder: "test", filename: "sample-{}" },
        handmade: { filename: "handmade-{}" },
        generate: {
            gen: undefined,
            naive: undefined,
            filename: "random-{}",
            count: 1,
            timeout: 10,
            stress_timeout: 10,
            output_limit: 64,
            parallel: true,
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
            cpp: {
                source: "src/*.cpp",
                run: ["{outfile}"],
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

function setSubmitLanguage(config: Config, languageId = "5001"): Config {
    const cpp = config.languages.cpp;
    if (cpp === undefined) {
        throw new Error("test setup is missing the cpp language");
    }

    cpp.submit = { atcoder: languageId };
    return config;
}

function setSubmitLanguages(
    config: Config,
    languages: Partial<Record<"atcoder" | "codeforces" | "yukicoder" | "shareoj", string>>,
): Config {
    const cpp = config.languages.cpp;
    if (cpp === undefined) {
        throw new Error("test setup is missing the cpp language");
    }

    cpp.submit = { ...cpp.submit, ...languages };
    return config;
}

async function createProject(
    options: {
        problemUrl?: string;
        contestrange?: { start: string; end: string };
        problemKey?: { platform: string; slug: string };
    } = {},
): Promise<string> {
    testRoot = await mkdtemp(join(tmpdir(), "neoj-submit-test-"));
    await Bun.write(join(testRoot, "neoj.toml"), "");
    await mkdir(join(testRoot, "src"), { recursive: true });
    await Bun.write(join(testRoot, "src", "main.cpp"), "int main() { return 0; }\n");
    if (options.problemUrl !== undefined || options.problemKey !== undefined) {
        await mkdir(join(testRoot, ".neoj"), { recursive: true });
        await Bun.write(
            join(testRoot, ".neoj", "problem.json"),
            `${JSON.stringify({
                ...(options.problemUrl === undefined ? {} : { url: options.problemUrl }),
                ...(options.problemKey === undefined ? {} : { key: options.problemKey }),
                ...(options.contestrange === undefined
                    ? {}
                    : { contestrange: options.contestrange }),
            })}\n`,
        );
    }

    return testRoot;
}

function createFakeTarget(
    options: {
        languages?: { id: string; name: string; group?: string; version?: string }[];
        submit?: (
            source: string,
            languageId: string,
        ) => Promise<{
            submissionId: string | undefined;
            submissionUrl: string;
        }>;
        warnings?: string[];
        platform?: "atcoder" | "yukicoder" | "shareoj";
    } = {},
): SubmissionTarget & {
    submitted: { source: string; languageId: string }[];
    prepared: number;
} {
    const submitted: { source: string; languageId: string }[] = [];
    let prepared = 0;
    return {
        platform: options.platform ?? "atcoder",
        displayName: "AtCoder",
        submitted,
        get prepared() {
            return prepared;
        },
        async prepare() {
            prepared += 1;
            return options.warnings ?? [];
        },
        async getLanguages() {
            return (
                options.languages ?? [
                    { id: "5001", name: "C++ 20", group: "C++" },
                    { id: "5002", name: "Python", version: "3.11" },
                ]
            );
        },
        async submit(source, languageId) {
            submitted.push({ source, languageId });
            if (options.submit !== undefined) {
                return await options.submit(source, languageId);
            }
            return {
                submissionId: "123456",
                submissionUrl: "https://atcoder.jp/contests/abc300/submissions/123456",
            };
        },
    };
}

describe("splitSourceLines and preview", () => {
    it("normalizes CRLF and ignores a final newline", () => {
        expect(splitSourceLines("a\r\nb\r\n")).toEqual(["a", "b"]);
        expect(splitSourceLines("a\rb")).toEqual(["a", "b"]);
        expect(splitSourceLines("")).toEqual([]);
    });

    it("shows the whole text when it fits in two blocks", () => {
        const text = ["1", "2", "3", "4"].join("\n");
        expect(formatSubmitPreview(text, 2)).toEqual(["1 │ 1", "2 │ 2", "3 │ 3", "4 │ 4"]);
    });

    it("shows the head and tail with real line numbers and an ellipsis", () => {
        const lines = Array.from({ length: 11 }, (_, index) => `L${index + 1}`);
        const preview = formatSubmitPreview(lines.join("\n"), 2);

        expect(preview).toEqual([" 1 │ L1", " 2 │ L2", "...", "10 │ L10", "11 │ L11"]);
    });

    it("dims line numbers only when styles are enabled", () => {
        expect(formatSubmitPreview("a\nb", 5, createAnsiStyles(true))).toEqual([
            "\u001B[2m1\u001B[0m \u001B[2m│\u001B[0m a",
            "\u001B[2m2\u001B[0m \u001B[2m│\u001B[0m b",
        ]);
        expect(formatSubmitPreview("a\nb", 5, createAnsiStyles(false))).toEqual(["1 │ a", "2 │ b"]);
    });

    it("describes the line count and byte size", () => {
        expect(describeSubmissionSize("a\nb\n")).toBe("2 line(s), 4 B");
        expect(describeSubmissionSize("")).toBe("0 line(s), 0 B");
    });
});

describe("waitBeforeSubmit", () => {
    it("writes one plain line when standard error is not a terminal", async () => {
        const capture = createCapture();
        const delays: number[] = [];

        await waitBeforeSubmit(2.5, {
            stream: capture.stream,
            sleep: async (milliseconds) => {
                delays.push(milliseconds);
            },
        });

        expect(capture.text()).toBe("Waiting 2.5 seconds before submitting...\n");
        expect(delays).toEqual([2500]);
    });

    it("draws a countdown bar on a terminal", async () => {
        const capture = createCapture();
        capture.stream.isTTY = true;
        const delays: number[] = [];

        await waitBeforeSubmit(0.3, {
            stream: capture.stream,
            intervalMs: 100,
            sleep: async (milliseconds) => {
                delays.push(milliseconds);
            },
        });

        expect(delays).toEqual([100, 100, 100]);
        expect(capture.text()).toContain("Submitting in 0.3s [");
        expect(capture.text()).toContain("Submitting in 0.2s [");
        expect(capture.text()).toContain("Submitting in 0.1s [");
        expect(capture.text().endsWith("\r\u001B[K")).toBe(true);
    });

    it("does nothing for zero seconds", async () => {
        const capture = createCapture();
        await waitBeforeSubmit(0, { stream: capture.stream });
        expect(capture.text()).toBe("");
    });
});

describe("resolveSubmitLanguage", () => {
    const language = createLanguage({ submit: { atcoder: "5001" } });

    it("prefers the explicit platform language", async () => {
        await expect(
            resolveSubmitLanguage(language, "atcoder", "6001", async () => {
                throw new Error("should not fetch");
            }),
        ).resolves.toBe("6001");
    });

    it("uses the configured platform language", async () => {
        await expect(
            resolveSubmitLanguage(language, "atcoder", undefined, async () => {
                throw new Error("should not fetch");
            }),
        ).resolves.toBe("5001");
    });

    it("lists the candidates when no language is configured", async () => {
        await expect(
            resolveSubmitLanguage(createLanguage(), "atcoder", undefined, async () => [
                { id: "5001", name: "C++ 20", group: "C++" },
                { id: "5002", name: "Python", version: "3.11" },
            ]),
        ).rejects.toThrow(
            "languages.cpp.submit.atcoder is not set. Set it to one of:\n  - 5001: C++ 20 (C++)\n  - 5002: Python (3.11)",
        );
    });
});

describe("prepareSubmissionSource", () => {
    it("reads the source file when no presubmit command is configured", async () => {
        const root = await createProject();
        const sourcePath = join(root, "src", "main.cpp");

        await expect(
            prepareSubmissionSource({
                projectRoot: root,
                source: { absolutePath: sourcePath, relativePath: "src/main.cpp" },
                language: createLanguage(),
                timeoutSeconds: 5,
                platform: "atcoder",
                problemUrl: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
            }),
        ).resolves.toBe("int main() { return 0; }\n");
    });

    it("runs the presubmit command with the documented environment", async () => {
        const root = await createProject();
        const sourcePath = join(root, "src", "main.cpp");
        const script = join(root, "presubmit.mjs");
        await Bun.write(
            script,
            [
                'import { readFileSync, writeFileSync } from "node:fs";',
                'const source = readFileSync(process.argv[2], "utf8");',
                "writeFileSync(",
                "  process.argv[3],",
                '  `${process.env.NEOJ_PLATFORM}/${process.env.NEOJ_LANGUAGE}/${process.env.NEOJ_PROBLEM_URL}\\n${process.argv[3].endsWith(".cpp") ? "cpp" : "other"}\\n${source}`,',
                ");",
            ].join("\n"),
        );

        const content = await prepareSubmissionSource({
            projectRoot: root,
            source: { absolutePath: sourcePath, relativePath: "src/main.cpp" },
            language: createLanguage({
                presubmit: [process.execPath, script, "{source}", "{outfile}"],
            }),
            timeoutSeconds: 5,
            platform: "atcoder",
            problemUrl: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
        });

        expect(content).toContain("atcoder/cpp/https://atcoder.jp/contests/abc300/tasks/abc300_a");
        expect(content).toContain("\ncpp\n");
        expect(content).toContain("int main() { return 0; }");
        await expect(readFile(sourcePath, "utf8")).resolves.toBe("int main() { return 0; }\n");
    });

    it("uses standard output when the command does not write {outfile}", async () => {
        const root = await createProject();
        const sourcePath = join(root, "src", "main.cpp");
        const script = join(root, "presubmit.mjs");
        await Bun.write(script, 'process.stdout.write("from stdout\\n");');

        await expect(
            prepareSubmissionSource({
                projectRoot: root,
                source: { absolutePath: sourcePath, relativePath: "src/main.cpp" },
                language: createLanguage({
                    presubmit: [process.execPath, script],
                }),
                timeoutSeconds: 5,
                platform: "yukicoder",
                problemUrl: "https://yukicoder.me/problems/no/480",
            }),
        ).resolves.toBe("from stdout\n");
    });

    it("reports the command's standard error when it fails", async () => {
        const root = await createProject();
        const script = join(root, "presubmit.mjs");
        await Bun.write(script, 'process.stderr.write("compile error\\n"); process.exit(3);');

        await expect(
            prepareSubmissionSource({
                projectRoot: root,
                source: {
                    absolutePath: join(root, "src", "main.cpp"),
                    relativePath: "src/main.cpp",
                },
                language: createLanguage({
                    presubmit: [process.execPath, script],
                }),
                timeoutSeconds: 5,
                platform: "atcoder",
                problemUrl: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
            }),
        ).rejects.toThrow("The presubmit command failed (exit code 3).\ncompile error");
    });

    it("stops a presubmit command that floods its output", async () => {
        const root = await createProject();
        const script = join(root, "presubmit.mjs");
        await Bun.write(script, 'process.stdout.write("x".repeat(2 * 1024 * 1024));');

        await expect(
            prepareSubmissionSource({
                projectRoot: root,
                source: {
                    absolutePath: join(root, "src", "main.cpp"),
                    relativePath: "src/main.cpp",
                },
                language: createLanguage({
                    presubmit: [process.execPath, script],
                }),
                timeoutSeconds: 5,
                outputLimitBytes: 1024 * 1024,
                platform: "atcoder",
                problemUrl: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
            }),
        ).rejects.toThrow("The presubmit command produced too much output.");
    });

    it("rejects an empty result", async () => {
        const root = await createProject();
        const script = join(root, "presubmit.mjs");
        await Bun.write(script, "");

        await expect(
            prepareSubmissionSource({
                projectRoot: root,
                source: {
                    absolutePath: join(root, "src", "main.cpp"),
                    relativePath: "src/main.cpp",
                },
                language: createLanguage({
                    presubmit: [process.execPath, script],
                }),
                timeoutSeconds: 5,
                platform: "atcoder",
                problemUrl: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
            }),
        ).rejects.toThrow("The presubmit command produced no output.");
    });
});

describe("getOfflineSubmitWarnings", () => {
    const atCoderUrl = "https://atcoder.jp/contests/abc300/tasks/abc300_a";

    it("warns about AtCoder Daily Training", () => {
        const adtUrl =
            "https://atcoder.jp/contests/adt_easy_20250101_1/tasks/adt_easy_20250101_1_a";
        const metadata: ProblemMetadata = {
            url: adtUrl,
        };

        expect(
            getOfflineSubmitWarnings({
                platform: "atcoder",
                problemUrl: adtUrl,
                metadata,
            }),
        ).toHaveLength(1);
    });

    it("warns outside the recorded contest window", () => {
        const metadata: ProblemMetadata = {
            url: atCoderUrl,
            contestrange: {
                start: "2026-01-01T00:00:00Z",
                end: "2026-01-02T00:00:00Z",
            },
        };

        const warnings = getOfflineSubmitWarnings({
            platform: "atcoder",
            problemUrl: atCoderUrl,
            metadata,
            now: Temporal.Instant.from("2026-02-01T00:00:00Z"),
        });

        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain("contest window");
    });

    it("does not warn inside the contest window or for yukicoder", () => {
        const metadata: ProblemMetadata = {
            url: atCoderUrl,
            contestrange: {
                start: "2026-01-01T00:00:00Z",
                end: "2026-01-02T00:00:00Z",
            },
        };

        expect(
            getOfflineSubmitWarnings({
                platform: "atcoder",
                problemUrl: atCoderUrl,
                metadata,
                now: Temporal.Instant.from("2026-01-01T12:00:00Z"),
            }),
        ).toEqual([]);
        expect(
            getOfflineSubmitWarnings({
                platform: "yukicoder",
                problemUrl: "https://yukicoder.me/problems/no/480",
                metadata: { url: "https://yukicoder.me/problems/no/480" },
            }),
        ).toEqual([]);
    });
});

describe("getAtCoderFallbackReason", () => {
    const atCoderUrl = "https://atcoder.jp/contests/abc300/tasks/abc300_a";
    const now = Temporal.Instant.from("2026-02-01T00:00:00Z");

    it("reports a contest that has ended", () => {
        const metadata: ProblemMetadata = {
            url: atCoderUrl,
            contestrange: {
                start: "2026-01-01T00:00:00Z",
                end: "2026-01-02T00:00:00Z",
            },
        };

        expect(getAtCoderFallbackReason({ problemUrl: atCoderUrl, metadata, now })).toEqual({
            kind: "ended",
            endTime: "2026-01-02T00:00:00Z",
        });
    });

    it("reports a permanent contest with a year-3000 end date", () => {
        const metadata: ProblemMetadata = {
            url: atCoderUrl,
            contestrange: {
                start: "2019-01-01T00:00:00Z",
                end: "3000-01-01T00:00:00Z",
            },
        };

        expect(getAtCoderFallbackReason({ problemUrl: atCoderUrl, metadata, now })).toEqual({
            kind: "permanent",
        });
    });

    it("reports a contest that has not started", () => {
        const metadata: ProblemMetadata = {
            url: atCoderUrl,
            contestrange: {
                start: "2026-03-01T00:00:00Z",
                end: "2026-03-02T00:00:00Z",
            },
        };

        expect(getAtCoderFallbackReason({ problemUrl: atCoderUrl, metadata, now })).toEqual({
            kind: "not-started",
            startTime: "2026-03-01T00:00:00Z",
        });
    });

    it("reports an AtCoder Daily Training contest from the URL alone", () => {
        const url = "https://atcoder.jp/contests/adt_easy_20250101_1/tasks/adt_easy_20250101_1_a";

        expect(getAtCoderFallbackReason({ problemUrl: url, metadata: { url }, now })).toEqual({
            kind: "daily-training",
        });
    });

    it("returns nothing inside the window, without a window, or with a malformed window", () => {
        const insideWindow: ProblemMetadata = {
            url: atCoderUrl,
            contestrange: {
                start: "2026-01-01T00:00:00Z",
                end: "2026-03-01T00:00:00Z",
            },
        };
        const malformed: ProblemMetadata = {
            url: atCoderUrl,
            contestrange: { start: "not-a-time", end: "2026-03-01T00:00:00Z" },
        };

        expect(
            getAtCoderFallbackReason({ problemUrl: atCoderUrl, metadata: insideWindow, now }),
        ).toBeUndefined();
        expect(
            getAtCoderFallbackReason({
                problemUrl: atCoderUrl,
                metadata: { url: atCoderUrl },
                now,
            }),
        ).toBeUndefined();
        expect(
            getAtCoderFallbackReason({ problemUrl: atCoderUrl, metadata: malformed, now }),
        ).toBeUndefined();
    });

    it("describes each reason", () => {
        expect(describeAtCoderFallback({ kind: "ended", endTime: "2026-01-02T00:00:00Z" })).toBe(
            "The AtCoder contest ended at 2026-01-02T00:00:00Z, so automatic submission is likely blocked by Cloudflare. Submit from the browser.",
        );
        expect(describeAtCoderFallback({ kind: "permanent" })).toBe(
            "This is a permanent AtCoder contest (it ends in 3000), so automatic submission is likely blocked by Cloudflare. Submit from the browser.",
        );
        expect(
            describeAtCoderFallback({ kind: "not-started", startTime: "2026-03-01T00:00:00Z" }),
        ).toBe(
            "The AtCoder contest has not started yet (it starts at 2026-03-01T00:00:00Z), so automatic submission cannot work. Submit from the browser after it starts.",
        );
        expect(describeAtCoderFallback({ kind: "daily-training" })).toBe(
            "This is an AtCoder Daily Training contest, where automatic submission is likely blocked by Turnstile/Cloudflare. Submit from the browser.",
        );
    });
});

describe("resolveFallbackPlan", () => {
    it("reads the configured mode and the browser flags", () => {
        expect(resolveFallbackPlan("clip", undefined)).toBe("clip");
        expect(resolveFallbackPlan("userscript", undefined)).toBe("userscript");
        expect(resolveFallbackPlan("userscript-clip", undefined)).toBe("userscript-clip");
        expect(resolveFallbackPlan(false, undefined)).toBe("attempt");
        expect(resolveFallbackPlan("clip", true)).toBe("userscript");
        expect(resolveFallbackPlan(false, true)).toBe("userscript");
        expect(resolveFallbackPlan("userscript", false)).toBe("clip");
        expect(resolveFallbackPlan("userscript-clip", false)).toBe("clip");
        expect(resolveFallbackPlan(false, false)).toBe("attempt");
    });
});

describe("resolveBridgeLanguageId", () => {
    const language: TestLanguage = {
        key: "cpp",
        sourcePatterns: ["src/*.cpp"],
        compile: undefined,
        run: ["{outfile}"],
        timeoutSeconds: undefined,
        memoryMiB: undefined,
        cacheFiles: [],
        presubmit: undefined,
        submit: {},
    };

    it("prefers the flag, then the language configuration", () => {
        expect(resolveBridgeLanguageId(language, "atcoder", " 5002 ")).toBe("5002");
        expect(
            resolveBridgeLanguageId(
                { ...language, submit: { atcoder: "5001", codeforces: "89" } },
                "atcoder",
                undefined,
            ),
        ).toBe("5001");
        expect(
            resolveBridgeLanguageId(
                { ...language, submit: { atcoder: "5001", codeforces: "89" } },
                "codeforces",
                undefined,
            ),
        ).toBe("89");
    });

    it("explains how to set a missing language ID", () => {
        expect(() => resolveBridgeLanguageId(language, "atcoder", undefined)).toThrow(
            "languages.cpp.submit.atcoder is not set.",
        );
        expect(() => resolveBridgeLanguageId(language, "codeforces", undefined)).toThrow(
            "languages.cpp.submit.codeforces is not set.",
        );
    });
});

describe("runSubmit", () => {
    const problemUrl = "https://atcoder.jp/contests/abc300/tasks/abc300_a";
    const fallbackNow = Temporal.Instant.from("2026-02-01T00:00:00Z");

    it("shows the preview and stops without contacting the platform in dry-run mode", async () => {
        const root = await createProject({ problemUrl });
        const stdout = createCapture();
        const stderr = createCapture();
        const warnings: string[] = [];
        let targetCreated = false;

        const result = await runSubmit({
            projectRoot: root,
            config: createConfig(),
            cwd: root,
            dryRun: true,
            waitSeconds: 30,
            yes: true,
            stdout: stdout.stream,
            stderr: stderr.stream,
            dependencies: {
                createTarget: async () => {
                    targetCreated = true;
                    return createFakeTarget();
                },
                warn: (message) => warnings.push(message),
            },
        });

        expect(result).toEqual({ status: "dry-run" });
        expect(targetCreated).toBe(false);
        expect(stderr.text()).toBe("");
        expect(stdout.text()).toContain("Submitting src/main.cpp (languages.cpp, AtCoder)");
        expect(stdout.text()).toContain("1 │ int main() { return 0; }");
    });

    it("supports dry-run for a Codeforces problem without contacting the platform", async () => {
        const root = await createProject({
            problemUrl: "https://codeforces.com/contest/1900/problem/B",
        });
        const stdout = createCapture();
        const warnings: string[] = [];

        const result = await runSubmit({
            projectRoot: root,
            config: createConfig(),
            cwd: root,
            dryRun: true,
            waitSeconds: 30,
            yes: true,
            stdout: stdout.stream,
            stderr: createCapture().stream,
            dependencies: { warn: (message) => warnings.push(message) },
        });

        expect(result).toEqual({ status: "dry-run" });
        expect(stdout.text()).toContain("Submitting src/main.cpp (languages.cpp, Codeforces)");
        expect(warnings).toEqual([]);
    });

    it("copies the source to the clipboard when no problem URL is recorded", async () => {
        const root = await createProject();
        const stdout = createCapture();
        const copies: string[] = [];
        const infos: string[] = [];
        let targetCreated = false;
        let confirmed = false;

        const result = await runSubmit({
            projectRoot: root,
            config: createConfig(),
            cwd: root,
            waitSeconds: 30,
            stdout: stdout.stream,
            stderr: createCapture().stream,
            dependencies: {
                copyToClipboard: async (text) => {
                    copies.push(text);
                    return true;
                },
                info: (message) => infos.push(message),
                createTarget: async () => {
                    targetCreated = true;
                    return createFakeTarget();
                },
                confirm: async () => {
                    confirmed = true;
                    return true;
                },
            },
        });

        expect(result).toEqual({ status: "copied" });
        expect(copies).toEqual(["int main() { return 0; }\n"]);
        expect(infos).toContain("Copied the source to the clipboard for manual submission.");
        expect(targetCreated).toBe(false);
        expect(confirmed).toBe(false);
        expect(stdout.text()).toContain("Copying src/main.cpp (languages.cpp, blank workspace)");
    });

    it("names the blank workspace key when copying", async () => {
        const root = await createProject({
            problemKey: { platform: "blank", slug: "scratch" },
        });
        const stdout = createCapture();
        const copies: string[] = [];

        const result = await runSubmit({
            projectRoot: root,
            config: createConfig(),
            cwd: root,
            stdout: stdout.stream,
            stderr: createCapture().stream,
            dependencies: {
                copyToClipboard: async (text) => {
                    copies.push(text);
                    return true;
                },
            },
        });

        expect(result).toEqual({ status: "copied" });
        expect(copies).toEqual(["int main() { return 0; }\n"]);
        expect(stdout.text()).toContain('blank workspace "blank/scratch"');
    });

    it("does not copy in dry-run mode in a blank workspace", async () => {
        const root = await createProject();
        const stdout = createCapture();
        let copied = false;

        const result = await runSubmit({
            projectRoot: root,
            config: createConfig(),
            cwd: root,
            dryRun: true,
            stdout: stdout.stream,
            stderr: createCapture().stream,
            dependencies: {
                copyToClipboard: async () => {
                    copied = true;
                    return true;
                },
            },
        });

        expect(result).toEqual({ status: "dry-run" });
        expect(copied).toBe(false);
        expect(stdout.text()).toContain("Copying src/main.cpp (languages.cpp, blank workspace)");
    });

    it("fails when the clipboard is unavailable in a blank workspace", async () => {
        const root = await createProject();

        await expect(
            runSubmit({
                projectRoot: root,
                config: createConfig(),
                cwd: root,
                stdout: createCapture().stream,
                stderr: createCapture().stream,
                dependencies: { copyToClipboard: async () => false },
            }),
        ).rejects.toThrow("Could not copy the source to the clipboard.");
    });

    it("rejects --platform-language in a blank workspace", async () => {
        const root = await createProject();

        await expect(
            runSubmit({
                projectRoot: root,
                config: createConfig(),
                cwd: root,
                platformLanguage: "5001",
                stdout: createCapture().stream,
                stderr: createCapture().stream,
            }),
        ).rejects.toThrow(
            "--platform-language cannot be used in a blank workspace because there is no platform",
        );
    });

    it("rejects --browser outside an AtCoder or Codeforces workspace", async () => {
        const root = await createProject();

        await expect(
            runSubmit({
                projectRoot: root,
                config: createConfig(),
                cwd: root,
                browser: true,
                stdout: createCapture().stream,
                stderr: createCapture().stream,
            }),
        ).rejects.toThrow("--browser is only available for AtCoder and Codeforces submissions.");
    });

    it("runs presubmit with the blank platform and an empty problem URL", async () => {
        const root = await createProject();
        const script = join(root, "presubmit.mjs");
        await Bun.write(
            script,
            "process.stdout.write(`${process.env.NEOJ_PLATFORM}/${process.env.NEOJ_PROBLEM_URL}`);",
        );
        const config = createConfig();
        const cpp = config.languages.cpp;
        if (cpp === undefined) {
            throw new Error("test setup is missing the cpp language");
        }
        cpp.presubmit = [process.execPath, script];
        const copies: string[] = [];

        const result = await runSubmit({
            projectRoot: root,
            config,
            cwd: root,
            stdout: createCapture().stream,
            stderr: createCapture().stream,
            dependencies: {
                copyToClipboard: async (text) => {
                    copies.push(text);
                    return true;
                },
            },
        });

        expect(result).toEqual({ status: "copied" });
        expect(copies).toEqual(["blank/"]);
    });

    it("skips the platform size limit in a blank workspace", async () => {
        const root = await createProject();
        await Bun.write(join(root, "src", "main.cpp"), largeSource(128 * 1024 + 1));
        const copies: string[] = [];

        const result = await runSubmit({
            projectRoot: root,
            config: createConfig({ check_limit: true }),
            cwd: root,
            stdout: createCapture().stream,
            stderr: createCapture().stream,
            dependencies: {
                copyToClipboard: async (text) => {
                    copies.push(text);
                    return true;
                },
            },
        });

        expect(result).toEqual({ status: "copied" });
        expect(copies).toHaveLength(1);
    });

    it("refuses to submit to Codeforces and copies for the browser", async () => {
        const root = await createProject({
            problemUrl: "https://codeforces.com/contest/1900/problem/B",
        });
        const config = createConfig({ wait: 0, open: false });
        let targetCreated = false;
        let confirmed = false;
        const copies: string[] = [];

        await expect(
            runSubmit({
                projectRoot: root,
                config,
                cwd: root,
                waitSeconds: 0,
                yes: false,
                stdout: createCapture().stream,
                stderr: createCapture().stream,
                dependencies: {
                    createTarget: async () => {
                        targetCreated = true;
                        return createFakeTarget();
                    },
                    confirm: async () => {
                        confirmed = true;
                        return true;
                    },
                    copyToClipboard: async (text) => {
                        copies.push(text);
                        return true;
                    },
                },
            }),
        ).rejects.toThrow(
            'Codeforces rejects automated submissions, so "neoj submit" cannot post to it directly. Open https://codeforces.com/contest/1900/submit in your browser and submit from there, or set submit.fallback = "userscript" to submit through the neoj userscript.',
        );
        expect(copies).toEqual(["int main() { return 0; }\n"]);
        expect(targetCreated).toBe(false);
        expect(confirmed).toBe(false);
    });

    it("builds the Codeforces guidance message from the problem URL", () => {
        expect(
            describeCodeforcesSubmitUnavailable("https://codeforces.com/problemset/problem/1900/B"),
        ).toBe(
            'Codeforces rejects automated submissions, so "neoj submit" cannot post to it directly. Open https://codeforces.com/contest/1900/submit in your browser and submit from there, or set submit.fallback = "userscript" to submit through the neoj userscript.',
        );
    });

    it("hands a Codeforces problem to the browser userscript", async () => {
        const root = await createProject({
            problemUrl: "https://codeforces.com/problemset/problem/1900/B",
        });
        const config = createConfig({ wait: 0, fallback: "userscript" });
        setSubmitLanguages(config, { codeforces: "89" });
        const seen: Array<{
            platform: string;
            contestId: string;
            problemIndex: string;
            submitUrl: string;
            languageId: string;
        }> = [];

        const result = await runSubmit({
            projectRoot: root,
            config,
            cwd: root,
            waitSeconds: 0,
            yes: true,
            stdout: createCapture().stream,
            stderr: createCapture().stream,
            dependencies: {
                bridge: async (options) => {
                    seen.push({
                        platform: options.platform,
                        contestId: options.contestId,
                        problemIndex: options.platform === "codeforces" ? options.problemIndex : "",
                        submitUrl: options.submitUrl,
                        languageId: options.languageId,
                    });
                    return {
                        submissionId: undefined,
                        submissionUrl: "https://codeforces.com/contest/1900/my",
                    };
                },
            },
        });

        expect(seen).toEqual([
            {
                platform: "codeforces",
                contestId: "1900",
                problemIndex: "B",
                submitUrl: "https://codeforces.com/contest/1900/submit",
                languageId: "89",
            },
        ]);
        expect(result).toEqual({
            status: "submitted",
            submissionId: undefined,
            submissionUrl: "https://codeforces.com/contest/1900/my",
        });
    });

    it("waits before handing a Codeforces problem to the browser userscript", async () => {
        const root = await createProject({
            problemUrl: "https://codeforces.com/problemset/problem/1900/B",
        });
        const config = createConfig({ wait: 2.5, fallback: "userscript" });
        setSubmitLanguages(config, { codeforces: "89" });
        const stderr = createCapture();
        let stderrAtBridge = "";

        const result = await runSubmit({
            projectRoot: root,
            config,
            cwd: root,
            waitSeconds: 2.5,
            yes: true,
            stdout: createCapture().stream,
            stderr: stderr.stream,
            dependencies: {
                bridge: async () => {
                    stderrAtBridge = stderr.text();
                    return {
                        submissionId: undefined,
                        submissionUrl: "https://codeforces.com/contest/1900/my",
                    };
                },
            },
        });

        expect(stderrAtBridge).toBe("Waiting 2.5 seconds before submitting...\n");
        expect(result.status).toBe("submitted");
    });

    it("rejects --platform-language together with --dry-run", async () => {
        const root = await createProject({ problemUrl });

        await expect(
            runSubmit({
                projectRoot: root,
                config: createConfig(),
                cwd: root,
                dryRun: true,
                platformLanguage: "5001",
            }),
        ).rejects.toThrow("--dry-run cannot be combined with --platform-language.");
    });

    /** A comment-only source of exactly `bytes` UTF-8 bytes. */
    function largeSource(bytes: number): string {
        const prefix = "// ";
        return `${prefix}${"x".repeat(bytes - prefix.length - 1)}\n`;
    }

    it("refuses a source over the platform limit, even in dry-run mode", async () => {
        const root = await createProject({ problemUrl: "https://yukicoder.me/problems/no/480" });
        await Bun.write(join(root, "src", "main.cpp"), largeSource(128 * 1024 + 1));
        const config = createConfig({ wait: 0 });
        setSubmitLanguages(config, { yukicoder: "5001" });
        let targetCreated = false;
        const dependencies = {
            createTarget: async () => {
                targetCreated = true;
                return createFakeTarget({ platform: "yukicoder" });
            },
        };

        await expect(
            runSubmit({
                projectRoot: root,
                config,
                cwd: root,
                dryRun: true,
                waitSeconds: 0,
                stdout: createCapture().stream,
                stderr: createCapture().stream,
                dependencies,
            }),
        ).rejects.toThrow(
            "The source is 128.0 KiB (131,073 bytes), over the yukicoder limit of 128 KiB (131,072 bytes). Shorten it by at least 1 B, or pass --ignore-limit to submit anyway.",
        );
        expect(targetCreated).toBe(false);
    });

    it("accepts a source that exactly meets the limit", async () => {
        const root = await createProject({ problemUrl: "https://yukicoder.me/problems/no/480" });
        await Bun.write(join(root, "src", "main.cpp"), largeSource(128 * 1024));
        const config = createConfig({ wait: 0, open: false });
        setSubmitLanguages(config, { yukicoder: "5001" });

        const result = await runSubmit({
            projectRoot: root,
            config,
            cwd: root,
            waitSeconds: 0,
            yes: true,
            stdout: createCapture().stream,
            stderr: createCapture().stream,
            dependencies: { createTarget: async () => createFakeTarget({ platform: "yukicoder" }) },
        });

        expect(result.status).toBe("submitted");
    });

    it("submits an oversized source when --ignore-limit is given", async () => {
        const root = await createProject({ problemUrl: "https://yukicoder.me/problems/no/480" });
        await Bun.write(join(root, "src", "main.cpp"), largeSource(128 * 1024 + 1));
        const config = createConfig({ wait: 0, open: false });
        setSubmitLanguages(config, { yukicoder: "5001" });
        const infos: string[] = [];

        const result = await runSubmit({
            projectRoot: root,
            config,
            cwd: root,
            waitSeconds: 0,
            yes: true,
            ignoreLimit: true,
            stdout: createCapture().stream,
            stderr: createCapture().stream,
            dependencies: {
                createTarget: async () => createFakeTarget({ platform: "yukicoder" }),
                info: (message) => infos.push(message),
            },
        });

        expect(result.status).toBe("submitted");
        expect(infos).toContain(
            "Skipped the source size check (--ignore-limit): 128.0 KiB for a 128 KiB limit.",
        );
    });

    it("submits an oversized source when submit.check_limit is false", async () => {
        const root = await createProject({ problemUrl: "https://yukicoder.me/problems/no/480" });
        await Bun.write(join(root, "src", "main.cpp"), largeSource(128 * 1024 + 1));
        const config = createConfig({ wait: 0, open: false, check_limit: false });
        setSubmitLanguages(config, { yukicoder: "5001" });
        const infos: string[] = [];

        const result = await runSubmit({
            projectRoot: root,
            config,
            cwd: root,
            waitSeconds: 0,
            yes: true,
            stdout: createCapture().stream,
            stderr: createCapture().stream,
            dependencies: {
                createTarget: async () => createFakeTarget({ platform: "yukicoder" }),
                info: (message) => infos.push(message),
            },
        });

        expect(result.status).toBe("submitted");
        expect(infos).toContain(
            "Skipped the source size check (submit.check_limit = false): 128.0 KiB for a 128 KiB limit.",
        );
    });

    it("submits after confirmation and opens the submission URL", async () => {
        const root = await createProject({ problemUrl });
        const stdout = createCapture();
        const target = createFakeTarget();
        const opened: string[] = [];
        const infos: string[] = [];
        const config = createConfig({ wait: 0 });
        setSubmitLanguage(config);

        const result = await runSubmit({
            projectRoot: root,
            config,
            cwd: root,
            waitSeconds: 0,
            stdout: stdout.stream,
            stderr: createCapture().stream,
            dependencies: {
                createTarget: async () => target,
                confirm: async () => true,
                openInBrowser: async (url) => {
                    opened.push(url);
                    return true;
                },
                info: (message) => infos.push(message),
            },
        });

        expect(result.status).toBe("submitted");
        expect(result.submissionId).toBe("123456");
        expect(target.submitted).toEqual([
            { source: "int main() { return 0; }\n", languageId: "5001" },
        ]);
        expect(opened).toEqual(["https://atcoder.jp/contests/abc300/submissions/123456"]);
        expect(infos).toContain("Submitted to AtCoder (ID: 123456).");
        expect(stdout.text()).toContain("https://atcoder.jp/contests/abc300/submissions/123456");
    });

    it("returns cancelled without submitting when the confirmation is declined", async () => {
        const root = await createProject({ problemUrl });
        const target = createFakeTarget();
        const infos: string[] = [];

        const result = await runSubmit({
            projectRoot: root,
            config: createConfig(),
            cwd: root,
            waitSeconds: 0,
            stdout: createCapture().stream,
            stderr: createCapture().stream,
            dependencies: {
                createTarget: async () => target,
                confirm: async () => false,
                info: (message) => infos.push(message),
            },
        });

        expect(result).toEqual({ status: "cancelled" });
        expect(target.submitted).toEqual([]);
        expect(infos).toEqual(["Submission cancelled."]);
    });

    it("treats a cancelled login as a normal exit", async () => {
        const root = await createProject({ problemUrl });
        const infos: string[] = [];

        const result = await runSubmit({
            projectRoot: root,
            config: createConfig(),
            cwd: root,
            waitSeconds: 0,
            yes: true,
            stdout: createCapture().stream,
            stderr: createCapture().stream,
            dependencies: {
                createTarget: async () => undefined,
                info: (message) => infos.push(message),
            },
        });

        expect(result).toEqual({ status: "cancelled" });
        expect(infos).toEqual(["Login cancelled."]);
    });

    it("submits a ShareOJ contest problem through the API", async () => {
        const originalLocalAppData = process.env.LOCALAPPDATA;
        const dataRoot = await mkdtemp(join(tmpdir(), "neoj-submit-shareoj-"));
        process.env.LOCALAPPDATA = dataRoot;
        const originalFetch = globalThis.fetch;
        const bodies: unknown[] = [];
        globalThis.fetch = Object.assign(
            async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
                const url = String(input);
                if (url === "https://api.share-oj.net/my/submissions") {
                    bodies.push(JSON.parse(String(init?.body)));
                    return new Response(
                        JSON.stringify({ id: "7f4a5126-a79a-47a0-a523-4f476156ba7e" }),
                        { status: 202, headers: { "Content-Type": "application/json" } },
                    );
                }
                throw new Error(`Unexpected fetch: ${url}`);
            },
            { preconnect: originalFetch.preconnect },
        ) as typeof fetch;
        try {
            const { installMemoryAuthStore } = await import("./helpers/mock-auth-store");
            const { saveAuth } = await import("@/lib/auth");
            installMemoryAuthStore();
            await saveAuth("shareoj", {
                method: "password",
                accessToken: "tok",
                refreshToken: "ref",
                expiresAt: Temporal.Instant.fromEpochMilliseconds(
                    Date.now() + 3_600_000,
                ).toString(),
            });

            const root = await createProject({
                problemUrl: "https://www.share-oj.net/contests/6hxOlRWKFEHO8PdlMXxVPN/A",
                problemKey: {
                    platform: "shareoj",
                    slug: "3sBzHki3excsv1h6ecBczO",
                },
            });
            const stdout = createCapture();
            const config = createConfig({ wait: 0, open: false });
            setSubmitLanguages(config, { shareoj: "cpp23-gcc" });

            const result = await runSubmit({
                projectRoot: root,
                config,
                cwd: root,
                waitSeconds: 0,
                yes: true,
                stdout: stdout.stream,
                stderr: createCapture().stream,
            });

            expect(result).toEqual({
                status: "submitted",
                submissionId: "7f4a5126-a79a-47a0-a523-4f476156ba7e",
                submissionUrl:
                    "https://www.share-oj.net/contests/6hxOlRWKFEHO8PdlMXxVPN/my-submissions/3sBzHki3excsv1h6ecBczO",
            });
            expect(bodies).toEqual([
                {
                    contestId: "dc6fc9dd-4019-463a-a486-12c3fc10af59",
                    problemId: "7f4a5126-a79a-47a0-a523-4f476156ba7e",
                    runtime: "cpp23-gcc",
                    source: "int main() { return 0; }\n",
                },
            ]);
        } finally {
            globalThis.fetch = originalFetch;
            process.env.LOCALAPPDATA = originalLocalAppData;
            await rm(dataRoot, { recursive: true, force: true, maxRetries: 3 });
        }
    });

    it("asks the user to join a ShareOJ contest before submitting", async () => {
        const originalLocalAppData = process.env.LOCALAPPDATA;
        const dataRoot = await mkdtemp(join(tmpdir(), "neoj-submit-shareoj-"));
        process.env.LOCALAPPDATA = dataRoot;
        const originalFetch = globalThis.fetch;
        globalThis.fetch = Object.assign(
            async (input: Parameters<typeof fetch>[0]) => {
                const url = String(input);
                if (url === "https://api.share-oj.net/my/submissions") {
                    return new Response(
                        JSON.stringify({ error: "contest_participation_required" }),
                        { status: 409, headers: { "Content-Type": "application/json" } },
                    );
                }
                throw new Error(`Unexpected fetch: ${url}`);
            },
            { preconnect: originalFetch.preconnect },
        ) as typeof fetch;
        try {
            const { installMemoryAuthStore } = await import("./helpers/mock-auth-store");
            const { saveAuth } = await import("@/lib/auth");
            installMemoryAuthStore();
            await saveAuth("shareoj", {
                method: "password",
                accessToken: "tok",
                refreshToken: "ref",
                expiresAt: Temporal.Instant.fromEpochMilliseconds(
                    Date.now() + 3_600_000,
                ).toString(),
            });

            const root = await createProject({
                problemUrl: "https://www.share-oj.net/contests/6hxOlRWKFEHO8PdlMXxVPN/A",
                problemKey: {
                    platform: "shareoj",
                    slug: "3sBzHki3excsv1h6ecBczO",
                },
            });
            const config = createConfig({ wait: 0, open: false });
            setSubmitLanguages(config, { shareoj: "cpp23-gcc" });

            await expect(
                runSubmit({
                    projectRoot: root,
                    config,
                    cwd: root,
                    waitSeconds: 0,
                    yes: true,
                    stdout: createCapture().stream,
                    stderr: createCapture().stream,
                }),
            ).rejects.toThrow(
                "Join the ShareOJ contest on the website before submitting: https://www.share-oj.net/contests/6hxOlRWKFEHO8PdlMXxVPN/A",
            );
        } finally {
            globalThis.fetch = originalFetch;
            process.env.LOCALAPPDATA = originalLocalAppData;
            await rm(dataRoot, { recursive: true, force: true, maxRetries: 3 });
        }
    });

    it("lists languages when the platform language is not configured", async () => {
        const root = await createProject({ problemUrl });

        await expect(
            runSubmit({
                projectRoot: root,
                config: createConfig(),
                cwd: root,
                waitSeconds: 0,
                yes: true,
                stdout: createCapture().stream,
                stderr: createCapture().stream,
                dependencies: {
                    createTarget: async () => createFakeTarget(),
                },
            }),
        ).rejects.toThrow(
            "languages.cpp.submit.atcoder is not set. Set it to one of:\n  - 5001: C++ 20 (C++)\n  - 5002: Python (3.11)",
        );
    });

    it("does not copy the source when an ordinary submission fails", async () => {
        const root = await createProject({ problemUrl });
        let copied = false;
        const config = createConfig({ wait: 0 });
        setSubmitLanguage(config);

        await expect(
            runSubmit({
                projectRoot: root,
                config,
                cwd: root,
                waitSeconds: 0,
                yes: true,
                stdout: createCapture().stream,
                stderr: createCapture().stream,
                dependencies: {
                    createTarget: async () =>
                        createFakeTarget({
                            submit: async () => {
                                throw new Error("submission rejected");
                            },
                        }),
                    copyToClipboard: async () => {
                        copied = true;
                        return true;
                    },
                },
            }),
        ).rejects.toThrow("submission rejected");

        expect(copied).toBe(false);
    });

    it("skips an ended AtCoder contest and copies for the browser", async () => {
        const root = await createProject({
            problemUrl,
            contestrange: {
                start: "2026-01-01T00:00:00Z",
                end: "2026-01-02T00:00:00Z",
            },
        });
        const stdout = createCapture();
        const copies: string[] = [];
        const warnings: string[] = [];
        const config = createConfig({ wait: 0 });
        setSubmitLanguage(config);

        await expect(
            runSubmit({
                projectRoot: root,
                config,
                cwd: root,
                waitSeconds: 0,
                now: fallbackNow,
                yes: true,
                stdout: stdout.stream,
                stderr: createCapture().stream,
                dependencies: {
                    createTarget: async () => {
                        throw new Error("should not create a target");
                    },
                    copyToClipboard: async (text) => {
                        copies.push(text);
                        return true;
                    },
                    warn: (message) => warnings.push(message),
                },
            }),
        ).rejects.toThrow(
            "The AtCoder contest ended at 2026-01-02T00:00:00Z, so automatic submission is likely blocked by Cloudflare. Submit from the browser.",
        );

        expect(stdout.text()).toContain("1 │ int main() { return 0; }");
        expect(copies).toEqual(["int main() { return 0; }\n"]);
        expect(warnings).toContain(
            "Copied the source to the clipboard so you can submit it in the browser.",
        );
    });

    it("copies the presubmit output when an ended AtCoder contest falls back", async () => {
        const root = await createProject({
            problemUrl,
            contestrange: {
                start: "2026-01-01T00:00:00Z",
                end: "2026-01-02T00:00:00Z",
            },
        });
        const script = join(root, "presubmit.mjs");
        await Bun.write(script, 'process.stdout.write("prepared for submit\\n");');
        const copies: string[] = [];
        const config = createConfig({ wait: 0 });
        setSubmitLanguage(config);
        const cpp = config.languages.cpp;
        if (cpp === undefined) {
            throw new Error("test setup is missing the cpp language");
        }
        cpp.presubmit = [process.execPath, script];

        await expect(
            runSubmit({
                projectRoot: root,
                config,
                cwd: root,
                waitSeconds: 0,
                now: fallbackNow,
                yes: true,
                stdout: createCapture().stream,
                stderr: createCapture().stream,
                dependencies: {
                    copyToClipboard: async (text) => {
                        copies.push(text);
                        return true;
                    },
                },
            }),
        ).rejects.toThrow("The AtCoder contest ended at");

        expect(copies).toEqual(["prepared for submit\n"]);
    });

    it("hands an ended AtCoder contest to the browser userscript", async () => {
        const root = await createProject({
            problemUrl,
            contestrange: {
                start: "2026-01-01T00:00:00Z",
                end: "2026-01-02T00:00:00Z",
            },
        });
        const config = setSubmitLanguage(createConfig({ fallback: "userscript", wait: 0 }));
        const info: string[] = [];
        const copies: string[] = [];
        const bridgeOptions: Array<{ source: string; languageId: string; timeoutSeconds: number }> =
            [];

        const result = await runSubmit({
            projectRoot: root,
            config,
            cwd: root,
            waitSeconds: 0,
            now: fallbackNow,
            yes: true,
            stdout: createCapture().stream,
            stderr: createCapture().stream,
            dependencies: {
                info: (message) => info.push(message),
                copyToClipboard: async (text) => {
                    copies.push(text);
                    return true;
                },
                bridge: async (options) => {
                    bridgeOptions.push({
                        source: options.source,
                        languageId: options.languageId,
                        timeoutSeconds: options.timeoutSeconds,
                    });
                    return {
                        submissionId: "123456",
                        submissionUrl: "https://atcoder.jp/contests/abc300/submissions/123456",
                    };
                },
            },
        });

        expect(result).toEqual({
            status: "submitted",
            submissionId: "123456",
            submissionUrl: "https://atcoder.jp/contests/abc300/submissions/123456",
        });
        expect(bridgeOptions).toEqual([
            {
                source: "int main() { return 0; }\n",
                languageId: "5001",
                timeoutSeconds: 120,
            },
        ]);
        expect(copies).toEqual([]);
        expect(info).toEqual(["Submitted to AtCoder (ID: 123456)."]);
    });

    it("copies the source when the browser bridge gives up", async () => {
        const root = await createProject({
            problemUrl,
            contestrange: {
                start: "2026-01-01T00:00:00Z",
                end: "2026-01-02T00:00:00Z",
            },
        });
        const config = setSubmitLanguage(createConfig({ fallback: "userscript-clip", wait: 0 }));
        const copies: string[] = [];

        await expect(
            runSubmit({
                projectRoot: root,
                config,
                cwd: root,
                waitSeconds: 0,
                now: fallbackNow,
                yes: true,
                stdout: createCapture().stream,
                stderr: createCapture().stream,
                dependencies: {
                    copyToClipboard: async (text) => {
                        copies.push(text);
                        return true;
                    },
                    bridge: async () => {
                        throw new Error("The neoj userscript did not connect within 120 seconds.");
                    },
                },
            }),
        ).rejects.toThrow("The neoj userscript did not connect within 120 seconds.");
        expect(copies).toEqual(["int main() { return 0; }\n"]);
    });

    it("switches to the browser bridge after a Turnstile rejection", async () => {
        const root = await createProject({ problemUrl });
        const config = setSubmitLanguage(createConfig({ fallback: "userscript", wait: 0 }));
        let bridgeCalls = 0;
        const target: SubmissionTarget = {
            platform: "atcoder",
            displayName: "AtCoder",
            prepare: async () => [],
            getLanguages: async () => [{ id: "5001", name: "C++ (GCC)" }],
            submit: async () => {
                throw new AtCoderTurnstileError(
                    "https://atcoder.jp/contests/abc300/submit?taskScreenName=abc300_a",
                );
            },
        };

        const result = await runSubmit({
            projectRoot: root,
            config,
            cwd: root,
            waitSeconds: 0,
            yes: true,
            stdout: createCapture().stream,
            stderr: createCapture().stream,
            dependencies: {
                createTarget: async () => target,
                bridge: async () => {
                    bridgeCalls += 1;
                    return {
                        submissionId: undefined,
                        submissionUrl:
                            "https://atcoder.jp/contests/abc300/submissions/me?f.Task=abc300_a",
                    };
                },
            },
        });

        expect(bridgeCalls).toBe(1);
        expect(result).toEqual({
            status: "submitted",
            submissionId: undefined,
            submissionUrl: "https://atcoder.jp/contests/abc300/submissions/me?f.Task=abc300_a",
        });
    });

    it("skips a permanent AtCoder contest", async () => {
        const root = await createProject({
            problemUrl,
            contestrange: {
                start: "2019-01-01T00:00:00Z",
                end: "3000-01-01T00:00:00Z",
            },
        });

        await expect(
            runSubmit({
                projectRoot: root,
                config: createConfig({ wait: 0 }),
                cwd: root,
                waitSeconds: 0,
                now: fallbackNow,
                yes: true,
                stdout: createCapture().stream,
                stderr: createCapture().stream,
                dependencies: {
                    createTarget: async () => {
                        throw new Error("should not create a target");
                    },
                },
            }),
        ).rejects.toThrow(
            "This is a permanent AtCoder contest (it ends in 3000), so automatic submission is likely blocked by Cloudflare. Submit from the browser.",
        );
    });

    it("skips an AtCoder contest that has not started", async () => {
        const root = await createProject({
            problemUrl,
            contestrange: {
                start: "2026-03-01T00:00:00Z",
                end: "2026-03-02T00:00:00Z",
            },
        });

        await expect(
            runSubmit({
                projectRoot: root,
                config: createConfig({ wait: 0 }),
                cwd: root,
                waitSeconds: 0,
                now: fallbackNow,
                yes: true,
                stdout: createCapture().stream,
                stderr: createCapture().stream,
                dependencies: {
                    createTarget: async () => {
                        throw new Error("should not create a target");
                    },
                },
            }),
        ).rejects.toThrow(
            "The AtCoder contest has not started yet (it starts at 2026-03-01T00:00:00Z), so automatic submission cannot work. Submit from the browser after it starts.",
        );
    });

    it("skips an AtCoder Daily Training contest even without a recorded window", async () => {
        const root = await createProject({
            problemUrl:
                "https://atcoder.jp/contests/adt_easy_20250101_1/tasks/adt_easy_20250101_1_a",
        });

        await expect(
            runSubmit({
                projectRoot: root,
                config: createConfig({ wait: 0 }),
                cwd: root,
                waitSeconds: 0,
                now: fallbackNow,
                yes: true,
                stdout: createCapture().stream,
                stderr: createCapture().stream,
                dependencies: {
                    createTarget: async () => {
                        throw new Error("should not create a target");
                    },
                },
            }),
        ).rejects.toThrow(
            "This is an AtCoder Daily Training contest, where automatic submission is likely blocked by Turnstile/Cloudflare. Submit from the browser.",
        );
    });

    it("submits an ended AtCoder contest when submit.fallback is false", async () => {
        const root = await createProject({
            problemUrl,
            contestrange: {
                start: "2026-01-01T00:00:00Z",
                end: "2026-01-02T00:00:00Z",
            },
        });
        const target = createFakeTarget();
        const config = createConfig({ wait: 0, open: false, fallback: false });
        setSubmitLanguage(config);

        const result = await runSubmit({
            projectRoot: root,
            config,
            cwd: root,
            waitSeconds: 0,
            now: fallbackNow,
            yes: true,
            stdout: createCapture().stream,
            stderr: createCapture().stream,
            dependencies: { createTarget: async () => target },
        });

        expect(result.status).toBe("submitted");
        expect(target.submitted).toHaveLength(1);
    });

    it("stays in dry-run mode for an ended AtCoder contest", async () => {
        const root = await createProject({
            problemUrl,
            contestrange: {
                start: "2026-01-01T00:00:00Z",
                end: "2026-01-02T00:00:00Z",
            },
        });
        let copied = false;

        const result = await runSubmit({
            projectRoot: root,
            config: createConfig(),
            cwd: root,
            dryRun: true,
            waitSeconds: 0,
            now: fallbackNow,
            yes: true,
            stdout: createCapture().stream,
            stderr: createCapture().stream,
            dependencies: {
                copyToClipboard: async () => {
                    copied = true;
                    return true;
                },
            },
        });

        expect(result).toEqual({ status: "dry-run" });
        expect(copied).toBe(false);
    });

    it("submits an ended yukicoder problem without the AtCoder fallback", async () => {
        const root = await createProject({
            problemUrl: "https://yukicoder.me/problems/no/480",
            contestrange: {
                start: "2026-01-01T00:00:00Z",
                end: "2026-01-02T00:00:00Z",
            },
        });
        const target = createFakeTarget({ platform: "yukicoder" });
        const config = createConfig({ wait: 0, open: false });
        setSubmitLanguages(config, { yukicoder: "5001" });

        const result = await runSubmit({
            projectRoot: root,
            config,
            cwd: root,
            waitSeconds: 0,
            now: fallbackNow,
            yes: true,
            stdout: createCapture().stream,
            stderr: createCapture().stream,
            dependencies: { createTarget: async () => target },
        });

        expect(result.status).toBe("submitted");
        expect(target.submitted).toHaveLength(1);
    });

    it("warns instead of failing when the browser cannot be opened", async () => {
        const root = await createProject({ problemUrl });
        const warnings: string[] = [];
        const config = createConfig({ wait: 0 });
        setSubmitLanguage(config);

        const result = await runSubmit({
            projectRoot: root,
            config,
            cwd: root,
            waitSeconds: 0,
            yes: true,
            stdout: createCapture().stream,
            stderr: createCapture().stream,
            dependencies: {
                createTarget: async () => createFakeTarget(),
                openInBrowser: async () => false,
                warn: (message) => warnings.push(message),
            },
        });

        expect(result.status).toBe("submitted");
        expect(warnings.some((warning) => warning.includes("Open this URL manually"))).toBe(true);
    });
});

describe("describeShareOjSubmissionError", () => {
    const problemUrl = "https://www.share-oj.net/contests/6hxOlRWKFEHO8PdlMXxVPN/A";

    it("asks for a contest entry when participation is required", () => {
        const described = describeShareOjSubmissionError(
            new ShareOjApiError(409, "contest_participation_required"),
            problemUrl,
        );

        expect(described.message).toBe(
            `Join the ShareOJ contest on the website before submitting: ${problemUrl}`,
        );
        expect(described.cause).toBeInstanceOf(ShareOjApiError);
    });

    it("asks for a profile when the account has none", () => {
        const described = describeShareOjSubmissionError(
            new ShareOjApiError(403, "profile_required"),
            problemUrl,
        );

        expect(described.message).toBe(
            "Create a ShareOJ profile at https://www.share-oj.net/my/settings before submitting.",
        );
    });

    it("uses Retry-After when the submission rate limit is hit", () => {
        const described = describeShareOjSubmissionError(
            new ShareOjApiError(429, "submission_rate_limited", 42),
            problemUrl,
        );

        expect(described.message).toBe(
            "ShareOJ accepts two submissions per minute. Wait 42 seconds and try again.",
        );
    });

    it("falls back to an approximate wait without Retry-After", () => {
        const described = describeShareOjSubmissionError(
            new ShareOjApiError(429, "submission_rate_limited"),
            problemUrl,
        );

        expect(described.message).toBe(
            "ShareOJ accepts two submissions per minute. Wait about a minute and try again.",
        );
    });

    it("explains judge maintenance", () => {
        const described = describeShareOjSubmissionError(
            new ShareOjApiError(503, "judge_maintenance"),
            problemUrl,
        );

        expect(described.message).toBe("ShareOJ is running judge maintenance. Try again later.");
    });

    it("leaves an unknown error unchanged", () => {
        const error = new Error("network down");

        expect(describeShareOjSubmissionError(error, problemUrl)).toBe(error);
    });
});
