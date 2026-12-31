import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
    formatOutcome,
    formatOutcomeList,
    outcomeToJson,
    runResult,
    watchSubmission,
} from "@/feature/result";
import { saveAuth, setAuthStoreForTesting } from "@/lib/auth";
import { rememberLanguageNames, rememberProblemTitles } from "@/lib/cache/names";
import type { Config } from "@/lib/project/config";
import { saveSubmissionRecord } from "@/lib/project/submission-record";
import type { TrackedSubmission } from "@/lib/result/track";
import { createAnsiStyles } from "@/lib/util/ansi";

import { installMemoryAuthStore } from "./helpers/mock-auth-store";

const originalFetch = globalThis.fetch;
type FetchHandler = (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch>;
let testRoot: string | undefined;
let cacheRoot: string | undefined;

function setFetch(handler: FetchHandler): void {
    globalThis.fetch = Object.assign(handler, { preconnect: originalFetch.preconnect });
}

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
    });
}

function createCapture(options: { isTTY?: boolean } = {}) {
    let text = "";
    return {
        stream: {
            isTTY: options.isTTY,
            write(chunk: string) {
                text += chunk;
                return true;
            },
        },
        text: () => text,
    };
}

const config = { progress: { osc: "auto" } } as Config;

const accepted: TrackedSubmission = {
    platform: "atcoder",
    problemUrl: "https://atcoder.jp/contests/abc001/tasks/abc001_1",
    contestUrl: "https://atcoder.jp/contests/abc001",
    submission: {
        id: "123",
        url: "https://atcoder.jp/contests/abc001/submissions/123",
        verdict: "AC",
        language: "C++ (GCC 12)",
        submittedAt: "2024-01-02T03:04:05Z",
        timeMs: 12,
        memoryKb: 1024,
    },
    pending: false,
};

const pending: TrackedSubmission = {
    platform: "yukicoder",
    submission: {
        id: "266299",
        url: "https://yukicoder.me/submissions/266299",
        verdict: "WJ",
    },
    pending: true,
};

beforeEach(async () => {
    installMemoryAuthStore();
    cacheRoot = await mkdtemp(join(tmpdir(), "neoj-result-cache-"));
});

