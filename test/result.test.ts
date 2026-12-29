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
import type { Config } from "@/lib/project/config";
import { saveSubmissionRecord } from "@/lib/project/submission-record";
import type { TrackedSubmission } from "@/lib/result/track";

import { installMemoryAuthStore } from "./helpers/mock-auth-store";

const originalFetch = globalThis.fetch;
type FetchHandler = (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch>;
let testRoot: string | undefined;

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

    it("formats one outcome and lists with dashes for missing values", () => {
        const text = formatOutcome(pending);
        expect(text).toContain("Platform: yukicoder");
        expect(text).toContain("Verdict: WJ");
        expect(text).toContain("Language: -");
        expect(text).toContain("Time: -");
        expect(text).toContain("Problem: -");

        expect(formatOutcomeList([])).toBe("No submissions found.");
        const list = formatOutcomeList([accepted, pending]);
        const lines = list.split("\n");
        expect(lines[0]).toContain("ID");
        expect(lines[0]).toContain("VERDICT");
        expect(lines[0]).toContain("LANGUAGE");
        expect(lines[0]).toContain("SUBMITTED");
        expect(lines[0]).toContain("URL");
        expect(lines[1]).toContain("123");
        expect(lines[1]).toContain("AC");
        expect(lines[2]).toContain("266299");
        expect(lines[2]).toContain("WJ");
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

    it("reports exit code 2 for a settled non-Accepted verdict", async () => {
        const stdout = createCapture();
        const stderr = createCapture();
        const wrong: TrackedSubmission = {
            ...accepted,
            submission: { ...accepted.submission, verdict: "WA" },
        };
        const result = await watchSubmission({
            fetch: async () => wrong,
            stdout: stdout.stream,
            stderr: stderr.stream,
            handleSignals: false,
        });
        expect(result.exitCode).toBe(2);
        expect(result.outcome).toBe(wrong);
        expect(stderr.text()).toBe("");
        expect(stdout.text()).toContain("Verdict: WA");
    });

    it("prints JSON once when settled in JSON mode", async () => {
        const stdout = createCapture();
        const result = await watchSubmission({
            fetch: async () => accepted,
            json: true,
            stdout: stdout.stream,
            stderr: createCapture().stream,
            handleSignals: false,
        });
        expect(result.exitCode).toBe(0);
        expect(JSON.parse(stdout.text())).toEqual(outcomeToJson(accepted));
        expect(stdout.text().match(/"platform"/gu)).toHaveLength(1);
        expect(stdout.text()).not.toContain("Platform:");
    });

    it("backs off to at most ten seconds and stops at the timeout", async () => {
        const delays: number[] = [];
        let clock = 0;
        const result = watchSubmission({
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
        await expect(runResult({ projectRoot: root, config, timeoutSeconds: 5 })).rejects.toThrow(
            "--timeout requires --watch.",
        );
        await expect(runResult({ projectRoot: root, config, watch: true })).rejects.toThrow(
            "--watch requires a submission ID or URL. Run without arguments to list recent submissions instead.",
        );
    });

    it("lists the latest five yukicoder submissions from local records", async () => {
        const root = await createRoot(yukicoderProblem);
        const stdout = createCapture();
        const empty = await runResult({
            projectRoot: root,
            config,
            stdout: stdout.stream,
            stderr: createCapture().stream,
        });
        expect(empty.exitCode).toBe(0);
        expect(stdout.text()).toBe("No submissions found.\n");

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
            stdout: table.stream,
            stderr: createCapture().stream,
        });
        expect(listed.exitCode).toBe(0);
        const lines = table.text().trimEnd().split("\n");
        expect(lines).toHaveLength(6);
        expect(lines[0]).toContain("ID");
        expect(lines[1]).toMatch(/^6\s/u);
        expect(lines[5]).toMatch(/^2\s/u);

        const json = createCapture();
        const listedJson = await runResult({
            projectRoot: root,
            config,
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
        expect(stdout.text()).toContain("Verdict: AC");
    });
});
