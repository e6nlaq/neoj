import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
    buildSubmissionRecord,
    runSubmit,
    waitBeforeSubmit,
    type SubmissionTarget,
} from "@/feature/submit";
import { saveAuth, setAuthStoreForTesting } from "@/lib/auth";
import type { Config } from "@/lib/project/config";
import { readSubmissionRecords } from "@/lib/project/submission-record";

import { installMemoryAuthStore } from "./helpers/mock-auth-store";

const originalFetch = globalThis.fetch;
let testRoot: string | undefined;
type FetchHandler = (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch>;

function setFetch(handler: FetchHandler): void {
    globalThis.fetch = Object.assign(handler, { preconnect: originalFetch.preconnect });
}

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
    });
}

function createCapture() {
    let text = "";
    return {
        stream: {
            isTTY: false,
            write(chunk: string) {
                text += chunk;
                return true;
            },
        },
        text: () => text,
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
                submit: { atcoder: "5001", yukicoder: "5001" },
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

async function createProject(
    options: { problemUrl?: string; contestUrl?: string; title?: string } = {},
): Promise<string> {
    testRoot = await mkdtemp(join(tmpdir(), "neoj-submit-watch-test-"));
    await Bun.write(join(testRoot, "neoj.toml"), "");
    await mkdir(join(testRoot, "src"), { recursive: true });
    await Bun.write(join(testRoot, "src", "main.cpp"), "int main() { return 0; }\n");
    if (options.problemUrl !== undefined) {
        await mkdir(join(testRoot, ".neoj"), { recursive: true });
        await Bun.write(
            join(testRoot, ".neoj", "problem.json"),
            `${JSON.stringify({
                url: options.problemUrl,
                ...(options.contestUrl === undefined ? {} : { contestUrl: options.contestUrl }),
                ...(options.title === undefined ? {} : { title: options.title }),
            })}\n`,
        );
    }
    return testRoot;
}

function createFakeTarget(
    options: {
        platform?: "atcoder" | "yukicoder" | "mofe" | "shareoj";
        submissionId?: string;
        submissionUrl?: string;
        languages?: Array<{ id: string; name: string }>;
    } = {},
): SubmissionTarget {
    return {
        platform: options.platform ?? "atcoder",
        displayName: options.platform === "yukicoder" ? "yukicoder" : "AtCoder",
        async prepare() {
            return [];
        },
        async getLanguages() {
            return options.languages ?? [{ id: "5001", name: "C++ 20" }];
        },
        async submit() {
            return {
                submissionId: "submissionId" in options ? options.submissionId : "123456",
                submissionUrl:
                    options.submissionUrl ??
                    "https://atcoder.jp/contests/abc300/submissions/123456",
            };
        },
    };
}

beforeEach(() => {
    installMemoryAuthStore();
});

afterEach(async () => {
    globalThis.fetch = originalFetch;
    setAuthStoreForTesting(undefined);
    if (testRoot !== undefined) {
        await rm(testRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
        testRoot = undefined;
    }
});

describe("buildSubmissionRecord", () => {
    const submittedAt = Temporal.Instant.from("2026-01-02T03:04:05Z");

    it("derives the contest URL for each platform", () => {
        expect(
            buildSubmissionRecord({
                platform: "atcoder",
                submissionId: "123456",
                submissionUrl: "https://atcoder.jp/contests/abc300/submissions/123456",
                problemUrl: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
                language: "cpp",
                submittedAt,
            }),
        ).toEqual({
            platform: "atcoder",
            id: "123456",
            url: "https://atcoder.jp/contests/abc300/submissions/123456",
            problemUrl: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
            contestUrl: "https://atcoder.jp/contests/abc300",
            language: "cpp",
            submittedAt: "2026-01-02T03:04:05Z",
        });
        expect(
            buildSubmissionRecord({
                platform: "mofe",
                submissionId: "99",
                submissionUrl: "https://mofecoder.com/contests/abc123/submissions/99",
                problemUrl: "https://mofecoder.com/contests/abc123/tasks/task_a",
            }),
        ).toMatchObject({
            contestUrl: "https://mofecoder.com/contests/abc123",
        });
        expect(
            buildSubmissionRecord({
                platform: "shareoj",
                submissionId: "02515831-bafa-45f1-8ab7-ff8ffd7b5c13",
                submissionUrl: "https://www.share-oj.net/my/submissions/04N9rxR9eGNCjAvBNfjU8Z",
                problemUrl: "https://www.share-oj.net/contests/6hxOlRWKFEHO8PdlMXxVPN/A",
            }),
        ).toMatchObject({
            contestUrl: "https://www.share-oj.net/contests/6hxOlRWKFEHO8PdlMXxVPN",
        });
        expect(
            buildSubmissionRecord({
                platform: "shareoj",
                submissionId: "02515831-bafa-45f1-8ab7-ff8ffd7b5c13",
                submissionUrl: "https://www.share-oj.net/my/submissions/04N9rxR9eGNCjAvBNfjU8Z",
                problemUrl: "https://www.share-oj.net/problems/04N9rxR9eGNCjAvBNfjU8Z",
                metadata: {
                    url: "https://www.share-oj.net/problems/04N9rxR9eGNCjAvBNfjU8Z",
                    contestUrl: "https://www.share-oj.net/contests/6hxOlRWKFEHO8PdlMXxVPN",
                },
            }),
        ).toMatchObject({
            contestUrl: "https://www.share-oj.net/contests/6hxOlRWKFEHO8PdlMXxVPN",
        });
        expect(
            buildSubmissionRecord({
                platform: "yukicoder",
                submissionId: "266299",
                submissionUrl: "https://yukicoder.me/submissions/266299",
                problemUrl: "https://yukicoder.me/problems/no/480",
                metadata: {
                    url: "https://yukicoder.me/problems/no/480",
                    contestUrl: "https://yukicoder.me/contests/123",
                },
            }),
        ).toMatchObject({ contestUrl: "https://yukicoder.me/contests/123" });
    });

    it("omits the contest URL and language when they are unavailable or malformed", () => {
        const record = buildSubmissionRecord({
            platform: "atcoder",
            submissionId: "1",
            submissionUrl: "https://atcoder.jp/contests/abc300/submissions/1",
            problemUrl: "not a url",
        });
        expect(record).toEqual({
            platform: "atcoder",
            id: "1",
            url: "https://atcoder.jp/contests/abc300/submissions/1",
            problemUrl: "not a url",
        });
    });
});

describe("waitBeforeSubmit OSC", () => {
    it("emits determinate OSC progress on a terminal and clears it", async () => {
        const capture = createCapture();
        capture.stream.isTTY = true;
        await waitBeforeSubmit(0.2, {
            stream: capture.stream,
            intervalMs: 100,
            osc: true,
            sleep: async () => {},
        });
        expect(capture.text()).toContain("\u001B]9;4;1;0\u0007");
        expect(capture.text()).toContain("\u001B]9;4;1;50\u0007");
        expect(capture.text()).toContain("\u001B]9;4;0\u0007");
    });

    it("respects progress: false, non-TTY output, and auto detection", async () => {
        const hidden = createCapture();
        hidden.stream.isTTY = true;
        const hiddenDelays: number[] = [];
        await waitBeforeSubmit(0.2, {
            stream: hidden.stream,
            progress: false,
            osc: true,
            sleep: async (milliseconds) => {
                hiddenDelays.push(milliseconds);
            },
        });
        expect(hidden.text()).toBe("");
        expect(hiddenDelays).toEqual([200]);

        const pipe = createCapture();
        await waitBeforeSubmit(0.2, {
            stream: pipe.stream,
            osc: true,
            sleep: async () => {},
        });
        expect(pipe.text()).toBe("Waiting 0.2 seconds before submitting...\n");

        const autoUnsupported = createCapture();
        autoUnsupported.stream.isTTY = true;
        await waitBeforeSubmit(0.1, {
            stream: autoUnsupported.stream,
            intervalMs: 100,
            osc: "auto",
            env: {},
            sleep: async () => {},
        });
        expect(autoUnsupported.text()).not.toContain("\u001B]9;4;");

        const autoSupported = createCapture();
        autoSupported.stream.isTTY = true;
        await waitBeforeSubmit(0.1, {
            stream: autoSupported.stream,
            intervalMs: 100,
            osc: "auto",
            env: { WT_SESSION: "abc" },
            sleep: async () => {},
        });
        expect(autoSupported.text()).toContain("\u001B]9;4;1;0\u0007");
        expect(autoSupported.text()).toContain("\u001B]9;4;0\u0007");
    });
});

describe("submission records after submit", () => {
    it("saves the latest submission record for AtCoder", async () => {
        const root = await createProject({
            problemUrl: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
        });
        const result = await runSubmit({
            projectRoot: root,
            config: createConfig({ wait: 0, open: false }),
            cwd: root,
            waitSeconds: 0,
            yes: true,
            now: Temporal.Instant.from("2026-01-02T03:04:05Z"),
            stdout: createCapture().stream,
            stderr: createCapture().stream,
            dependencies: { createTarget: async () => createFakeTarget() },
        });
        expect(result.status).toBe("submitted");
        const records = await readSubmissionRecords(root);
        expect(records).toEqual([
            {
                platform: "atcoder",
                id: "123456",
                url: "https://atcoder.jp/contests/abc300/submissions/123456",
                problemUrl: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
                contestUrl: "https://atcoder.jp/contests/abc300",
                language: "5001",
                submittedAt: "2026-01-02T03:04:05Z",
            },
        ]);
    });

    it("saves records for yukicoder submissions", async () => {
        const root = await createProject({
            problemUrl: "https://yukicoder.me/problems/no/480",
        });
        await runSubmit({
            projectRoot: root,
            config: createConfig({ wait: 0, open: false }),
            cwd: root,
            waitSeconds: 0,
            yes: true,
            stdout: createCapture().stream,
            stderr: createCapture().stream,
            dependencies: {
                createTarget: async () =>
                    createFakeTarget({
                        platform: "yukicoder",
                        submissionId: "266299",
                        submissionUrl: "https://yukicoder.me/submissions/266299",
                    }),
            },
        });
        const records = await readSubmissionRecords(root);
        expect(records).toMatchObject([
            {
                platform: "yukicoder",
                id: "266299",
                url: "https://yukicoder.me/submissions/266299",
                problemUrl: "https://yukicoder.me/problems/no/480",
                language: "5001",
            },
        ]);
    });

    it("still submits when the record cannot be saved, warning instead", async () => {
        const root = await createProject({
            problemUrl: "https://yukicoder.me/problems/no/480",
        });
        await Bun.write(join(root, ".neoj", "submissions.json"), "{broken");
        const warnings: string[] = [];
        const result = await runSubmit({
            projectRoot: root,
            config: createConfig({ wait: 0, open: false }),
            cwd: root,
            waitSeconds: 0,
            yes: true,
            stdout: createCapture().stream,
            stderr: createCapture().stream,
            dependencies: {
                createTarget: async () =>
                    createFakeTarget({
                        platform: "yukicoder",
                        submissionId: "266299",
                        submissionUrl: "https://yukicoder.me/submissions/266299",
                    }),
                warn: (message) => warnings.push(message),
            },
        });
        expect(result.status).toBe("submitted");
        expect(
            warnings.some((warning) => warning.startsWith("Could not save the submission record:")),
        ).toBe(true);
        expect(await readFile(join(root, ".neoj", "submissions.json"), "utf8")).toBe("{broken");
    });

    it("does not save a record when the platform returned no submission ID", async () => {
        const root = await createProject({
            problemUrl: "https://yukicoder.me/problems/no/480",
        });
        const result = await runSubmit({
            projectRoot: root,
            config: createConfig({ wait: 0, open: false }),
            cwd: root,
            waitSeconds: 0,
            yes: true,
            stdout: createCapture().stream,
            stderr: createCapture().stream,
            dependencies: {
                createTarget: async () =>
                    createFakeTarget({
                        platform: "yukicoder",
                        submissionId: undefined,
                        submissionUrl: "https://yukicoder.me/submissions/me",
                    }),
            },
        });
        expect(result.status).toBe("submitted");
        expect(result.submissionId).toBeUndefined();
        expect(await readSubmissionRecords(root)).toEqual([]);
    });
});

describe("submit --watch", () => {
    it("rejects incompatible options and untracked contexts", async () => {
        const root = await createProject({
            problemUrl: "https://yukicoder.me/problems/no/480",
        });
        await expect(
            runSubmit({
                projectRoot: root,
                config: createConfig(),
                cwd: root,
                timeoutSeconds: 5,
                stdout: createCapture().stream,
                stderr: createCapture().stream,
            }),
        ).rejects.toThrow("--timeout requires --watch or submit.watch = true.");
        await expect(
            runSubmit({
                projectRoot: root,
                config: createConfig({ watch: true }),
                cwd: root,
                timeoutSeconds: 5,
                watch: false,
                stdout: createCapture().stream,
                stderr: createCapture().stream,
            }),
        ).rejects.toThrow("--timeout requires --watch or submit.watch = true.");
        await expect(
            runSubmit({
                projectRoot: root,
                config: createConfig(),
                cwd: root,
                dryRun: true,
                watch: true,
                stdout: createCapture().stream,
                stderr: createCapture().stream,
            }),
        ).rejects.toThrow("--watch cannot be combined with --dry-run.");
        await expect(
            runSubmit({
                projectRoot: root,
                config: createConfig({ watch: true }),
                cwd: root,
                dryRun: true,
                yes: true,
                stdout: createCapture().stream,
                stderr: createCapture().stream,
            }),
        ).resolves.toEqual({ status: "dry-run" });

        const blank = await createProject();
        await expect(
            runSubmit({
                projectRoot: blank,
                config: createConfig(),
                cwd: blank,
                watch: true,
                stdout: createCapture().stream,
                stderr: createCapture().stream,
            }),
        ).rejects.toThrow(
            'Cannot track this submission because no automatic submission was created. "neoj submit --watch" needs a submission ID returned by the platform; submit from the browser, then run "neoj result <url>".',
        );

        const codeforces = await createProject({
            problemUrl: "https://codeforces.com/contest/1900/problem/B",
        });
        await expect(
            runSubmit({
                projectRoot: codeforces,
                config: createConfig({ fallback: false, wait: 0 }),
                cwd: codeforces,
                watch: true,
                stdout: createCapture().stream,
                stderr: createCapture().stream,
            }),
        ).rejects.toThrow("Submission results are not supported for Codeforces.");
    });

    it("waits for the verdict when submit.watch is enabled", async () => {
        const root = await createProject({
            problemUrl: "https://yukicoder.me/problems/no/480",
        });
        await saveAuth("yukicoder", { method: "api-key", apiKey: "api-key" });
        setFetch(async (input) => {
            if (String(input).endsWith("/statuses")) {
                return jsonResponse([{ id: "AC", category: "success" }]);
            }
            return jsonResponse({
                submissionId: 266299,
                problemId: 480,
                status: "AC",
                langId: 5001,
            });
        });

        const result = await runSubmit({
            projectRoot: root,
            config: createConfig({ wait: 0, open: false, watch: true }),
            cwd: root,
            waitSeconds: 0,
            yes: true,
            timeoutSeconds: 5,
            stdout: createCapture().stream,
            stderr: createCapture().stream,
            dependencies: {
                createTarget: async () =>
                    createFakeTarget({
                        platform: "yukicoder",
                        submissionId: "266299",
                        submissionUrl: "https://yukicoder.me/submissions/266299",
                    }),
                sleep: async () => {},
            },
        });
        expect(result.status).toBe("submitted");
        expect(result.exitCode).toBe(0);
        expect(result.verdict?.submission.verdict).toBe("AC");
    });

    it("waits for the verdict, saves the record, and returns the watch exit code", async () => {
        const root = await createProject({
            problemUrl: "https://yukicoder.me/problems/no/480",
            title: "No.480 合計",
        });
        await saveAuth("yukicoder", { method: "api-key", apiKey: "api-key" });
        let submissionCalls = 0;
        setFetch(async (input) => {
            const url = String(input);
            if (url.endsWith("/statuses")) {
                return jsonResponse([
                    { id: "WJ", category: "judging" },
                    { id: "AC", category: "success" },
                ]);
            }
            submissionCalls += 1;
            return jsonResponse({
                submissionId: 266299,
                problemId: 480,
                status: submissionCalls === 1 ? "WJ" : "AC",
                langId: 5001,
                date: "2024-01-02 03:04:05",
            });
        });

        const stdout = createCapture();
        const stderr = createCapture();
        const result = await runSubmit({
            projectRoot: root,
            config: createConfig({ wait: 0, open: false }),
            cwd: root,
            waitSeconds: 0,
            yes: true,
            watch: true,
            stdout: stdout.stream,
            stderr: stderr.stream,
            dependencies: {
                createTarget: async () =>
                    createFakeTarget({
                        platform: "yukicoder",
                        submissionId: "266299",
                        submissionUrl: "https://yukicoder.me/submissions/266299",
                    }),
                sleep: async () => {},
            },
        });
        expect(result.status).toBe("submitted");
        expect(result.exitCode).toBe(0);
        expect(result.verdict).toMatchObject({
            platform: "yukicoder",
            submission: { id: "266299", verdict: "AC", language: "5001" },
        });
        expect(stdout.text()).toMatch(/^Verdict\s+│ AC$/mu);
        expect(stdout.text()).toMatch(/^Language\s+│ C\+\+ 20$/mu);
        expect(stdout.text()).toMatch(/^Problem\s+│ No\.480 合計$/mu);
        expect(stdout.text()).toContain("\n\nPlatform");
        expect(stderr.text()).toBe("Waiting for submission 266299... (WJ)\n");
        const records = await readSubmissionRecords(root);
        expect(records).toHaveLength(1);
        expect(records[0]?.id).toBe("266299");
    });

    it("resolves ShareOJ isolate runtime names and records the runtime ID", async () => {
        const root = await createProject({
            problemUrl: "https://www.share-oj.net/problems/04N9rxR9eGNCjAvBNfjU8Z",
        });
        await saveAuth("shareoj", {
            method: "password",
            accessToken: "tok",
            expiresAt: "2999-01-01T00:00:00Z",
        });
        let runtimeRequests = 0;
        setFetch(async (input) => {
            const url = String(input);
            if (url === "https://api.share-oj.net/runtimes") {
                runtimeRequests += 1;
                return jsonResponse({
                    items: [{ id: "cpp23-gcc", label: "C++23 (GCC)" }],
                    replacements: {},
                    compatibility: [],
                    maintenance: false,
                });
            }
            return jsonResponse({
                id: "02515831-bafa-45f1-8ab7-ff8ffd7b5c13",
                problemId: "7f4a5126-a79a-47a0-a523-4f476156ba7e",
                status: "DONE",
                runtime: "cpp23-gcc-isolate",
                createdAt: "2024-01-02T03:04:05Z",
                result: { verdict: "AC", cpuTimeMs: 5, memoryBytes: 1024 },
            });
        });

        const stdout = createCapture();
        const result = await runSubmit({
            projectRoot: root,
            config: createConfig({ wait: 0, open: false }),
            cwd: root,
            platformLanguage: "cpp23-gcc",
            waitSeconds: 0,
            yes: true,
            watch: true,
            stdout: stdout.stream,
            stderr: createCapture().stream,
            dependencies: {
                createTarget: async () =>
                    createFakeTarget({
                        platform: "shareoj",
                        submissionId: "02515831-bafa-45f1-8ab7-ff8ffd7b5c13",
                        submissionUrl:
                            "https://www.share-oj.net/my/submissions/04N9rxR9eGNCjAvBNfjU8Z",
                        languages: [{ id: "cpp23-gcc", name: "C++23 (GCC)" }],
                    }),
                sleep: async () => {},
            },
        });
        expect(result.status).toBe("submitted");
        expect(result.exitCode).toBe(0);
        expect(stdout.text()).toMatch(/^Language\s+│ C\+\+23 \(GCC\)$/mu);
        expect(runtimeRequests).toBe(0);
        expect(await readSubmissionRecords(root)).toMatchObject([
            {
                platform: "shareoj",
                language: "cpp23-gcc",
            },
        ]);
    });

    it("returns exit code 2 for a settled non-Accepted verdict", async () => {
        const root = await createProject({
            problemUrl: "https://yukicoder.me/problems/no/480",
        });
        await saveAuth("yukicoder", { method: "api-key", apiKey: "api-key" });
        setFetch(async (input) => {
            if (String(input).endsWith("/statuses")) {
                return jsonResponse([{ id: "WA", category: "wrong" }]);
            }
            return jsonResponse({
                submissionId: 266299,
                problemId: 480,
                status: "WA",
            });
        });
        const result = await runSubmit({
            projectRoot: root,
            config: createConfig({ wait: 0, open: false }),
            cwd: root,
            waitSeconds: 0,
            yes: true,
            watch: true,
            stdout: createCapture().stream,
            stderr: createCapture().stream,
            dependencies: {
                createTarget: async () =>
                    createFakeTarget({
                        platform: "yukicoder",
                        submissionId: "266299",
                        submissionUrl: "https://yukicoder.me/submissions/266299",
                    }),
                sleep: async () => {},
            },
        });
        expect(result.exitCode).toBe(2);
        expect(result.verdict?.submission.verdict).toBe("WA");
    });

    it("fails when a platform cannot return a submission ID for tracking", async () => {
        const root = await createProject({
            problemUrl: "https://yukicoder.me/problems/no/480",
        });
        await expect(
            runSubmit({
                projectRoot: root,
                config: createConfig({ wait: 0, open: false }),
                cwd: root,
                waitSeconds: 0,
                yes: true,
                watch: true,
                stdout: createCapture().stream,
                stderr: createCapture().stream,
                dependencies: {
                    createTarget: async () =>
                        createFakeTarget({
                            platform: "yukicoder",
                            submissionId: undefined,
                            submissionUrl: "https://yukicoder.me/submissions/me",
                        }),
                },
            }),
        ).rejects.toThrow(
            "Cannot track this submission because no automatic submission was created.",
        );
    });
});
