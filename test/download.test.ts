import { afterEach, describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import type { AtCoderProblem } from "@neoj/api/atcoder";
import { AtCoderProblemRequestError } from "@neoj/api/atcoder";

import {
    downloadProblem,
    formatDownloadSummary,
    formatNoSamplesSummary,
    formatProblemLimits,
    formatSamples,
    getProblemWithLoginHint,
} from "@/feature/download";
import { saveAuth, setAuthStoreForTesting } from "@/lib/auth";
import { loadConfig } from "@/lib/project/config";
import { readProblemMetadata, saveProblemMetadata } from "@/lib/project/problem-metadata";
import { findStash, saveStash } from "@/lib/project/stash";
import { downloadSamples } from "@/lib/project/testcase";
import { createAnsiStyles } from "@/lib/util/ansi";

import { installMemoryAuthStore } from "./helpers/mock-auth-store";

let testRoot: string | undefined;
const originalCwd = process.cwd();
const originalUserProfile = process.env.USERPROFILE;
const originalHome = process.env.HOME;
const originalLocalAppData = process.env.LOCALAPPDATA;

afterEach(async () => {
    process.chdir(originalCwd);
    for (const [key, value] of [
        ["USERPROFILE", originalUserProfile],
        ["HOME", originalHome],
        ["LOCALAPPDATA", originalLocalAppData],
    ] as const) {
        if (value === undefined) {
            delete process.env[key];
        } else {
            process.env[key] = value;
        }
    }

    if (testRoot !== undefined) {
        await rm(testRoot, { recursive: true, force: true });
        testRoot = undefined;
    }
});

async function createProject(): Promise<string> {
    testRoot = await mkdtemp(join(tmpdir(), "neoj-download-test-"));
    return testRoot;
}

function createProblem(samples: AtCoderProblem["samples"]): AtCoderProblem {
    return {
        url: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
        title: "A - Example",
        samples,
        startTime: Temporal.Instant.from("2026-10-30T00:00:00Z"),
        endTime: Temporal.Instant.from("2026-10-30T01:00:00Z"),
    };
}

function createAtCoderHtml(input: string, output: string): string {
    return `<html>
        <title>A - Example</title>
        <div id="task-statement">
            <div class="part"><h3>入力例 1</h3><pre>${input}</pre></div>
            <div class="part"><h3>出力例 1</h3><pre>${output}</pre></div>
        </div>
        <div class="contest-duration">
            <time>2026-10-30 00:00:00+0000</time>
            <time>2026-10-30 01:00:00+0000</time>
        </div>
    </html>`;
}

const config = { folder: "testcases", filename: "sample-{}" };
const plain = createAnsiStyles(false);

describe("formatSamples", () => {
    it("formats each sample as a heading, a path, and labelled blocks", () => {
        expect(
            formatSamples(
                [
                    { input: "1 2\n", output: "3\n" },
                    { input: "4 5", output: "9" },
                ],
                "test",
                "sample-{}",
                plain,
            ),
        ).toEqual([
            "Sample 1\n  Input   test/sample-1.in\n  │ 1 2\n  Output  test/sample-1.out\n  │ 3",
            "Sample 2\n  Input   test/sample-2.in\n  │ 4 5\n  Output  test/sample-2.out\n  │ 9",
        ]);
    });

    it("uses configured nested paths and normalizes separators for display", () => {
        expect(
            formatSamples([{ input: "x", output: "y" }], "cases\\atcoder", "case-{}", plain),
        ).toEqual([
            "Sample 1\n  Input   cases/atcoder/case-1.in\n  │ x\n  Output  cases/atcoder/case-1.out\n  │ y",
        ]);
    });

    it("keeps interior blank lines and trims trailing whitespace", () => {
        expect(
            formatSamples([{ input: "a  \n\nb\n\n", output: "" }], "test", "sample-{}", plain),
        ).toEqual([
            "Sample 1\n  Input   test/sample-1.in\n  │ a\n  │\n  │ b\n  Output  test/sample-1.out",
        ]);
    });

    it("styles the heading, the path, and the gutter when color is enabled", () => {
        expect(
            formatSamples(
                [{ input: "x", output: "y" }],
                "test",
                "sample-{}",
                createAnsiStyles(true),
            ),
        ).toEqual([
            "\u001B[1mSample 1\u001B[0m\n  Input   \u001B[2mtest/sample-1.in\u001B[0m\n  \u001B[2m│\u001B[0m x\n  Output  \u001B[2mtest/sample-1.out\u001B[0m\n  \u001B[2m│\u001B[0m y",
        ]);
    });
});

describe("download summaries", () => {
    it("includes the problem name and strips the platform suffix", () => {
        expect(formatDownloadSummary("A - Example - AtCoder", 3, "test")).toBe(
            'Downloaded "A - Example" (3 sample(s)) to "test".',
        );
    });

    it("includes the problem name when there are no samples", () => {
        expect(formatNoSamplesSummary("No.480 合計", "test")).toBe(
            'No samples found for "No.480 合計". Recreated "test" as an empty directory.',
        );
    });

    it("includes the time and memory limits when known", () => {
        expect(formatDownloadSummary("A - Example", 3, "test", "TL 2s / ML 1024 MiB")).toBe(
            'Downloaded "A - Example" (3 sample(s), TL 2s / ML 1024 MiB) to "test".',
        );
        expect(formatNoSamplesSummary("No.480 合計", "test", "TL 5s / ML 512 MiB")).toBe(
            'No samples found for "No.480 合計" (TL 5s / ML 512 MiB). Recreated "test" as an empty directory.',
        );
    });

    it("formats only the limits that are available", () => {
        expect(formatProblemLimits({})).toBeUndefined();
        expect(formatProblemLimits({ timeLimitSeconds: 2 })).toBe("TL 2s");
        expect(formatProblemLimits({ memoryLimitMiB: 1024 })).toBe("ML 1024 MiB");
        expect(formatProblemLimits({ timeLimitSeconds: 1.5, memoryLimitMiB: 512 })).toBe(
            "TL 1.5s / ML 512 MiB",
        );
    });
});

describe("getProblemWithLoginHint", () => {
    it("hints to log in only on a 404 while logged out", async () => {
        const notFound = {
            getProblem: async () => Promise.reject(new AtCoderProblemRequestError(404)),
        };

        await expect(getProblemWithLoginHint("url", notFound, false)).rejects.toMatchObject({
            message:
                'AtCoder problem request failed (404). If the problem requires an account, try "neoj login atcoder".',
        });
        await expect(getProblemWithLoginHint("url", notFound, true)).rejects.toMatchObject({
            message: "AtCoder problem request failed (404).",
        });
    });

    it("does not add the login hint to other errors", async () => {
        const forbidden = {
            getProblem: async () => Promise.reject(new AtCoderProblemRequestError(403)),
        };

        await expect(getProblemWithLoginHint("url", forbidden, false)).rejects.toMatchObject({
            message: "AtCoder problem request failed (403).",
        });
    });
});

describe("downloadSamples", () => {
    it("replaces the test folder with numbered samples ending in a newline", async () => {
        const projectRoot = await createProject();
        const target = join(projectRoot, config.folder);
        await mkdir(join(target, "old"), { recursive: true });
        await Bun.write(join(target, "old", "stale.txt"), "stale");
        const problem = createProblem([
            { input: "1 2\n", output: "3\n" },
            { input: "4 5", output: "9" },
        ]);
        const client = { getProblem: async () => problem };

        await expect(downloadSamples(problem.url, projectRoot, config, client)).resolves.toEqual({
            directory: await realpath(target),
            count: 2,
            samples: problem.samples,
            problem,
        });

        expect((await readdir(target)).sort()).toEqual([
            "sample-1.in",
            "sample-1.out",
            "sample-2.in",
            "sample-2.out",
        ]);
        expect(await Bun.file(join(target, "sample-1.in")).text()).toBe("1 2\n");
        expect(await Bun.file(join(target, "sample-1.out")).text()).toBe("3\n");
        expect(await Bun.file(join(target, "sample-2.in")).text()).toBe("4 5\n");
        expect(await Bun.file(join(target, "sample-2.out")).text()).toBe("9\n");
    });

    it("keeps an empty sample side empty instead of adding a blank line", async () => {
        const projectRoot = await createProject();
        const problem = createProblem([{ input: "1 2\n", output: "" }]);

        await downloadSamples(problem.url, projectRoot, config, {
            getProblem: async () => problem,
        });

        expect(await Bun.file(join(projectRoot, config.folder, "sample-1.in")).text()).toBe(
            "1 2\n",
        );
        expect(await Bun.file(join(projectRoot, config.folder, "sample-1.out")).text()).toBe("");
    });

    it("clears the folder and succeeds when the problem has no samples", async () => {
        const projectRoot = await createProject();
        const target = join(projectRoot, config.folder);
        await mkdir(target, { recursive: true });
        await Bun.write(join(target, "old.in"), "old");
        const problem = createProblem([]);

        await expect(
            downloadSamples(problem.url, projectRoot, config, {
                getProblem: async () => problem,
            }),
        ).resolves.toEqual({ directory: await realpath(target), count: 0, samples: [], problem });
        await expect(readdir(target)).resolves.toEqual([]);
    });

    it("preserves existing tests when fetching the problem fails", async () => {
        const projectRoot = await createProject();
        const target = join(projectRoot, config.folder);
        await mkdir(target, { recursive: true });
        await Bun.write(join(target, "existing.in"), "keep");

        await expect(
            downloadSamples("https://atcoder.jp/invalid", projectRoot, config, {
                getProblem: async () => {
                    throw new Error("network unavailable");
                },
            }),
        ).rejects.toThrow("network unavailable");
        expect(await Bun.file(join(target, "existing.in")).text()).toBe("keep");
    });

    it("rejects unsafe destinations before fetching or deleting files", async () => {
        const projectRoot = await createProject();
        const existing = join(projectRoot, "keep.in");
        await Bun.write(existing, "keep");
        let fetched = false;

        for (const folder of [
            "",
            ".",
            "..",
            "../outside",
            ".git",
            ".git/config",
            resolve(projectRoot, "outside"),
        ]) {
            await expect(
                downloadSamples(
                    "https://atcoder.jp/invalid",
                    projectRoot,
                    { ...config, folder },
                    {
                        getProblem: async () => {
                            fetched = true;
                            return createProblem([]);
                        },
                    },
                ),
            ).rejects.toThrow();
        }

        expect(fetched).toBe(false);
        expect(await Bun.file(existing).text()).toBe("keep");
    });

    it("does not delete a regular file at the configured directory path", async () => {
        const projectRoot = await createProject();
        const target = join(projectRoot, config.folder);
        await Bun.write(target, "keep");

        await expect(
            downloadSamples("https://atcoder.jp/invalid", projectRoot, config, {
                getProblem: async () => createProblem([]),
            }),
        ).rejects.toThrow("exists but is not a directory");
        expect(await Bun.file(target).text()).toBe("keep");
    });
});

describe("downloadProblem", () => {
    it("records problem metadata after a successful download with no samples", async () => {
        const projectRoot = await createProject();
        const homeDirectory = join(projectRoot, "home");
        await mkdir(homeDirectory);
        await Bun.write(join(projectRoot, "neoj.toml"), "");
        process.env.USERPROFILE = homeDirectory;
        process.env.HOME = homeDirectory;
        process.env.LOCALAPPDATA = join(projectRoot, "local-app-data");
        process.chdir(projectRoot);

        const originalFetch = globalThis.fetch;
        Object.defineProperty(globalThis, "fetch", {
            configurable: true,
            writable: true,
            value: async () =>
                new Response(
                    `<html>
                    <title>A - Example</title>
                    <div id="task-statement"></div>
                    <div class="contest-duration">
                        <time>2026-10-30 00:00:00+0000</time>
                        <time>2026-10-30 01:00:00+0000</time>
                    </div>
                </html>`,
                    { status: 200 },
                ),
        });
        try {
            await downloadProblem("https://atcoder.jp/contests/abc300/tasks/abc300_a");
        } finally {
            Object.defineProperty(globalThis, "fetch", {
                configurable: true,
                writable: true,
                value: originalFetch,
            });
        }

        await expect(Bun.file(join(projectRoot, ".neoj", "problem.json")).json()).resolves.toEqual({
            url: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
            title: "A - Example",
            contestrange: {
                start: "2026-10-30T00:00:00Z",
                end: "2026-10-30T01:00:00Z",
            },
        });
    });

    it("records the resolved problem key for a ShareOJ contest problem URL", async () => {
        const projectRoot = await createProject();
        const homeDirectory = join(projectRoot, "home");
        await mkdir(homeDirectory);
        await Bun.write(join(projectRoot, "neoj.toml"), "");
        process.env.USERPROFILE = homeDirectory;
        process.env.HOME = homeDirectory;
        process.env.LOCALAPPDATA = join(projectRoot, "local-app-data");
        process.chdir(projectRoot);

        const originalFetch = globalThis.fetch;
        Object.defineProperty(globalThis, "fetch", {
            configurable: true,
            writable: true,
            value: async (input: Parameters<typeof fetch>[0]) => {
                const url = String(input);
                if (
                    url === "https://api.share-oj.net/contests/dc6fc9dd-4019-463a-a486-12c3fc10af59"
                ) {
                    return Response.json({
                        id: "dc6fc9dd-4019-463a-a486-12c3fc10af59",
                        problems: [{ id: "7f4a5126-a79a-47a0-a523-4f476156ba7e" }],
                    });
                }
                if (
                    url ===
                    "https://api.share-oj.net/contests/dc6fc9dd-4019-463a-a486-12c3fc10af59/problems/7f4a5126-a79a-47a0-a523-4f476156ba7e"
                ) {
                    return Response.json({
                        id: "x",
                        title: "Welcome to ShareOJ!",
                        timeLimitMs: "2500",
                        memoryLimitMb: "512",
                    });
                }
                if (
                    url ===
                    "https://api.share-oj.net/problems/7f4a5126-a79a-47a0-a523-4f476156ba7e/samples"
                ) {
                    return Response.json({
                        items: [{ name: "case_001.txt", input: "1\n", output: "2\n" }],
                    });
                }
                throw new Error(`Unexpected fetch: ${url}`);
            },
        });
        try {
            await downloadProblem("https://www.share-oj.net/contests/6hxOlRWKFEHO8PdlMXxVPN/A");
        } finally {
            Object.defineProperty(globalThis, "fetch", {
                configurable: true,
                writable: true,
                value: originalFetch,
            });
        }

        await expect(readProblemMetadata(projectRoot)).resolves.toEqual({
            url: "https://www.share-oj.net/contests/6hxOlRWKFEHO8PdlMXxVPN/A",
            key: { platform: "shareoj", slug: "3sBzHki3excsv1h6ecBczO" },
            title: "Welcome to ShareOJ!",
            timeLimitSeconds: 2.5,
            memoryLimitMiB: 512,
        });
    });

    it("records MOFE time and memory limits", async () => {
        const projectRoot = await createProject();
        const homeDirectory = join(projectRoot, "home");
        await mkdir(homeDirectory);
        await Bun.write(join(projectRoot, "neoj.toml"), "");
        process.env.USERPROFILE = homeDirectory;
        process.env.HOME = homeDirectory;
        process.env.LOCALAPPDATA = join(projectRoot, "local-app-data");
        process.chdir(projectRoot);

        const originalFetch = globalThis.fetch;
        Object.defineProperty(globalThis, "fetch", {
            configurable: true,
            writable: true,
            value: async (input: Parameters<typeof fetch>[0]) => {
                const url = String(input);
                if (url === "https://api.mofecoder.com/api/contests/abc123/tasks/task_a") {
                    return Response.json({
                        slug: "abc123_a",
                        name: "A + B",
                        samples: [{ input: "1 2\n", output: "3\n" }],
                        execution_time_limit: "2000",
                        execution_memory_limit: "1536",
                    });
                }
                throw new Error(`Unexpected fetch: ${url}`);
            },
        });
        try {
            await downloadProblem("https://www.mofecoder.com/contests/abc123/tasks/task_a");
        } finally {
            Object.defineProperty(globalThis, "fetch", {
                configurable: true,
                writable: true,
                value: originalFetch,
            });
        }

        await expect(readProblemMetadata(projectRoot)).resolves.toEqual({
            url: "https://mofecoder.com/contests/abc123/tasks/task_a",
            key: { platform: "mofe", slug: "abc123_task_a" },
            title: "A + B",
            timeLimitSeconds: 2,
            memoryLimitMiB: 1536,
        });
    });

    it("reads ShareOJ contest samples from the statement while the problem is unpublished", async () => {
        const projectRoot = await createProject();
        const homeDirectory = join(projectRoot, "home");
        await mkdir(homeDirectory);
        await Bun.write(join(projectRoot, "neoj.toml"), "");
        process.env.USERPROFILE = homeDirectory;
        process.env.HOME = homeDirectory;
        process.env.LOCALAPPDATA = join(projectRoot, "local-app-data");
        process.chdir(projectRoot);

        const originalFetch = globalThis.fetch;
        Object.defineProperty(globalThis, "fetch", {
            configurable: true,
            writable: true,
            value: async (input: Parameters<typeof fetch>[0]) => {
                const url = String(input);
                if (
                    url === "https://api.share-oj.net/contests/dc6fc9dd-4019-463a-a486-12c3fc10af59"
                ) {
                    return Response.json({
                        id: "dc6fc9dd-4019-463a-a486-12c3fc10af59",
                        problems: [{ id: "7f4a5126-a79a-47a0-a523-4f476156ba7e" }],
                    });
                }
                if (
                    url ===
                    "https://api.share-oj.net/contests/dc6fc9dd-4019-463a-a486-12c3fc10af59/problems/7f4a5126-a79a-47a0-a523-4f476156ba7e"
                ) {
                    return Response.json({
                        id: "x",
                        title: "Welcome to ShareOJ!",
                        markdown: [
                            "## 問題文",
                            "二つの整数の和を出力してください。",
                            "## サンプル 1",
                            "### 入力",
                            "```text",
                            "1 2",
                            "```",
                            "### 出力",
                            "```text",
                            "3",
                            "```",
                            "## サンプル 2",
                            "### 入力",
                            "```text",
                            "4 5",
                            "```",
                            "### 出力",
                            "```text",
                            "9",
                            "```",
                        ].join("\n"),
                    });
                }
                if (
                    url ===
                    "https://api.share-oj.net/problems/7f4a5126-a79a-47a0-a523-4f476156ba7e/samples"
                ) {
                    return Response.json({ error: "problem_not_found" }, { status: 404 });
                }
                throw new Error(`Unexpected fetch: ${url}`);
            },
        });
        try {
            await downloadProblem("https://www.share-oj.net/contests/6hxOlRWKFEHO8PdlMXxVPN/A");
        } finally {
            Object.defineProperty(globalThis, "fetch", {
                configurable: true,
                writable: true,
                value: originalFetch,
            });
        }

        expect((await readdir(join(projectRoot, "test"))).sort()).toEqual([
            "sample-1.in",
            "sample-1.out",
            "sample-2.in",
            "sample-2.out",
        ]);
        await expect(Bun.file(join(projectRoot, "test", "sample-1.in")).text()).resolves.toBe(
            "1 2\n",
        );
        await expect(Bun.file(join(projectRoot, "test", "sample-2.out")).text()).resolves.toBe(
            "9\n",
        );
        await expect(readProblemMetadata(projectRoot)).resolves.toEqual({
            url: "https://www.share-oj.net/contests/6hxOlRWKFEHO8PdlMXxVPN/A",
            key: { platform: "shareoj", slug: "3sBzHki3excsv1h6ecBczO" },
            title: "Welcome to ShareOJ!",
        });
    });

    it("downloads yukicoder samples without storing a contest window", async () => {
        const projectRoot = await createProject();
        const homeDirectory = join(projectRoot, "home");
        await mkdir(homeDirectory);
        await Bun.write(join(projectRoot, "neoj.toml"), "");
        process.env.USERPROFILE = homeDirectory;
        process.env.HOME = homeDirectory;
        process.env.LOCALAPPDATA = join(projectRoot, "local-app-data");
        process.chdir(projectRoot);
        installMemoryAuthStore();
        await saveAuth("yukicoder", { method: "api-key", apiKey: "ysb_secret" });

        const authorizations: Array<string | null> = [];
        const originalFetch = globalThis.fetch;
        Object.defineProperty(globalThis, "fetch", {
            configurable: true,
            writable: true,
            value: async (input: string | URL | Request, init?: RequestInit) => {
                const url = String(input);
                authorizations.push(new Headers(init?.headers).get("Authorization"));
                if (url === "https://yukicoder.me/problems/no/480") {
                    return new Response(
                        '<div class="problem-header-main">実行時間制限 : 1ケース 5.000秒 / メモリ制限 : 1024 MB</div>',
                        { status: 200, headers: { "Content-Type": "text/html" } },
                    );
                }
                if (url.endsWith("/samples")) {
                    return new Response(
                        JSON.stringify({
                            samples: [
                                { name: "サンプル1", input: "3\n", output: "6\n" },
                                { name: "サンプル2", input: "1\n", output: "1\n" },
                            ],
                        }),
                        { status: 200, headers: { "Content-Type": "application/json" } },
                    );
                }
                return new Response(
                    JSON.stringify({
                        No: 480,
                        ProblemId: 1480,
                        Title: "合計",
                        ContestId: 157,
                        Date: "2017-02-10T22:20:00+09:00",
                    }),
                    { status: 200, headers: { "Content-Type": "application/json" } },
                );
            },
        });
        try {
            await downloadProblem("https://yukicoder.me/problems/no/480");
        } finally {
            Object.defineProperty(globalThis, "fetch", {
                configurable: true,
                writable: true,
                value: originalFetch,
            });
            setAuthStoreForTesting(undefined);
        }
        expect(authorizations).toEqual(["Bearer ysb_secret", "Bearer ysb_secret", null]);

        await expect(
            readdir(join(projectRoot, "test")).then((entries) => entries.sort()),
        ).resolves.toEqual(["sample-1.in", "sample-1.out", "sample-2.in", "sample-2.out"]);
        await expect(Bun.file(join(projectRoot, "test", "sample-1.in")).text()).resolves.toBe(
            "3\n",
        );
        await expect(Bun.file(join(projectRoot, "test", "sample-2.out")).text()).resolves.toBe(
            "1\n",
        );
        await expect(Bun.file(join(projectRoot, ".neoj", "problem.json")).json()).resolves.toEqual({
            url: "https://yukicoder.me/problems/no/480",
            title: "No.480 合計",
            timeLimitSeconds: 5,
            memoryLimitMiB: 1024,
        });
    });

    it("stashes the previous problem and restores the matching stash", async () => {
        const projectRoot = await createProject();
        const homeDirectory = join(projectRoot, "home");
        await mkdir(homeDirectory);
        await Bun.write(
            join(projectRoot, "neoj.toml"),
            "[stash]\nauto_stash = true\nauto_apply = true\n",
        );
        process.env.USERPROFILE = homeDirectory;
        process.env.HOME = homeDirectory;
        process.env.LOCALAPPDATA = join(projectRoot, "local-app-data");
        process.chdir(projectRoot);

        const problemA = "https://atcoder.jp/contests/abc300/tasks/abc300_a";
        const problemB = "https://atcoder.jp/contests/abc300/tasks/abc300_b";
        const originalFetch = globalThis.fetch;
        Object.defineProperty(globalThis, "fetch", {
            configurable: true,
            writable: true,
            value: async (input: string | URL | Request) => {
                const target =
                    typeof input === "string"
                        ? input
                        : input instanceof URL
                          ? input.href
                          : input.url;
                if (target.includes("abc300_a")) {
                    return new Response(createAtCoderHtml("1 2", "3"), { status: 200 });
                }
                if (target.includes("abc300_b")) {
                    return new Response(createAtCoderHtml("4 5", "9"), { status: 200 });
                }
                throw new Error(`Unexpected request: ${target}`);
            },
        });

        try {
            await downloadProblem(problemA);
            await Bun.write(join(projectRoot, "test", "sample-1.in"), "custom");
            await downloadProblem(problemB);

            await expect(
                Bun.file(
                    join(
                        projectRoot,
                        ".neoj",
                        "stash",
                        "atcoder",
                        "abc300_a",
                        "default",
                        "files",
                        "test",
                        "sample-1.in",
                    ),
                ).text(),
            ).resolves.toBe("custom");
            await expect(Bun.file(join(projectRoot, "test", "sample-1.in")).text()).resolves.toBe(
                "4 5\n",
            );

            await downloadProblem(problemA);

            await expect(Bun.file(join(projectRoot, "test", "sample-1.in")).text()).resolves.toBe(
                "custom",
            );
            await expect(
                Bun.file(
                    join(
                        projectRoot,
                        ".neoj",
                        "stash",
                        "atcoder",
                        "abc300_b",
                        "default",
                        "files",
                        "test",
                        "sample-1.in",
                    ),
                ).text(),
            ).resolves.toBe("4 5\n");
        } finally {
            Object.defineProperty(globalThis, "fetch", {
                configurable: true,
                writable: true,
                value: originalFetch,
            });
        }
    });

    it("reapplies the template when the same problem is downloaded again", async () => {
        const projectRoot = await createProject();
        const homeDirectory = join(projectRoot, "home");
        await mkdir(homeDirectory);
        await mkdir(join(projectRoot, "src"));
        await mkdir(join(projectRoot, "template"));
        await Bun.write(join(projectRoot, "template", "main.cpp"), "template");
        await Bun.write(join(projectRoot, "src", "main.cpp"), "work");
        await Bun.write(
            join(projectRoot, "neoj.toml"),
            '[source]\nfolder = "src"\n[template]\nenable = true\nfolder = "template"\n',
        );
        process.env.USERPROFILE = homeDirectory;
        process.env.HOME = homeDirectory;
        process.env.LOCALAPPDATA = join(projectRoot, "local-app-data");
        process.chdir(projectRoot);

        const problemUrl = "https://atcoder.jp/contests/abc300/tasks/abc300_a";
        const originalFetch = globalThis.fetch;
        Object.defineProperty(globalThis, "fetch", {
            configurable: true,
            writable: true,
            value: async () => new Response(createAtCoderHtml("1 2", "3"), { status: 200 }),
        });
        try {
            await downloadProblem(problemUrl);
            await expect(Bun.file(join(projectRoot, "src", "main.cpp")).text()).resolves.toBe(
                "template",
            );

            await Bun.write(join(projectRoot, "src", "main.cpp"), "work");
            await Bun.write(join(projectRoot, "src", "notes.txt"), "keep");
            await downloadProblem(problemUrl);

            await expect(Bun.file(join(projectRoot, "src", "main.cpp")).text()).resolves.toBe(
                "template",
            );
            await expect(Bun.file(join(projectRoot, "src", "notes.txt")).text()).resolves.toBe(
                "keep",
            );
        } finally {
            Object.defineProperty(globalThis, "fetch", {
                configurable: true,
                writable: true,
                value: originalFetch,
            });
        }
    });

    it("replaces source.folder again when the same problem is downloaded in replace mode", async () => {
        const projectRoot = await createProject();
        const homeDirectory = join(projectRoot, "home");
        await mkdir(homeDirectory);
        await mkdir(join(projectRoot, "src"));
        await mkdir(join(projectRoot, "template"));
        await Bun.write(join(projectRoot, "template", "main.cpp"), "template");
        await Bun.write(
            join(projectRoot, "neoj.toml"),
            '[source]\nfolder = "src"\n[template]\nenable = true\nfolder = "template"\nmode = "replace"\n',
        );
        process.env.USERPROFILE = homeDirectory;
        process.env.HOME = homeDirectory;
        process.env.LOCALAPPDATA = join(projectRoot, "local-app-data");
        process.chdir(projectRoot);

        const problemUrl = "https://atcoder.jp/contests/abc300/tasks/abc300_a";
        const originalFetch = globalThis.fetch;
        Object.defineProperty(globalThis, "fetch", {
            configurable: true,
            writable: true,
            value: async () => new Response(createAtCoderHtml("1 2", "3"), { status: 200 }),
        });
        try {
            await downloadProblem(problemUrl);
            await Bun.write(join(projectRoot, "src", "notes.txt"), "remove");
            await downloadProblem(problemUrl);

            await expect(Bun.file(join(projectRoot, "src", "main.cpp")).text()).resolves.toBe(
                "template",
            );
            expect((await readdir(join(projectRoot, "src"))).sort()).toEqual(["main.cpp"]);
        } finally {
            Object.defineProperty(globalThis, "fetch", {
                configurable: true,
                writable: true,
                value: originalFetch,
            });
        }
    });

    it("rejects test-case folders that overlap source.folder or the metadata directory", async () => {
        const projectRoot = await createProject();
        const homeDirectory = join(projectRoot, "home");
        await mkdir(homeDirectory);
        await mkdir(join(projectRoot, "src"));
        await Bun.write(join(projectRoot, "src", "main.cpp"), "keep");
        process.env.USERPROFILE = homeDirectory;
        process.env.HOME = homeDirectory;
        process.env.LOCALAPPDATA = join(projectRoot, "local-app-data");
        process.chdir(projectRoot);

        let fetched = false;
        const originalFetch = globalThis.fetch;
        Object.defineProperty(globalThis, "fetch", {
            configurable: true,
            writable: true,
            value: async () => {
                fetched = true;
                return new Response(createAtCoderHtml("1 2", "3"), { status: 200 });
            },
        });
        try {
            for (const [folder, message] of [
                ["src", "testcase.folder and source.folder must not overlap"],
                [".neoj", "testcase.folder cannot target the neoj metadata directory"],
            ] as const) {
                await Bun.write(
                    join(projectRoot, "neoj.toml"),
                    `[source]\nfolder = "src"\n[testcase]\nfolder = "${folder}"\n`,
                );
                await expect(
                    downloadProblem("https://atcoder.jp/contests/abc300/tasks/abc300_a"),
                ).rejects.toThrow(message);
            }
        } finally {
            Object.defineProperty(globalThis, "fetch", {
                configurable: true,
                writable: true,
                value: originalFetch,
            });
        }

        expect(fetched).toBe(false);
        await expect(Bun.file(join(projectRoot, "src", "main.cpp")).text()).resolves.toBe("keep");
    });

    it("rejects template folders that overlap the test-case folder", async () => {
        const projectRoot = await createProject();
        const homeDirectory = join(projectRoot, "home");
        await mkdir(homeDirectory);
        process.env.USERPROFILE = homeDirectory;
        process.env.HOME = homeDirectory;
        process.env.LOCALAPPDATA = join(projectRoot, "local-app-data");
        process.chdir(projectRoot);
        await Bun.write(
            join(projectRoot, "neoj.toml"),
            '[source]\nfolder = "src"\n[testcase]\nfolder = "test"\n[template]\nenable = true\nfolder = "test/templates"\n',
        );

        let fetched = false;
        const originalFetch = globalThis.fetch;
        Object.defineProperty(globalThis, "fetch", {
            configurable: true,
            writable: true,
            value: async () => {
                fetched = true;
                return new Response(createAtCoderHtml("1 2", "3"), { status: 200 });
            },
        });
        try {
            await expect(
                downloadProblem("https://atcoder.jp/contests/abc300/tasks/abc300_a"),
            ).rejects.toThrow("testcase.folder and template.folder must not overlap");
        } finally {
            Object.defineProperty(globalThis, "fetch", {
                configurable: true,
                writable: true,
                value: originalFetch,
            });
        }

        expect(fetched).toBe(false);
    });

    it("restores samples and metadata when applying the template fails", async () => {
        const projectRoot = await createProject();
        const homeDirectory = join(projectRoot, "home");
        await mkdir(homeDirectory);
        await Bun.write(join(projectRoot, "neoj.toml"), "");
        process.env.USERPROFILE = homeDirectory;
        process.env.HOME = homeDirectory;
        process.env.LOCALAPPDATA = join(projectRoot, "local-app-data");
        process.chdir(projectRoot);

        const problemA = "https://atcoder.jp/contests/abc300/tasks/abc300_a";
        const problemB = "https://atcoder.jp/contests/abc300/tasks/abc300_b";
        const originalFetch = globalThis.fetch;
        Object.defineProperty(globalThis, "fetch", {
            configurable: true,
            writable: true,
            value: async (input: string | URL | Request) => {
                const target =
                    typeof input === "string"
                        ? input
                        : input instanceof URL
                          ? input.href
                          : input.url;
                if (target.includes("abc300_a")) {
                    return new Response(createAtCoderHtml("1 2", "3"), { status: 200 });
                }
                if (target.includes("abc300_b")) {
                    return new Response(createAtCoderHtml("4 5", "9"), { status: 200 });
                }
                throw new Error(`Unexpected request: ${target}`);
            },
        });

        try {
            await downloadProblem(problemA);
            const previousMetadata = await readProblemMetadata(projectRoot);
            const previousSample = await Bun.file(join(projectRoot, "test", "sample-1.in")).text();

            await Bun.write(
                join(projectRoot, "neoj.toml"),
                '[source]\nfolder = "src"\n[template]\nenable = true\nfolder = "missing-template"\n',
            );

            await expect(downloadProblem(problemB)).rejects.toThrow("does not exist");

            await expect(Bun.file(join(projectRoot, "test", "sample-1.in")).text()).resolves.toBe(
                previousSample,
            );
            await expect(readProblemMetadata(projectRoot)).resolves.toEqual(previousMetadata);
        } finally {
            Object.defineProperty(globalThis, "fetch", {
                configurable: true,
                writable: true,
                value: originalFetch,
            });
        }
    });

    it("creates an empty workspace without a problem URL", async () => {
        const projectRoot = await createProject();
        const homeDirectory = join(projectRoot, "home");
        await mkdir(homeDirectory);
        await Bun.write(join(projectRoot, "neoj.toml"), "");
        await mkdir(join(projectRoot, "test"));
        await Bun.write(join(projectRoot, "test", "sample-1.in"), "old");
        await saveProblemMetadata(projectRoot, {
            url: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
        });
        process.env.USERPROFILE = homeDirectory;
        process.env.HOME = homeDirectory;
        process.env.LOCALAPPDATA = join(projectRoot, "local-app-data");
        process.chdir(projectRoot);

        let fetched = false;
        const originalFetch = globalThis.fetch;
        Object.defineProperty(globalThis, "fetch", {
            configurable: true,
            writable: true,
            value: async () => {
                fetched = true;
                throw new Error("The blank workspace must not use the network.");
            },
        });
        try {
            await downloadProblem("blank");
        } finally {
            Object.defineProperty(globalThis, "fetch", {
                configurable: true,
                writable: true,
                value: originalFetch,
            });
        }

        expect(fetched).toBe(false);
        await expect(readdir(join(projectRoot, "test"))).resolves.toEqual([]);
        await expect(readProblemMetadata(projectRoot)).resolves.toEqual({
            key: { platform: "blank", slug: "default" },
        });
    });

    it("applies the template when creating a blank workspace", async () => {
        const projectRoot = await createProject();
        const homeDirectory = join(projectRoot, "home");
        await mkdir(homeDirectory);
        await mkdir(join(projectRoot, "src"));
        await mkdir(join(projectRoot, "template"));
        await Bun.write(join(projectRoot, "template", "main.cpp"), "template");
        await Bun.write(
            join(projectRoot, "neoj.toml"),
            '[source]\nfolder = "src"\n[template]\nenable = true\nfolder = "template"\n',
        );
        process.env.USERPROFILE = homeDirectory;
        process.env.HOME = homeDirectory;
        process.env.LOCALAPPDATA = join(projectRoot, "local-app-data");
        process.chdir(projectRoot);

        await downloadProblem("blank");

        await expect(Bun.file(join(projectRoot, "src", "main.cpp")).text()).resolves.toBe(
            "template",
        );
        await expect(readProblemMetadata(projectRoot)).resolves.toEqual({
            key: { platform: "blank", slug: "default" },
        });
    });

    it("stashes the previous problem before creating a blank workspace", async () => {
        const projectRoot = await createProject();
        const homeDirectory = join(projectRoot, "home");
        await mkdir(homeDirectory);
        await Bun.write(join(projectRoot, "neoj.toml"), "[stash]\nauto_stash = true\n");
        await mkdir(join(projectRoot, "test"));
        await Bun.write(join(projectRoot, "test", "sample-1.in"), "custom");
        await saveProblemMetadata(projectRoot, {
            url: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
        });
        process.env.USERPROFILE = homeDirectory;
        process.env.HOME = homeDirectory;
        process.env.LOCALAPPDATA = join(projectRoot, "local-app-data");
        process.chdir(projectRoot);

        await downloadProblem("blank");

        await expect(
            Bun.file(
                join(
                    projectRoot,
                    ".neoj",
                    "stash",
                    "atcoder",
                    "abc300_a",
                    "default",
                    "files",
                    "test",
                    "sample-1.in",
                ),
            ).text(),
        ).resolves.toBe("custom");
        await expect(readdir(join(projectRoot, "test"))).resolves.toEqual([]);
        await expect(readProblemMetadata(projectRoot)).resolves.toEqual({
            key: { platform: "blank", slug: "default" },
        });
    });

    it("records a blank problem key for blank/<id>", async () => {
        const projectRoot = await createProject();
        const homeDirectory = join(projectRoot, "home");
        await mkdir(homeDirectory);
        await Bun.write(join(projectRoot, "neoj.toml"), "");
        await mkdir(join(projectRoot, "test"));
        await Bun.write(join(projectRoot, "test", "sample-1.in"), "old");
        process.env.USERPROFILE = homeDirectory;
        process.env.HOME = homeDirectory;
        process.env.LOCALAPPDATA = join(projectRoot, "local-app-data");
        process.chdir(projectRoot);

        let fetched = false;
        const originalFetch = globalThis.fetch;
        Object.defineProperty(globalThis, "fetch", {
            configurable: true,
            writable: true,
            value: async () => {
                fetched = true;
                throw new Error("A blank workspace must not use the network.");
            },
        });
        try {
            await downloadProblem("blank/scratch");
        } finally {
            Object.defineProperty(globalThis, "fetch", {
                configurable: true,
                writable: true,
                value: originalFetch,
            });
        }

        expect(fetched).toBe(false);
        await expect(readdir(join(projectRoot, "test"))).resolves.toEqual([]);
        await expect(readProblemMetadata(projectRoot)).resolves.toEqual({
            key: { platform: "blank", slug: "scratch" },
        });
    });

    it("rejects an invalid blank workspace id before touching files", async () => {
        const projectRoot = await createProject();
        const homeDirectory = join(projectRoot, "home");
        await mkdir(homeDirectory);
        await Bun.write(join(projectRoot, "neoj.toml"), "");
        await mkdir(join(projectRoot, "test"));
        await Bun.write(join(projectRoot, "test", "sample-1.in"), "keep");
        const previous = { url: "https://atcoder.jp/contests/abc300/tasks/abc300_a" };
        await saveProblemMetadata(projectRoot, previous);
        process.env.USERPROFILE = homeDirectory;
        process.env.HOME = homeDirectory;
        process.env.LOCALAPPDATA = join(projectRoot, "local-app-data");
        process.chdir(projectRoot);

        for (const id of ["blank/", "blank/foo/bar", "blank/あ", "blank/-leading"]) {
            await expect(downloadProblem(id)).rejects.toThrow("Invalid blank workspace id");
        }

        await expect(Bun.file(join(projectRoot, "test", "sample-1.in")).text()).resolves.toBe(
            "keep",
        );
        await expect(readProblemMetadata(projectRoot)).resolves.toEqual(previous);
    });

    it("restores the stash of a blank workspace when auto_apply is enabled", async () => {
        const projectRoot = await createProject();
        const homeDirectory = join(projectRoot, "home");
        await mkdir(homeDirectory);
        await mkdir(join(projectRoot, "src"));
        await mkdir(join(projectRoot, "test"));
        await Bun.write(
            join(projectRoot, "neoj.toml"),
            '[source]\nfolder = "src"\n[stash]\nauto_apply = true\n',
        );
        await Bun.write(join(projectRoot, "src", "main.cpp"), "scratch work");
        await Bun.write(join(projectRoot, "test", "sample-1.in"), "1 2");
        process.env.USERPROFILE = homeDirectory;
        process.env.HOME = homeDirectory;
        process.env.LOCALAPPDATA = join(projectRoot, "local-app-data");
        process.chdir(projectRoot);

        const blankKey = { platform: "blank", slug: "scratch" };
        await saveProblemMetadata(projectRoot, { key: blankKey });
        await saveStash(projectRoot, await loadConfig(), { key: blankKey }, { force: true });
        await saveProblemMetadata(projectRoot, {
            key: { platform: "blank", slug: "other" },
        });
        await rm(join(projectRoot, "src", "main.cpp"));
        await rm(join(projectRoot, "test", "sample-1.in"));

        await downloadProblem("blank/scratch");

        await expect(Bun.file(join(projectRoot, "src", "main.cpp")).text()).resolves.toBe(
            "scratch work",
        );
        await expect(Bun.file(join(projectRoot, "test", "sample-1.in")).text()).resolves.toBe(
            "1 2",
        );
        await expect(readProblemMetadata(projectRoot)).resolves.toEqual({ key: blankKey });
    });

    it("does not reapply the stash when the same blank workspace is downloaded again", async () => {
        const projectRoot = await createProject();
        const homeDirectory = join(projectRoot, "home");
        await mkdir(homeDirectory);
        await mkdir(join(projectRoot, "src"));
        await mkdir(join(projectRoot, "test"));
        await Bun.write(
            join(projectRoot, "neoj.toml"),
            '[source]\nfolder = "src"\n[stash]\nauto_apply = true\n',
        );
        await Bun.write(join(projectRoot, "src", "main.cpp"), "scratch work");
        await Bun.write(join(projectRoot, "test", "sample-1.in"), "1 2");
        process.env.USERPROFILE = homeDirectory;
        process.env.HOME = homeDirectory;
        process.env.LOCALAPPDATA = join(projectRoot, "local-app-data");
        process.chdir(projectRoot);

        const blankKey = { platform: "blank", slug: "scratch" };
        await saveProblemMetadata(projectRoot, { key: blankKey });
        await saveStash(projectRoot, await loadConfig(), { key: blankKey }, { force: true });
        await Bun.write(join(projectRoot, "src", "main.cpp"), "current work");

        await downloadProblem("blank/scratch");

        await expect(Bun.file(join(projectRoot, "src", "main.cpp")).text()).resolves.toBe(
            "current work",
        );
        await expect(readdir(join(projectRoot, "test"))).resolves.toEqual([]);
        await expect(readProblemMetadata(projectRoot)).resolves.toEqual({ key: blankKey });
    });

    it("stashes a blank workspace under its id before creating plain blank", async () => {
        const projectRoot = await createProject();
        const homeDirectory = join(projectRoot, "home");
        await mkdir(homeDirectory);
        await mkdir(join(projectRoot, "src"));
        await mkdir(join(projectRoot, "test"));
        await Bun.write(
            join(projectRoot, "neoj.toml"),
            '[source]\nfolder = "src"\n[stash]\nauto_stash = true\n',
        );
        await Bun.write(join(projectRoot, "src", "main.cpp"), "scratch work");
        await Bun.write(join(projectRoot, "test", "sample-1.in"), "1 2");
        await saveProblemMetadata(projectRoot, {
            key: { platform: "blank", slug: "scratch" },
        });
        process.env.USERPROFILE = homeDirectory;
        process.env.HOME = homeDirectory;
        process.env.LOCALAPPDATA = join(projectRoot, "local-app-data");
        process.chdir(projectRoot);

        await downloadProblem("blank");

        await expect(
            Bun.file(
                join(
                    projectRoot,
                    ".neoj",
                    "stash",
                    "blank",
                    "scratch",
                    "default",
                    "files",
                    "src",
                    "main.cpp",
                ),
            ).text(),
        ).resolves.toBe("scratch work");
        await expect(
            Bun.file(
                join(
                    projectRoot,
                    ".neoj",
                    "stash",
                    "blank",
                    "scratch",
                    "default",
                    "files",
                    "test",
                    "sample-1.in",
                ),
            ).text(),
        ).resolves.toBe("1 2");
        await expect(readProblemMetadata(projectRoot)).resolves.toEqual({
            key: { platform: "blank", slug: "default" },
        });
        await expect(readdir(join(projectRoot, "test"))).resolves.toEqual([]);
    });

    it("does not stash the plain blank workspace when switching to another blank", async () => {
        const projectRoot = await createProject();
        const homeDirectory = join(projectRoot, "home");
        await mkdir(homeDirectory);
        await mkdir(join(projectRoot, "src"));
        await mkdir(join(projectRoot, "test"));
        await Bun.write(
            join(projectRoot, "neoj.toml"),
            '[source]\nfolder = "src"\n[stash]\nauto_stash = true\nauto_apply = true\n',
        );
        await Bun.write(join(projectRoot, "src", "main.cpp"), "scratch work");
        await Bun.write(join(projectRoot, "test", "sample-1.in"), "1 2");
        await saveProblemMetadata(projectRoot, {
            key: { platform: "blank", slug: "default" },
        });
        process.env.USERPROFILE = homeDirectory;
        process.env.HOME = homeDirectory;
        process.env.LOCALAPPDATA = join(projectRoot, "local-app-data");
        process.chdir(projectRoot);

        await downloadProblem("blank/scratch");

        await expect(readProblemMetadata(projectRoot)).resolves.toEqual({
            key: { platform: "blank", slug: "scratch" },
        });
        await expect(
            findStash(projectRoot, { platform: "blank", slug: "default" }),
        ).resolves.toBeUndefined();
    });

    it("does not restore a stash recorded for the plain blank workspace", async () => {
        const projectRoot = await createProject();
        const homeDirectory = join(projectRoot, "home");
        await mkdir(homeDirectory);
        await mkdir(join(projectRoot, "src"));
        await mkdir(join(projectRoot, "test"));
        await Bun.write(
            join(projectRoot, "neoj.toml"),
            '[source]\nfolder = "src"\n[stash]\nauto_apply = true\n',
        );
        await Bun.write(join(projectRoot, "src", "main.cpp"), "working");
        const stashDirectory = join(projectRoot, ".neoj", "stash", "blank", "default");
        await mkdir(join(stashDirectory, "files", "src"), { recursive: true });
        await Bun.write(join(stashDirectory, "files", "src", "main.cpp"), "stashed");
        await Bun.write(
            join(stashDirectory, "meta.json"),
            `${JSON.stringify({
                platform: "blank",
                slug: "default",
                saved_at: new Date().toISOString(),
                include: ["src/**/*"],
                file_count: 1,
            })}\n`,
        );
        process.env.USERPROFILE = homeDirectory;
        process.env.HOME = homeDirectory;
        process.env.LOCALAPPDATA = join(projectRoot, "local-app-data");
        process.chdir(projectRoot);

        await downloadProblem("blank");

        await expect(Bun.file(join(projectRoot, "src", "main.cpp")).text()).resolves.toBe(
            "working",
        );
    });

    it("restores the previous files and metadata when the blank template fails", async () => {
        const projectRoot = await createProject();
        const homeDirectory = join(projectRoot, "home");
        await mkdir(homeDirectory);
        await mkdir(join(projectRoot, "src"));
        await Bun.write(
            join(projectRoot, "neoj.toml"),
            '[source]\nfolder = "src"\n[template]\nenable = true\nfolder = "missing-template"\n',
        );
        await mkdir(join(projectRoot, "test"));
        await Bun.write(join(projectRoot, "test", "sample-1.in"), "keep");
        const previous = {
            url: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
        };
        await saveProblemMetadata(projectRoot, previous);
        process.env.USERPROFILE = homeDirectory;
        process.env.HOME = homeDirectory;
        process.env.LOCALAPPDATA = join(projectRoot, "local-app-data");
        process.chdir(projectRoot);

        await expect(downloadProblem("blank")).rejects.toThrow("does not exist");

        await expect(Bun.file(join(projectRoot, "test", "sample-1.in")).text()).resolves.toBe(
            "keep",
        );
        await expect(readProblemMetadata(projectRoot)).resolves.toEqual(previous);
    });

    it("treats only the exact lowercase blank argument as a blank workspace", async () => {
        await expect(downloadProblem("BLANK")).rejects.toThrow(
            "Expected a problem URL from a supported platform (Aizu Online Judge, AtCoder, Codeforces, MOFE, ShareOJ, yukicoder).",
        );
    });

    it("rejects unsupported problem URLs", async () => {
        await expect(downloadProblem("https://example.com/problems/no/480")).rejects.toThrow(
            "Expected a problem URL from a supported platform (Aizu Online Judge, AtCoder, Codeforces, MOFE, ShareOJ, yukicoder).",
        );
    });
});