afterEach(async () => {
    globalThis.fetch = originalFetch;
    setAuthStoreForTesting(undefined);
    if (testRoot !== undefined) {
        await rm(testRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
        testRoot = undefined;
    }
    if (cacheRoot !== undefined) {
        await rm(cacheRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
        cacheRoot = undefined;
    }
});

describe("result output formatting", () => {
    it("serializes all fields with null for unavailable values", () => {
        expect(outcomeToJson(accepted)).toEqual({
            platform: "atcoder",
            problemUrl: "https://atcoder.jp/contests/abc001/tasks/abc001_1",
            contestUrl: "https://atcoder.jp/contests/abc001",
            submission: {
                id: "123",
                url: "https://atcoder.jp/contests/abc001/submissions/123",
                verdict: "AC",
                language: "C++ (GCC 12)",
                submittedAt: "2024-01-02T03:04:05Z",
                timeMs: 12,
                memoryKb: 1024,
            },
        });
        expect(outcomeToJson(pending)).toEqual({
            platform: "yukicoder",
            problemUrl: null,
            contestUrl: null,
            submission: {
                id: "266299",
                url: "https://yukicoder.me/submissions/266299",
                verdict: "WJ",
                language: null,
                submittedAt: null,
                timeMs: null,
                memoryKb: null,
            },
        });
    });

    it("formats one outcome with vertical bars and dashes for missing values", () => {
        const text = formatOutcome(pending);
        expect(text).toMatch(/^Platform\s+│ yukicoder$/mu);
        expect(text).toMatch(/^Verdict\s+│ WJ$/mu);
        expect(text).toMatch(/^Language\s+│ -$/mu);
        expect(text).toMatch(/^Time\s+│ -$/mu);
        expect(text).toMatch(/^Problem\s+│ -$/mu);
        expect(text).toMatch(/^Submitted\s+│ -$/mu);
        expect(text).not.toContain("\u001B");
    });

    it("formats submission times in the local time zone for human output", () => {
        const local = new Date(accepted.submission.submittedAt!);
        const pad = (value: number) => String(value).padStart(2, "0");
        const expected = `${local.getFullYear()}-${pad(local.getMonth() + 1)}-${pad(local.getDate())} ${pad(local.getHours())}:${pad(local.getMinutes())}:${pad(local.getSeconds())}`;

        expect(formatOutcome(accepted)).toMatch(new RegExp(`^Submitted\\s+│ ${expected}$`, "mu"));
        const list = formatOutcomeList({
            platform: "atcoder",
            scope: "problem",
            scopeLabel: "abc001_1",
            submissions: [accepted],
        });
        expect(list.split("\n")[3]).toContain(expected);
        expect(outcomeToJson(accepted).submission).toMatchObject({
            submittedAt: "2024-01-02T03:04:05Z",
        });
    });

    it("formats an empty list with a scope header", () => {
        expect(
            formatOutcomeList({
                platform: "atcoder",
                scope: "contest",
                scopeLabel: "abc490",
                submissions: [],
            }),
        ).toBe("AtCoder · Contest submissions (abc490)\nNo submissions found.");
        expect(
            formatOutcomeList({
                platform: "yukicoder",
                scope: "problem",
                scopeLabel: "480",
                submissions: [],
            }),
        ).toBe("yukicoder · Problem submissions (480)\nNo submissions found.");
    });

    it("prefers the display name in the list header", () => {
        expect(
            formatOutcomeList({
                platform: "atcoder",
                scope: "contest",
                scopeLabel: "abc490",
                scopeName: "AtCoder Beginner Contest 490",
                submissions: [],
            }),
        ).toBe(
            "AtCoder · Contest submissions (AtCoder Beginner Contest 490)\nNo submissions found.",
        );
        expect(
            formatOutcomeList({
                platform: "yukicoder",
                scope: "problem",
                scopeLabel: "480",
                scopeName: "No.480 合計",
                submissions: [],
            }),
        ).toBe("yukicoder · Problem submissions (No.480 合計)\nNo submissions found.");
    });

    it("formats the contest list with problem names instead of IDs", () => {
        const result = {
            platform: "atcoder" as const,
            scope: "contest" as const,
            scopeLabel: "abc001",
            scopeName: "AtCoder Beginner Contest 001",
            problemTitles: {
                "https://atcoder.jp/contests/abc001/tasks/abc001_1": "A - Sample Problem",
            },
            languageLabels: { "C++ (GCC 12)": "C++ (GCC 12.2.0)" },
            submissions: [accepted, pending],
        };
        const plain = formatOutcomeList(result);
        const lines = plain.split("\n");
        expect(lines[0]).toBe("AtCoder · Contest submissions (AtCoder Beginner Contest 001)");
        expect(lines[1]).toContain("PROBLEM");
        expect(lines[1]).not.toContain("ID");
        expect(lines[1]).toContain("VERDICT");
        expect(lines[1]).toContain("LANGUAGE");
        expect(lines[1]).toContain("SUBMITTED");
        expect(lines[1]).toContain("URL");
        expect(lines[1]).toContain("│");
        expect(lines[2]).toContain("─┼─");
        expect(lines[3]).toContain("A - Sample Problem");
        expect(lines[3]).toContain("C++ (GCC 12.2.0)");
        expect(lines[3]).toContain("AC");
        expect(lines[3]).toContain("│");
        expect(lines[4]).toContain("WJ");
        expect(lines[4]).toContain("-");
        expect(plain).not.toContain("\u001B");

        const colored = formatOutcomeList(result, { styles: createAnsiStyles(true) });
        expect(colored).toContain("\u001B[32mAC\u001B[0m");
        expect(colored).toContain("\u001B[33mWJ\u001B[0m");
        expect(colored).toContain(
            "\u001B[1mAtCoder · Contest submissions (AtCoder Beginner Contest 001)\u001B[0m",
        );
        expect(colored).toContain("│");
    });

    it("falls back to problem identifiers when a contest title is unavailable", () => {
        const atCoder = formatOutcomeList({
            platform: "atcoder",
            scope: "contest",
            scopeLabel: "abc001",
            submissions: [accepted],
        });
        expect(atCoder.split("\n")[3]).toContain("abc001_1");

        const mofe = formatOutcomeList({
            platform: "mofe",
            scope: "contest",
            scopeLabel: "abc123",
            submissions: [
                {
                    platform: "mofe",
                    problemUrl: "https://mofecoder.com/contests/abc123/tasks/task_a",
                    submission: {
                        id: "1",
                        url: "https://mofecoder.com/contests/abc123/submissions/1",
                        verdict: "AC",
                    },
                    pending: false,
                },
            ],
        });
        expect(mofe.split("\n")[3]).toContain("task_a");

        const shareOj = formatOutcomeList({
            platform: "shareoj",
            scope: "contest",
            scopeLabel: "6hxOlRWKFEHO8PdlMXxVPN",
            submissions: [
                {
                    platform: "shareoj",
                    problemUrl: "https://www.share-oj.net/problems/04N9rxR9eGNCjAvBNfjU8Z",
                    submission: {
                        id: "02515831-bafa-45f1-8ab7-ff8ffd7b5c13",
                        url: "https://www.share-oj.net/my/submissions/04N9rxR9eGNCjAvBNfjU8Z",
                        verdict: "AC",
                    },
                    pending: false,
                },
            ],
        });
        expect(shareOj.split("\n")[3]).toContain("04N9rxR9eGNCjAvBNfjU8Z");

        const yukicoder = formatOutcomeList({
            platform: "yukicoder",
            scope: "contest",
            scopeLabel: "999",
            submissions: [
                {
                    platform: "yukicoder",
                    problemUrl: "https://yukicoder.me/problems/no/480",
                    submission: {
                        id: "7",
                        url: "https://yukicoder.me/submissions/7",
                        verdict: "AC",
                    },
                    pending: false,
                },
            ],
        });
        expect(yukicoder.split("\n")[3]).toContain("No. 480");
    });

    it("keeps the ID column for problem-scoped lists", () => {
        const problemResult = {
            platform: "atcoder" as const,
            scope: "problem" as const,
            scopeLabel: "abc001_1",
            scopeName: "A - Sample Problem",
            problemTitles: {
                "https://atcoder.jp/contests/abc001/tasks/abc001_1": "A - Sample Problem",
            },
            languageLabels: { "C++ (GCC 12)": "C++ (GCC 12.2.0)" },
            submissions: [accepted],
        };
        const lines = formatOutcomeList(problemResult).split("\n");
        expect(lines[0]).toBe("AtCoder · Problem submissions (A - Sample Problem)");
        expect(lines[1]).toContain("ID");
        expect(lines[1]).not.toContain("PROBLEM");
        expect(lines[3]).toContain("123");
        expect(lines[3]).toContain("C++ (GCC 12.2.0)");
    });

    it("shows the problem name above the problem URL", () => {
        const named = formatOutcome(accepted, { problemName: "A - Sample Problem" });
        expect(named).toMatch(/^Problem\s+│ A - Sample Problem$/mu);
        expect(named).toMatch(
            /^Problem URL\s+│ https:\/\/atcoder\.jp\/contests\/abc001\/tasks\/abc001_1$/mu,
        );

        const fallback = formatOutcome(accepted);
        expect(fallback).toMatch(/^Problem\s+│ abc001_1$/mu);
        expect(fallback).toContain("https://atcoder.jp/contests/abc001/tasks/abc001_1");
    });

    it("colors single outcomes only when styles are enabled", () => {
        const colored = formatOutcome(accepted, { styles: createAnsiStyles(true) });
        expect(colored).toContain("\u001B[32mAC\u001B[0m");
        expect(colored).toContain("\u001B[36mhttps://atcoder.jp/contests/abc001\u001B[0m");
        expect(formatOutcome(accepted)).not.toContain("\u001B");

        const translated = formatOutcome(accepted, { languageLabel: "C++ (GCC 12.2.0)" });
        expect(translated).toMatch(/^Language\s+│ C\+\+ \(GCC 12\.2\.0\)$/mu);
    });

    it("matches ShareOJ isolate runtime IDs to catalog language labels", () => {
        const outcome: TrackedSubmission = {
            platform: "shareoj",
            problemUrl: "https://www.share-oj.net/problems/04N9rxR9eGNCjAvBNfjU8Z",
            submission: {
                id: "02515831-bafa-45f1-8ab7-ff8ffd7b5c13",
                url: "https://www.share-oj.net/my/submissions/04N9rxR9eGNCjAvBNfjU8Z",
                verdict: "AC",
                language: "cpp23-gcc-isolate",
            },
            pending: false,
        };
        const list = formatOutcomeList({
            platform: "shareoj",
            scope: "problem",
            scopeLabel: "04N9rxR9eGNCjAvBNfjU8Z",
            languageLabels: { "cpp23-gcc": "C++23 (GCC)" },
            submissions: [outcome],
        });
        expect(list).toContain("C++23 (GCC)");
        expect(list).not.toContain("cpp23-gcc-isolate");

        const fallback = formatOutcomeList({
            platform: "shareoj",
            scope: "problem",
            scopeLabel: "04N9rxR9eGNCjAvBNfjU8Z",
            submissions: [outcome],
        });
        expect(fallback).toContain("cpp23-gcc-isolate");
    });
});

describe("watchSubmission", () => {
    it("polls with backoff until Accepted and prints only the settled outcome", async () => {
        const stdout = createCapture();
        const stderr = createCapture();
        const delays: number[] = [];
        const outcomes = [pending, pending, accepted];
        let calls = 0;

        const result = await watchSubmission({
            cacheDirectory: cacheRoot,
            fetch: async () => outcomes[calls++]!,
            stdout: stdout.stream,
            stderr: stderr.stream,
            progress: true,
            sleep: async (milliseconds) => {
                delays.push(milliseconds);
            },
            handleSignals: false,
        });

        expect(result).toEqual({ exitCode: 0, outcome: accepted });
        expect(delays).toEqual([2000, 4000]);
        expect(stderr.text()).toBe("Waiting for submission 266299... (WJ)\n");
        expect(stdout.text()).toBe(`${formatOutcome(accepted)}\n`);
        expect(calls).toBe(3);
    });

    it("uses a spinner for the waiting status on a terminal", async () => {
        const stdout = createCapture();
        const stderr = createCapture({ isTTY: true });
        let calls = 0;
        const result = await watchSubmission({
            cacheDirectory: cacheRoot,
            fetch: async () => (++calls === 1 ? pending : accepted),
            stdout: stdout.stream,
            stderr: stderr.stream,
            progress: true,
            sleep: async () => {},
            handleSignals: false,
        });

        expect(result.exitCode).toBe(0);
        expect(stderr.text()).toContain("Waiting for submission 266299... (WJ)");
        expect(stderr.text()).toContain("\u001B[?25l");
        expect(stderr.text()).toContain("\u001B[?25h");
        expect(stdout.text()).toBe(`${formatOutcome(accepted)}\n`);
    });

    it("adds a blank line before the outcome only when requested", async () => {
        const stdout = createCapture();
        await watchSubmission({
            cacheDirectory: cacheRoot,
            fetch: async () => accepted,
            stdout: stdout.stream,
            stderr: createCapture().stream,
            blankLineBeforeOutcome: true,
            handleSignals: false,
        });
        expect(stdout.text()).toBe(`\n${formatOutcome(accepted)}\n`);
    });

    it("uses the recorded problem name when it matches the watched problem", async () => {
        const stdout = createCapture();
        const result = await watchSubmission({
            cacheDirectory: cacheRoot,
            fetch: async () => accepted,
            problemUrl: accepted.problemUrl,
            problemName: "A - Sample Problem",
            stdout: stdout.stream,
            stderr: createCapture().stream,
            handleSignals: false,
        });
        expect(result.exitCode).toBe(0);
        expect(stdout.text()).toMatch(/^Problem\s+│ A - Sample Problem$/mu);
        expect(stdout.text()).toMatch(/^Problem URL\s+│ https:\/\/atcoder\.jp/mu);
    });

    it("does not apply a recorded problem name to a different problem", async () => {
        const stdout = createCapture();
        await watchSubmission({
            cacheDirectory: cacheRoot,
            fetch: async () => accepted,
            problemUrl: "https://atcoder.jp/contests/abc999/tasks/abc999_a",
            problemName: "B - Other Problem",
            stdout: stdout.stream,
            stderr: createCapture().stream,
            handleSignals: false,
        });
        expect(stdout.text()).toMatch(/^Problem\s+│ abc001_1$/mu);
        expect(stdout.text()).not.toContain("B - Other Problem");
    });

    it("uses catalog labels for ShareOJ isolate runtime IDs without a network lookup", async () => {
        const outcome: TrackedSubmission = {
            platform: "shareoj",
            problemUrl: "https://www.share-oj.net/problems/04N9rxR9eGNCjAvBNfjU8Z",
            submission: {
                id: "02515831-bafa-45f1-8ab7-ff8ffd7b5c13",
                url: "https://www.share-oj.net/my/submissions/04N9rxR9eGNCjAvBNfjU8Z",
                verdict: "AC",
                language: "cpp23-gcc-isolate",
            },
            pending: false,
        };
        let networkCalled = false;
        setFetch(async () => {
            networkCalled = true;
            throw new Error("unexpected network");
        });
        const stdout = createCapture();
        const result = await watchSubmission({
            cacheDirectory: cacheRoot,
            fetch: async () => outcome,
            languageLabels: { "cpp23-gcc": "C++23 (GCC)" },
            stdout: stdout.stream,
            stderr: createCapture().stream,
            handleSignals: false,
        });
        expect(result.exitCode).toBe(0);
        expect(stdout.text()).toMatch(/^Language\s+│ C\+\+23 \(GCC\)$/mu);
        expect(networkCalled).toBe(false);
    });

    it("reports exit code 2 for a settled non-Accepted verdict", async () => {
        const stdout = createCapture();
        const stderr = createCapture();
        const wrong: TrackedSubmission = {
            ...accepted,
            submission: { ...accepted.submission, verdict: "WA" },
        };
        const result = await watchSubmission({
            cacheDirectory: cacheRoot,
            fetch: async () => wrong,
            stdout: stdout.stream,
            stderr: stderr.stream,
            handleSignals: false,
        });
        expect(result.exitCode).toBe(2);
        expect(result.outcome).toBe(wrong);
        expect(stderr.text()).toBe("");
        expect(stdout.text()).toMatch(/^Verdict\s+│ WA$/mu);
    });

    it("prints JSON once when settled in JSON mode", async () => {
        const stdout = createCapture();
        const result = await watchSubmission({
            cacheDirectory: cacheRoot,
            fetch: async () => accepted,
            json: true,
            stdout: stdout.stream,
            stderr: createCapture().stream,
            handleSignals: false,
        });
        expect(result.exitCode).toBe(0);
        expect(JSON.parse(stdout.text())).toEqual(outcomeToJson(accepted));
        expect(stdout.text().match(/"platform"/gu)).toHaveLength(1);
        expect(stdout.text()).not.toContain("Platform");
    });

    it("backs off to at most ten seconds and stops at the timeout", async () => {
        const delays: number[] = [];
        let clock = 0;
        const result = watchSubmission({
            cacheDirectory: cacheRoot,
            fetch: async () => pending,
            timeoutSeconds: 16,
            sleep: async (milliseconds) => {
                delays.push(milliseconds);
                clock += milliseconds;
            },
            now: () => clock,
            handleSignals: false,
            stdout: createCapture().stream,
            stderr: createCapture().stream,
        });
        const error = await result.catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toBe(
            "Timed out after 16 second(s) waiting for submission 266299 to finish judging.",
        );
        // 2s + 4s + 8s backoff, then only the remaining 2s.
        expect(delays).toEqual([2000, 4000, 8000, 2000]);
    });

    it("caps the poll delay at ten seconds when no timeout is set", async () => {
        const delays: number[] = [];
        let calls = 0;
        const result = await watchSubmission({
            cacheDirectory: cacheRoot,
            fetch: async () => {
                calls += 1;
                return calls <= 4 ? pending : accepted;
            },
            sleep: async (milliseconds) => {
                delays.push(milliseconds);
            },
            handleSignals: false,
            stdout: createCapture().stream,
            stderr: createCapture().stream,
        });
        expect(result.exitCode).toBe(0);
        expect(delays).toEqual([2000, 4000, 8000, 10000]);
    });

    it("returns 130 when aborted before the first fetch", async () => {
        const controller = new AbortController();
        controller.abort();
        let called = false;
        const result = await watchSubmission({
            cacheDirectory: cacheRoot,
            fetch: async () => {
                called = true;
                return accepted;
            },
            signal: controller.signal,
            stdout: createCapture().stream,
            stderr: createCapture().stream,
        });
        expect(result).toEqual({ exitCode: 130, interrupted: true });
        expect(called).toBe(false);
    });

    it("returns 130 when aborted while sleeping", async () => {
        const controller = new AbortController();
        const stdout = createCapture();
        let fetchCalls = 0;
        const promise = watchSubmission({
            cacheDirectory: cacheRoot,
            fetch: async () => {
                fetchCalls += 1;
                return pending;
            },
            signal: controller.signal,
            sleep: () => {
                setTimeout(() => controller.abort(), 0);
                return new Promise<void>(() => {});
            },
            stdout: stdout.stream,
            stderr: createCapture().stream,
        });
        const result = await promise;
        expect(result).toEqual({ exitCode: 130, interrupted: true });
        expect(fetchCalls).toBe(1);
        expect(stdout.text()).toBe("");
    });

    it("returns 130 when aborted during a fetch", async () => {
        const controller = new AbortController();
        const result = await watchSubmission({
            cacheDirectory: cacheRoot,
            fetch: async () => {
                controller.abort();
                return accepted;
            },
            signal: controller.signal,
            stdout: createCapture().stream,
            stderr: createCapture().stream,
        });
        expect(result).toEqual({ exitCode: 130, interrupted: true });
    });

    it("emits OSC 9;4 indeterminate progress and clears it on settle", async () => {
        const stderr = createCapture({ isTTY: true });
        let calls = 0;
        const result = await watchSubmission({
            cacheDirectory: cacheRoot,
            fetch: async () => (++calls === 1 ? pending : accepted),
            osc: true,
            sleep: async () => {},
            stdout: createCapture().stream,
            stderr: stderr.stream,
            handleSignals: false,
        });
        expect(result.exitCode).toBe(0);
        expect(stderr.text()).toContain("\u001B]9;4;3\u0007");
        expect(stderr.text()).toContain("\u001B]9;4;0\u0007");

        const quiet = createCapture({ isTTY: true });
        let quietCalls = 0;
        await watchSubmission({
            cacheDirectory: cacheRoot,
            fetch: async () => (++quietCalls === 1 ? pending : accepted),
            osc: true,
            progress: false,
            sleep: async () => {},
            stdout: createCapture().stream,
            stderr: quiet.stream,
            handleSignals: false,
        });
        expect(quiet.text()).toBe("");
    });
});

describe("runResult", () => {
    async function createRoot(metadata: Record<string, unknown> = {}) {
        testRoot = await mkdtemp(join(tmpdir(), "neoj-result-test-"));
        await mkdir(join(testRoot, ".neoj"), { recursive: true });
        await writeFile(join(testRoot, ".neoj", "problem.json"), `${JSON.stringify(metadata)}\n`);
        return testRoot;
    }

    const yukicoderProblem = { url: "https://yukicoder.me/problems/no/480" };

    it("validates --timeout and --watch arguments before reading the project", async () => {
        const root = await createRoot(yukicoderProblem);
        await expect(
            runResult({
                projectRoot: root,
                config,
                cacheDirectory: join(root, "cache"),
                timeoutSeconds: 5,
            }),
        ).rejects.toThrow("--timeout requires --watch.");
        await expect(
            runResult({
                projectRoot: root,
                config,
                cacheDirectory: join(root, "cache"),
                watch: true,
            }),
        ).rejects.toThrow(
            "--watch requires a submission ID or URL. Run without arguments to list recent submissions instead.",
        );
    });

    it("lists the latest five yukicoder submissions from local records", async () => {
        const root = await createRoot(yukicoderProblem);
        const stdout = createCapture();
        const empty = await runResult({
            projectRoot: root,
            config,
            cacheDirectory: join(root, "cache"),
            stdout: stdout.stream,
            stderr: createCapture().stream,
        });
        expect(empty.exitCode).toBe(0);
        expect(stdout.text()).toBe(
            "yukicoder · Problem submissions (480)\nNo submissions found.\n",
        );

        for (let index = 1; index <= 6; index += 1) {
            await saveSubmissionRecord(root, {
                platform: "yukicoder",
                id: String(index),
                url: `https://yukicoder.me/submissions/${index}`,
                problemUrl: "https://yukicoder.me/problems/no/480",
                submittedAt: `2024-01-0${index}T00:00:00Z`,
                language: "5001",
            });
        }
        const table = createCapture();
        const listed = await runResult({
            projectRoot: root,
            config,
            cacheDirectory: join(root, "cache"),
            stdout: table.stream,
            stderr: createCapture().stream,
        });
        expect(listed.exitCode).toBe(0);
        const lines = table.text().trimEnd().split("\n");
        expect(lines).toHaveLength(8);
        expect(lines[0]).toBe("yukicoder · Problem submissions (480)");
        expect(lines[1]).toContain("ID");
        expect(lines[2]).toContain("┼");
        expect(lines[3]).toMatch(/^6\s/u);
        expect(lines[7]).toMatch(/^2\s/u);

        const originalNoColor = process.env.NO_COLOR;
        const originalForceColor = process.env.FORCE_COLOR;
        delete process.env.NO_COLOR;
        delete process.env.FORCE_COLOR;
        try {
            const colorTty = createCapture({ isTTY: true });
            await runResult({
                projectRoot: root,
                config,
                cacheDirectory: join(root, "cache"),
                stdout: colorTty.stream,
                stderr: createCapture().stream,
            });
            expect(colorTty.text()).toContain("\u001B[1m");
            expect(colorTty.text()).toContain("│");
        } finally {
            if (originalNoColor === undefined) {
                delete process.env.NO_COLOR;
            } else {
                process.env.NO_COLOR = originalNoColor;
            }
            if (originalForceColor === undefined) {
                delete process.env.FORCE_COLOR;
            } else {
                process.env.FORCE_COLOR = originalForceColor;
            }
        }

        const json = createCapture();
        const listedJson = await runResult({
            projectRoot: root,
            config,
            cacheDirectory: join(root, "cache"),
            json: true,
            stdout: json.stream,
            stderr: createCapture().stream,
        });
        expect(listedJson.exitCode).toBe(0);
        const parsed = JSON.parse(json.text()) as Array<Record<string, unknown>>;
        expect(parsed).toHaveLength(5);
        expect(parsed.map((entry) => (entry.submission as { id: string }).id)).toEqual([
            "6",
            "5",
            "4",
            "3",
            "2",
        ]);
        expect(parsed[0]).toMatchObject({
            platform: "yukicoder",
            problemUrl: "https://yukicoder.me/problems/no/480",
            submission: {
                id: "6",
                verdict: "-",
                language: "5001",
                submittedAt: "2024-01-06T00:00:00Z",
                timeMs: null,
                memoryKb: null,
            },
        });
    });

    it("uses cached problem and language names without network when offline", async () => {
        const root = await createRoot(yukicoderProblem);
        const cacheDirectory = join(root, "cache");
        await rememberProblemTitles(
            "yukicoder",
            { "https://yukicoder.me/problems/no/480": "No.480 合計" },
            { cacheDirectory },
        );
        await rememberLanguageNames(
            "yukicoder",
            { "5001": { name: "C++", detail: "17" } },
            { cacheDirectory },
        );
        await saveSubmissionRecord(root, {
            platform: "yukicoder",
            id: "7",
            url: "https://yukicoder.me/submissions/7",
            problemUrl: "https://yukicoder.me/problems/no/480",
            submittedAt: "2024-01-02T00:00:00Z",
            language: "5001",
        });
        let networkCalled = false;
        setFetch(async () => {
            networkCalled = true;
            throw new Error("offline");
        });
        const stdout = createCapture();
        const result = await runResult({
            projectRoot: root,
            config,
            cacheDirectory,
            stdout: stdout.stream,
            stderr: createCapture().stream,
        });
        expect(result.exitCode).toBe(0);
        expect(networkCalled).toBe(false);
        const lines = stdout.text().trimEnd().split("\n");
        expect(lines[0]).toBe("yukicoder · Problem submissions (No.480 合計)");
        expect(lines[1]).toContain("ID");
        expect(lines[3]).toContain("C++ (17)");
    });

    it("resolves ShareOJ isolate runtime names in a single lookup", async () => {
        const root = await createRoot({
            url: "https://www.share-oj.net/problems/04N9rxR9eGNCjAvBNfjU8Z",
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
        const result = await runResult({
            projectRoot: root,
            config,
            cacheDirectory: join(root, "cache"),
            argument: "https://www.share-oj.net/my/submissions/04N9rxR9eGNCjAvBNfjU8Z",
            stdout: stdout.stream,
            stderr: createCapture().stream,
        });
        expect(result.exitCode).toBe(0);
        expect(stdout.text()).toMatch(/^Language\s+│ C\+\+23 \(GCC\)$/mu);
        expect(runtimeRequests).toBe(1);

        const json = createCapture();
        await runResult({
            projectRoot: root,
            config,
            cacheDirectory: join(root, "cache"),
            argument: "https://www.share-oj.net/my/submissions/04N9rxR9eGNCjAvBNfjU8Z",
            json: true,
            stdout: json.stream,
            stderr: createCapture().stream,
        });
        expect(JSON.parse(json.text())).toMatchObject({
            submission: { language: "cpp23-gcc-isolate" },
        });
    });

    it("prints a single tracked submission as JSON", async () => {
        const root = await createRoot(yukicoderProblem);
        await saveAuth("yukicoder", { method: "api-key", apiKey: "api-key" });
        setFetch(async (input) => {
            const url = String(input);
            if (url.endsWith("/statuses")) {
                return jsonResponse([{ id: "WA", category: "wrong" }]);
            }
            return jsonResponse({
                submissionId: 266299,
                problemId: 480,
                status: "WA",
                langId: 5001,
                date: "2024-01-02 03:04:05",
            });
        });
        const stdout = createCapture();
        const result = await runResult({
            projectRoot: root,
            config,
            cacheDirectory: join(root, "cache"),
            argument: "266299",
            json: true,
            stdout: stdout.stream,
            stderr: createCapture().stream,
        });
        expect(result.exitCode).toBe(0);
        expect(JSON.parse(stdout.text())).toMatchObject({
            platform: "yukicoder",
            problemUrl: "https://yukicoder.me/problems/480",
            submission: { id: "266299", verdict: "WA", language: "5001" },
        });
    });

    it("watches a submission to settlement and returns its exit code", async () => {
        const root = await createRoot(yukicoderProblem);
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
        const result = await runResult({
            projectRoot: root,
            config,
            cacheDirectory: join(root, "cache"),
            argument: "https://yukicoder.me/submissions/266299",
            watch: true,
            json: true,
            sleep: async () => {},
            stdout: stdout.stream,
            stderr: stderr.stream,
        });
        expect(result).toEqual({ exitCode: 0, interrupted: undefined });
        expect(JSON.parse(stdout.text())).toMatchObject({
            submission: { id: "266299", verdict: "AC", language: "5001" },
        });
        expect(stderr.text()).toBe("Waiting for submission 266299... (WJ)\n");
        expect(submissionCalls).toBe(2);
    });

    it("disables waiting output with progress: false", async () => {
        const root = await createRoot(yukicoderProblem);
        await saveAuth("yukicoder", { method: "api-key", apiKey: "api-key" });
        let submissionCalls = 0;
        setFetch(async (input) => {
            if (String(input).endsWith("/statuses")) {
                return jsonResponse([{ id: "WJ", category: "judging" }]);
            }
            submissionCalls += 1;
            return jsonResponse({
                submissionId: 266299,
                status: submissionCalls === 1 ? "WJ" : "AC",
            });
        });
        const stderr = createCapture({ isTTY: true });
        const stdout = createCapture();
        const result = await runResult({
            projectRoot: root,
            config: { progress: { osc: true } } as Config,
            cacheDirectory: join(root, "cache"),
            argument: "266299",
            watch: true,
            progress: false,
            sleep: async () => {},
            stdout: stdout.stream,
            stderr: stderr.stream,
        });
        expect(result.exitCode).toBe(0);
        expect(submissionCalls).toBe(2);
        expect(stderr.text()).toBe("");
        expect(stdout.text()).toMatch(/^Verdict\s+│ AC$/mu);
    });
});
