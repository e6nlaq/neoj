import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { decodeShareOjShortId, encodeShareOjShortId } from "@neoj/api/shareoj";

import { saveAuth, setAuthStoreForTesting } from "@/lib/auth";
import { readLanguageNames, readProblemTitles } from "@/lib/cache/names";
import type { ProblemMetadata } from "@/lib/project/problem-metadata";
import type { SubmissionRecord } from "@/lib/project/submission-record";
import { resolveLanguageLabels } from "@/lib/result/names";
import {
    fetchLatestSubmissions as fetchLatestSubmissionsRaw,
    fetchTrackedSubmission,
    isAcceptedVerdict,
    isSubmissionPending,
    parseTrackedSubmissionUrl,
    parseYukicoderSubmissionUrl,
    resolveSubmissionReference,
} from "@/lib/result/track";

import { installMemoryAuthStore } from "./helpers/mock-auth-store";

const originalFetch = globalThis.fetch;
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

const atCoderSubmissionHtml = `
    <table class="table"><tbody>
        <tr><th>Submission Time</th><td><time class="fixtime-full">2024-01-02 03:04:05+0900</time></td></tr>
        <tr><th>Task</th><td><a href="/contests/abc001/tasks/abc001_1">A - Sample</a></td></tr>
        <tr><th>Language</th><td>C++ (GCC 12)</td><th>Score</th><td>100</td></tr>
        <tr><th>Code Size</th><td>120 B</td><th>Status</th><td><span class="label label-success">AC</span></td></tr>
        <tr><th>Exec Time</th><td>12 ms</td><th>Memory</th><td>1024 KB</td></tr>
    </tbody></table>
`;

const atCoderListHtml = `<table id="submission-table2"><thead><tr>
    <th>Submission Time</th><th>Task</th><th>Language</th><th>Status</th>
    </tr></thead><tbody>
    <tr>
        <td class="submission-time"><a href="/contests/abc001/submissions/200">200</a></td>
        <td class="submission-task"><a href="/contests/abc001/tasks/abc001_1">A</a></td>
        <td class="submission-language">C++</td>
        <td class="submission-status">AC</td>
    </tr>
</tbody></table>`;

let cacheRoot: string;

function fetchLatestSubmissions(
    ...args: Parameters<typeof fetchLatestSubmissionsRaw>
): ReturnType<typeof fetchLatestSubmissionsRaw> {
    const [context, options = {}] = args;
    return fetchLatestSubmissionsRaw(context, { cacheDirectory: cacheRoot, ...options });
}

beforeEach(async () => {
    installMemoryAuthStore();
    cacheRoot = await mkdtemp(join(tmpdir(), "neoj-result-track-"));
});

afterEach(async () => {
    globalThis.fetch = originalFetch;
    setAuthStoreForTesting(undefined);
    await rm(cacheRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
});

function record(overrides: Partial<SubmissionRecord> = {}): SubmissionRecord {
    return {
        platform: "atcoder",
        id: "123",
        url: "https://atcoder.jp/contests/abc001/submissions/123",
        problemUrl: "https://atcoder.jp/contests/abc001/tasks/abc001_1",
        contestUrl: "https://atcoder.jp/contests/abc001",
        submittedAt: "2024-01-02T03:04:05Z",
        language: "C++ (GCC 12)",
        ...overrides,
    };
}

describe("parseTrackedSubmissionUrl", () => {
    it("parses URLs for the four tracked platforms", () => {
        expect(
            parseTrackedSubmissionUrl("https://atcoder.jp/contests/abc001/submissions/123/"),
        ).toEqual({
            platform: "atcoder",
            id: "123",
            url: "https://atcoder.jp/contests/abc001/submissions/123",
        });
        expect(
            parseTrackedSubmissionUrl("https://www.mofecoder.com/contests/abc123/submissions/987"),
        ).toEqual({
            platform: "mofe",
            id: "987",
            url: "https://mofecoder.com/contests/abc123/submissions/987",
        });
        expect(
            parseTrackedSubmissionUrl(
                "https://www.share-oj.net/my/submissions/04N9rxR9eGNCjAvBNfjU8Z",
            ),
        ).toEqual({
            platform: "shareoj",
            id: "02515831-bafa-45f1-8ab7-ff8ffd7b5c13",
            url: "https://www.share-oj.net/my/submissions/04N9rxR9eGNCjAvBNfjU8Z",
        });
        expect(parseTrackedSubmissionUrl("https://yukicoder.me/submissions/266299/")).toEqual({
            platform: "yukicoder",
            id: "266299",
            url: "https://yukicoder.me/submissions/266299",
        });
    });

    it("rejects unsupported platforms and malformed URLs", () => {
        expect(() =>
            parseTrackedSubmissionUrl("https://codeforces.com/contest/1/submission/123"),
        ).toThrow("Submission results are not supported for Codeforces.");
        expect(() =>
            parseTrackedSubmissionUrl(
                "https://onlinejudge.u-aizu.ac.jp/status/users/u/submissions/1",
            ),
        ).toThrow("Submission results are not supported for Aizu Online Judge.");
        expect(() => parseTrackedSubmissionUrl("https://example.com/x")).toThrow(
            "Expected a submission URL from AtCoder, MOFE, ShareOJ, or yukicoder",
        );
        expect(() => parseTrackedSubmissionUrl("not a url")).toThrow(
            'Expected a submission URL: "not a url".',
        );
        expect(() => parseYukicoderSubmissionUrl("https://yukicoder.me/problems/480")).toThrow(
            TypeError,
        );
    });
});

describe("verdict helpers", () => {
    it("recognizes Accepted verdicts and pending outcomes", () => {
        expect(isAcceptedVerdict("AC")).toBe(true);
        expect(isAcceptedVerdict(" accepted ")).toBe(true);
        expect(isAcceptedVerdict("WA")).toBe(false);
        const outcome = {
            platform: "atcoder" as const,
            submission: { id: "1", url: "u", verdict: "WJ" },
            pending: true,
        };
        expect(isSubmissionPending(outcome)).toBe(true);
        expect(isSubmissionPending({ ...outcome, pending: false })).toBe(false);
    });
});

describe("resolveSubmissionReference", () => {
    const context = (metadata?: ProblemMetadata, records: SubmissionRecord[] = []) => ({
        metadata,
        records,
    });

    it("uses a URL regardless of the project context", () => {
        expect(
            resolveSubmissionReference(
                "https://yukicoder.me/submissions/266299",
                context({ url: "https://atcoder.jp/contests/abc001/tasks/abc001_1" }),
            ),
        ).toEqual({
            platform: "yukicoder",
            id: "266299",
            url: "https://yukicoder.me/submissions/266299",
        });
    });

    it("uses a matching recorded submission and keeps its hints", () => {
        expect(resolveSubmissionReference("123", context(undefined, [record()]))).toEqual({
            platform: "atcoder",
            id: "123",
            url: "https://atcoder.jp/contests/abc001/submissions/123",
            problemUrl: "https://atcoder.jp/contests/abc001/tasks/abc001_1",
            contestUrl: "https://atcoder.jp/contests/abc001",
        });
    });

    it("matches ShareOJ short IDs and UUIDs to the same record", () => {
        const shareoj = record({
            platform: "shareoj",
            id: "02515831-bafa-45f1-8ab7-ff8ffd7b5c13",
            url: "https://www.share-oj.net/my/submissions/04N9rxR9eGNCjAvBNfjU8Z",
            problemUrl: undefined,
            contestUrl: undefined,
        });
        expect(
            resolveSubmissionReference("04N9rxR9eGNCjAvBNfjU8Z", context(undefined, [shareoj])),
        ).toEqual({
            platform: "shareoj",
            id: "02515831-bafa-45f1-8ab7-ff8ffd7b5c13",
            url: shareoj.url,
        });
    });

    it("rejects an ID recorded on more than one platform", () => {
        const records = [
            record({ id: "123" }),
            record({
                platform: "yukicoder",
                id: "123",
                url: "https://yukicoder.me/submissions/123",
            }),
        ];
        expect(() => resolveSubmissionReference("123", context(undefined, records))).toThrow(
            'Submission ID "123" is recorded for more than one platform (AtCoder, yukicoder).',
        );
    });

    it("rejects a recorded platform that conflicts with the current problem", () => {
        expect(() =>
            resolveSubmissionReference(
                "123",
                context({ url: "https://mofecoder.com/contests/abc123/tasks/task_a" }, [record()]),
            ),
        ).toThrow("the recorded submission is from AtCoder, but the current problem is from MOFE");
    });

    it("rejects an unsupported current problem even when a record matches", () => {
        expect(() =>
            resolveSubmissionReference(
                "123",
                context({ url: "https://codeforces.com/contest/1/problem/A" }, [record()]),
            ),
        ).toThrow("Submission results are not supported for Codeforces.");
    });

    it("rejects a latest record that conflicts with the current problem", () => {
        expect(() =>
            resolveSubmissionReference(
                "999",
                context({ url: "https://atcoder.jp/contests/abc001/tasks/abc001_1" }, [
                    record({
                        platform: "yukicoder",
                        id: "555",
                        url: "https://yukicoder.me/submissions/555",
                    }),
                ]),
            ),
        ).toThrow(
            "the latest submission record is from yukicoder, but the current problem is from AtCoder",
        );
    });

    it("uses the current problem when no record matches", () => {
        expect(
            resolveSubmissionReference(
                "456",
                context({
                    url: "https://atcoder.jp/contests/abc001/tasks/abc001_1",
                    contestUrl: "https://atcoder.jp/contests/abc001",
                }),
            ),
        ).toEqual({
            platform: "atcoder",
            id: "456",
            url: "https://atcoder.jp/contests/abc001/submissions/456",
            contestUrl: "https://atcoder.jp/contests/abc001",
        });
        expect(
            resolveSubmissionReference(
                "456",
                context({ url: "https://mofecoder.com/contests/abc123/tasks/task_a" }),
            ),
        ).toEqual({
            platform: "mofe",
            id: "456",
            url: "https://mofecoder.com/contests/abc123/submissions/456",
        });
        expect(
            resolveSubmissionReference(
                "456",
                context({ url: "https://yukicoder.me/problems/no/480" }),
            ),
        ).toEqual({
            platform: "yukicoder",
            id: "456",
            url: "https://yukicoder.me/submissions/456",
            problemUrl: "https://yukicoder.me/problems/no/480",
        });
    });

    it("uses the latest record's contest when the current problem has no URL", () => {
        expect(
            resolveSubmissionReference(
                "999",
                context(undefined, [
                    record({
                        platform: "mofe",
                        id: "88",
                        url: "https://mofecoder.com/contests/abc123/submissions/88",
                        problemUrl: undefined,
                        contestUrl: undefined,
                    }),
                    record({ id: "123" }),
                ]),
            ),
        ).toEqual({
            platform: "mofe",
            id: "999",
            url: "https://mofecoder.com/contests/abc123/submissions/999",
        });
    });

    it("derives the contest from the latest record when metadata has no URL", () => {
        expect(
            resolveSubmissionReference(
                "999",
                context(undefined, [record({ contestUrl: undefined })]),
            ),
        ).toEqual({
            platform: "atcoder",
            id: "999",
            url: "https://atcoder.jp/contests/abc001/submissions/999",
        });
    });

    it("rejects a bare ID with no platform context", () => {
        expect(() => resolveSubmissionReference("123", context(undefined, []))).toThrow(
            'Cannot determine the platform for submission ID "123". Pass the submission URL, or download a problem first so neoj knows the platform.',
        );
    });

    it("rejects empty, malformed, and mismatched IDs", () => {
        expect(() => resolveSubmissionReference("   ", context(undefined, []))).toThrow(
            "Expected a submission ID or URL.",
        );
        expect(() =>
            resolveSubmissionReference(
                "abc",
                context({ url: "https://yukicoder.me/problems/no/480" }),
            ),
        ).toThrow(
            'Submission ID "abc" is not a yukicoder submission ID. Pass the submission URL instead.',
        );
        expect(() =>
            resolveSubmissionReference(
                "not-an-id",
                context({ url: "https://www.share-oj.net/problems/04N9rxR9eGNCjAvBNfjU8Z" }),
            ),
        ).toThrow(
            'Submission ID "not-an-id" is not a ShareOJ submission ID. Pass the submission URL instead.',
        );
    });
});

describe("fetchTrackedSubmission", () => {
    it("fetches an AtCoder submission through a logged-in client", async () => {
        await saveAuth("atcoder", { revelSession: "session" });
        const requests: string[] = [];
        setFetch(async (input) => {
            const url = String(input);
            requests.push(url);
            if (url === "https://atcoder.jp/settings") {
                return new Response("<html></html>", { status: 200 });
            }
            return new Response(atCoderSubmissionHtml, { status: 200 });
        });

        const outcome = await fetchTrackedSubmission({
            platform: "atcoder",
            id: "123",
            url: "https://atcoder.jp/contests/abc001/submissions/123",
        });
        expect(outcome).toEqual({
            platform: "atcoder",
            problemUrl: "https://atcoder.jp/contests/abc001/tasks/abc001_1",
            contestUrl: "https://atcoder.jp/contests/abc001",
            submission: {
                id: "123",
                url: "https://atcoder.jp/contests/abc001/submissions/123",
                verdict: "AC",
                language: "C++ (GCC 12)",
                submittedAt: Temporal.Instant.from("2024-01-02T03:04:05+09:00").toString(),
                timeMs: 12,
                memoryKb: 1024,
            },
            pending: false,
        });
        expect(requests).toEqual([
            "https://atcoder.jp/settings",
            "https://atcoder.jp/contests/abc001/submissions/123",
        ]);
    });

    it("requires an AtCoder login", async () => {
        await expect(
            fetchTrackedSubmission({
                platform: "atcoder",
                id: "123",
                url: "https://atcoder.jp/contests/abc001/submissions/123",
            }),
        ).rejects.toThrow('Not logged in to AtCoder. Run "neoj login atcoder" and try again.');
    });

    it("fetches a MOFE submission anonymously and with saved auth", async () => {
        setFetch(async () =>
            jsonResponse({
                id: 987,
                status: "AC",
                lang: "cpp23",
                timestamp: "2024-01-02T03:04:05Z",
                execution_time: 12.4,
                execution_memory: 2048,
                task: { slug: "task_a" },
            }),
        );
        const anonymous = await fetchTrackedSubmission({
            platform: "mofe",
            id: "987",
            url: "https://mofecoder.com/contests/abc123/submissions/987",
        });
        expect(anonymous).toMatchObject({
            platform: "mofe",
            contestUrl: "https://mofecoder.com/contests/abc123",
            submission: { id: "987", verdict: "AC", timeMs: 12 },
            pending: false,
        });

        await saveAuth("mofe", {
            accessToken: "tok",
            client: "client-id",
            uid: "uid",
            expiry: String(Math.floor(Date.now() / 1000) + 3600),
        });
        const requests: Array<{ url: string; headers: Headers }> = [];
        setFetch(async (input, init) => {
            const url = String(input);
            requests.push({ url, headers: new Headers(init?.headers) });
            if (url.endsWith("/auth/validate_token")) {
                return new Response(null, { status: 200 });
            }
            return jsonResponse({ id: 987, status: "judging" });
        });
        const pending = await fetchTrackedSubmission({
            platform: "mofe",
            id: "987",
            url: "https://mofecoder.com/contests/abc123/submissions/987",
        });
        expect(pending.pending).toBe(true);
        expect(requests[0]?.url).toBe("https://api.mofecoder.com/api/auth/validate_token");
        expect(requests[1]?.url).toBe(
            "https://api.mofecoder.com/api/contests/abc123/submissions/987",
        );
        expect(requests[1]?.headers.get("access-token")).toBe("tok");
    });

    it("fetches a ShareOJ submission and refreshes an expired token on 401", async () => {
        await saveAuth("shareoj", {
            method: "password",
            accessToken: "expired",
            refreshToken: "refresh",
        });
        const recordBody = {
            id: "02515831-bafa-45f1-8ab7-ff8ffd7b5c13",
            problemId: "7f4a5126-a79a-47a0-a523-4f476156ba7e",
            status: "DONE",
            runtime: "cpp23-gcc",
            createdAt: "2024-01-02T03:04:05Z",
            contestId: "6hxOlRWKFEHO8PdlMXxVPN",
            result: { verdict: "AC", cpuTimeMs: 5, memoryBytes: 1024 },
        };
        let submissionCalls = 0;
        setFetch(async (input, init) => {
            const url = String(input);
            if (url.endsWith("/auth/refresh")) {
                expect(init?.method).toBe("POST");
                return jsonResponse({
                    access_token: "fresh",
                    refresh_token: "refresh-2",
                    expires_in: 3600,
                });
            }
            submissionCalls += 1;
            const authorization = new Headers(init?.headers).get("Authorization");
            if (submissionCalls === 1) {
                expect(authorization).toBe("Bearer expired");
                return jsonResponse({ error: "invalid_token" }, 401);
            }
            expect(authorization).toBe("Bearer fresh");
            return jsonResponse(recordBody);
        });

        const outcome = await fetchTrackedSubmission({
            platform: "shareoj",
            id: "02515831-bafa-45f1-8ab7-ff8ffd7b5c13",
            url: "https://www.share-oj.net/my/submissions/04N9rxR9eGNCjAvBNfjU8Z",
        });
        expect(outcome).toMatchObject({
            platform: "shareoj",
            submission: { verdict: "AC", timeMs: 5, language: "cpp23-gcc" },
            pending: false,
        });
        expect(submissionCalls).toBe(2);
    });

    it("requires a ShareOJ login", async () => {
        await expect(
            fetchTrackedSubmission({
                platform: "shareoj",
                id: "02515831-bafa-45f1-8ab7-ff8ffd7b5c13",
                url: "https://www.share-oj.net/my/submissions/04N9rxR9eGNCjAvBNfjU8Z",
            }),
        ).rejects.toThrow('Not logged in to ShareOJ. Run "neoj login shareoj" and try again.');
    });

    it("requires a yukicoder API key and never calls the API without one", async () => {
        await saveAuth("yukicoder", {
            method: "token",
            token: "ysb_device",
            expiresAt: "2999-01-01T00:00:00Z",
        });
        let called = false;
        setFetch(async () => {
            called = true;
            return jsonResponse({});
        });

        await expect(
            fetchTrackedSubmission({
                platform: "yukicoder",
                id: "266299",
                url: "https://yukicoder.me/submissions/266299",
            }),
        ).rejects.toThrow("yukicoder submission results require an API key.");
        expect(called).toBe(false);
    });

    it("reads a yukicoder submission with the official API and classifies statuses", async () => {
        await saveAuth("yukicoder", { method: "api-key", apiKey: "api-key" });
        const requests: string[] = [];
        setFetch(async (input) => {
            const url = String(input);
            requests.push(url);
            if (url === "https://yukicoder.me/api/v1/statuses") {
                return jsonResponse([
                    { id: "AC", category: "success", description: "Accepted" },
                    { id: "WJ", category: "judging", description: null },
                ]);
            }
            return jsonResponse({
                submissionId: 266299,
                problemId: 480,
                submitterId: 123,
                langId: 5001,
                status: "WJ",
                firstStatus: "WJ",
                runTimeMs: null,
                score: null,
                date: "2024-01-02 03:04:05",
            });
        });

        const outcome = await fetchTrackedSubmission({
            platform: "yukicoder",
            id: "266299",
            url: "https://yukicoder.me/submissions/266299",
        });
        expect(outcome).toEqual({
            platform: "yukicoder",
            problemUrl: "https://yukicoder.me/problems/480",
            submission: {
                id: "266299",
                url: "https://yukicoder.me/submissions/266299",
                verdict: "WJ",
                language: "5001",
                submittedAt: Temporal.Instant.from("2024-01-02T03:04:05+09:00").toString(),
            },
            pending: true,
        });
        expect(requests).toContain("https://yukicoder.me/api/v1/statuses");
        expect(requests).toContain("https://yukicoder.me/api/v1/submissions/266299");
    });

    it("reports unauthorized yukicoder responses with the submission URL", async () => {
        await saveAuth("yukicoder", { method: "api-key", apiKey: "api-key" });
        setFetch(async (input) => {
            if (String(input).endsWith("/statuses")) {
                return jsonResponse([]);
            }
            return new Response("denied", { status: 403 });
        });

        const error = await fetchTrackedSubmission({
            platform: "yukicoder",
            id: "266299",
            url: "https://yukicoder.me/submissions/266299",
        }).catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toContain(
            "yukicoder rejected the submission request (403)",
        );
        expect((error as Error).message).toContain("https://yukicoder.me/submissions/266299");
    });
});

describe("fetchLatestSubmissions", () => {
    it("rejects missing, blank, and unsupported problem metadata", async () => {
        await expect(fetchLatestSubmissions({ records: [] })).rejects.toThrow(
            'No problem URL is recorded. Run "neoj download <url>" first, or "neoj download blank" to start without a problem.',
        );
        await expect(
            fetchLatestSubmissions({
                metadata: { key: { platform: "blank", slug: "default" } },
                records: [],
            }),
        ).rejects.toThrow('"blank/default" is a blank workspace with no problem URL.');
        await expect(
            fetchLatestSubmissions({
                metadata: { url: "https://codeforces.com/contest/1/problem/A" },
                records: [],
            }),
        ).rejects.toThrow("Submission results are not supported for Codeforces.");
    });

    it("lists AtCoder submissions for the current task or contest", async () => {
        await saveAuth("atcoder", { revelSession: "session" });
        const requests: string[] = [];
        setFetch(async (input) => {
            const url = String(input);
            requests.push(url);
            if (url === "https://atcoder.jp/settings") {
                return new Response("<html></html>", { status: 200 });
            }
            return new Response(atCoderListHtml, { status: 200 });
        });

        const taskUrl = "https://atcoder.jp/contests/abc001/tasks/abc001_1";
        const taskList = await fetchLatestSubmissions(
            { metadata: { url: taskUrl }, records: [] },
            { problemOnly: true },
        );
        expect(taskList.platform).toBe("atcoder");
        expect(taskList.scope).toBe("problem");
        expect(taskList.scopeLabel).toBe("abc001_1");
        expect(taskList.submissions).toHaveLength(1);
        expect(taskList.submissions[0]).toMatchObject({
            platform: "atcoder",
            submission: { id: "200", verdict: "AC" },
            pending: false,
        });

        // A problem URL alone resolves its contest, so the list is contest-wide by default.
        const derivedContest = await fetchLatestSubmissions({
            metadata: { url: taskUrl },
            records: [],
        });
        expect(derivedContest.scope).toBe("contest");
        expect(derivedContest.scopeLabel).toBe("abc001");
        expect(derivedContest.submissions[0]).toMatchObject({
            contestUrl: "https://atcoder.jp/contests/abc001",
        });

        const contestList = await fetchLatestSubmissions({
            metadata: {
                url: taskUrl,
                contestUrl: "https://atcoder.jp/contests/abc001",
            },
            records: [],
        });
        expect(contestList.scope).toBe("contest");
        expect(contestList.scopeLabel).toBe("abc001");
        expect(contestList.submissions[0]).toMatchObject({
            contestUrl: "https://atcoder.jp/contests/abc001",
        });
        expect(requests.filter((url) => url.includes("/submissions/me"))).toEqual([
            "https://atcoder.jp/contests/abc001/submissions/me?f.Task=abc001_1",
            "https://atcoder.jp/contests/abc001/submissions/me",
            "https://atcoder.jp/contests/abc001/submissions/me",
        ]);
    });

    it("lists MOFE submissions with auth and filters by task", async () => {
        await saveAuth("mofe", {
            accessToken: "tok",
            client: "client-id",
            uid: "uid",
            expiry: String(Math.floor(Date.now() / 1000) + 3600),
        });
        setFetch(async (input) => {
            const url = String(input);
            if (url.endsWith("/auth/validate_token")) {
                return new Response(null, { status: 200 });
            }
            return jsonResponse({
                data: [
                    { id: 2, status: "WJ", task: { slug: "task_b" } },
                    { id: 1, status: "AC", task: { slug: "task_a" } },
                ],
            });
        });

        const problemUrl = "https://mofecoder.com/contests/abc123/tasks/task_a";
        const contestList = await fetchLatestSubmissions({
            metadata: { url: problemUrl },
            records: [],
        });
        expect(contestList.scope).toBe("contest");
        expect(contestList.scopeLabel).toBe("abc123");
        expect(contestList.submissions).toHaveLength(2);
        expect(contestList.submissions[0]).toMatchObject({
            platform: "mofe",
            submission: { id: "2", verdict: "WJ" },
        });

        const problemList = await fetchLatestSubmissions(
            { metadata: { url: problemUrl }, records: [] },
            { problemOnly: true },
        );
        expect(problemList.scope).toBe("problem");
        expect(problemList.scopeLabel).toBe("task_a");
        expect(problemList.submissions).toHaveLength(1);
        expect(problemList.submissions[0]).toMatchObject({
            platform: "mofe",
            submission: { id: "1", verdict: "AC" },
        });
    });

    it("lists ShareOJ submissions filtered by problem and contest", async () => {
        await saveAuth("shareoj", {
            method: "password",
            accessToken: "tok",
            expiresAt: "2999-01-01T00:00:00Z",
        });
        const problemUuid = "7f4a5126-a79a-47a0-a523-4f476156ba7e";
        const otherProblemUuid = "22222222-2222-4222-8222-222222222222";
        const contestShortId = "6hxOlRWKFEHO8PdlMXxVPN";
        const recordBody = (id: string, problemId: string, contestId?: string) => ({
            id,
            problemId,
            problemTitle: "Sample Problem A",
            ...(contestId === undefined ? {} : { contestId }),
            status: "DONE",
            runtime: "cpp23-gcc",
            createdAt: "2024-01-02T03:04:05Z",
            result: { verdict: "AC", cpuTimeMs: 5, memoryBytes: 1024 },
        });
        setFetch(async (input) => {
            const url = String(input);
            if (
                url === `https://api.share-oj.net/contests/${decodeShareOjShortId(contestShortId)}`
            ) {
                return jsonResponse({
                    title: "Sample Contest",
                    problems: [{ id: problemUuid, title: "Sample Problem A" }],
                });
            }
            return jsonResponse({
                items: [
                    recordBody(
                        "02515831-bafa-45f1-8ab7-ff8ffd7b5c13",
                        problemUuid,
                        decodeShareOjShortId(contestShortId),
                    ),
                    recordBody("11111111-1111-4111-8111-111111111111", otherProblemUuid),
                ],
            });
        });

        const problemUrl = `https://www.share-oj.net/problems/${encodeShareOjShortId(problemUuid)}`;
        const byProblem = await fetchLatestSubmissions({
            metadata: { url: problemUrl },
            records: [],
        });
        expect(byProblem.scope).toBe("problem");
        expect(byProblem.scopeLabel).toBe(encodeShareOjShortId(problemUuid));
        expect(byProblem.scopeName).toBe("Sample Problem A");
        expect(byProblem.problemTitles?.[problemUrl]).toBe("Sample Problem A");
        expect(byProblem.submissions).toHaveLength(1);
        expect(byProblem.submissions[0]?.submission.id).toBe(
            "02515831-bafa-45f1-8ab7-ff8ffd7b5c13",
        );

        const byContest = await fetchLatestSubmissions({
            metadata: {
                url: problemUrl,
                contestUrl: `https://www.share-oj.net/contests/${contestShortId}`,
            },
            records: [],
        });
        expect(byContest.scope).toBe("contest");
        expect(byContest.scopeLabel).toBe(contestShortId);
        expect(byContest.scopeName).toBe("Sample Contest");
        expect(byContest.problemTitles?.[problemUrl]).toBe("A - Sample Problem A");
        expect(byContest.submissions).toHaveLength(1);
        expect(byContest.submissions[0]?.contestUrl).toBe(
            `https://www.share-oj.net/contests/${contestShortId}`,
        );

        const byContestProblemOnly = await fetchLatestSubmissions(
            {
                metadata: {
                    url: problemUrl,
                    contestUrl: `https://www.share-oj.net/contests/${contestShortId}`,
                },
                records: [],
            },
            { problemOnly: true },
        );
        expect(byContestProblemOnly.scope).toBe("problem");
        expect(byContestProblemOnly.scopeName).toBe("A - Sample Problem A");

        const byContestProblemUrl = await fetchLatestSubmissions({
            metadata: { url: `https://www.share-oj.net/contests/${contestShortId}/A` },
            records: [],
        });
        expect(byContestProblemUrl.scope).toBe("contest");
        expect(byContestProblemUrl.scopeLabel).toBe(contestShortId);
        expect(byContestProblemUrl.submissions).toHaveLength(1);
        expect(
            byContestProblemUrl.problemTitles?.[
                `https://www.share-oj.net/contests/${contestShortId}/A`
            ],
        ).toBe("A - Sample Problem A");
    });

    it("resolves ShareOJ isolate runtime names through catalog aliases", async () => {
        await saveAuth("shareoj", {
            method: "password",
            accessToken: "tok",
            expiresAt: "2999-01-01T00:00:00Z",
        });
        const problemUuid = "7f4a5126-a79a-47a0-a523-4f476156ba7e";
        const submission = (id: string, runtime: string) => ({
            id,
            problemId: problemUuid,
            problemTitle: "Sample Problem A",
            status: "DONE",
            runtime,
            createdAt: "2024-01-02T03:04:05Z",
            result: { verdict: "AC", cpuTimeMs: 5, memoryBytes: 1024 },
        });
        setFetch(async (input) => {
            const url = String(input);
            if (url === "https://api.share-oj.net/runtimes") {
                return jsonResponse({
                    items: [{ id: "cpp23-gcc", label: "C++23 (GCC)" }],
                    replacements: { cpp17: "cpp23-gcc", kizu025: "kizu035" },
                    compatibility: [{ id: "kizu025", label: "Kizu 0.25.0", language: "kizu" }],
                    maintenance: false,
                });
            }
            return jsonResponse({
                items: [
                    submission("02515831-bafa-45f1-8ab7-ff8ffd7b5c13", "cpp23-gcc-isolate"),
                    submission("11111111-1111-4111-8111-111111111111", "cpp17-isolate"),
                    submission("22222222-2222-4222-8222-222222222222", "kizu025-isolate"),
                ],
            });
        });

        const problemUrl = `https://www.share-oj.net/problems/${encodeShareOjShortId(problemUuid)}`;
        const result = await fetchLatestSubmissions({
            metadata: { url: problemUrl },
            records: [],
        });
        expect(result.submissions.map((entry) => entry.submission.language)).toEqual([
            "cpp23-gcc-isolate",
            "cpp17-isolate",
            "kizu025-isolate",
        ]);
        expect(result.languageLabels).toEqual({
            "cpp23-gcc-isolate": "C++23 (GCC)",
            "cpp17-isolate": "C++23 (GCC)",
            "kizu025-isolate": "Kizu 0.25.0",
        });
        expect(await readLanguageNames("shareoj", { cacheDirectory: cacheRoot })).toEqual({
            "cpp23-gcc": { name: "C++23 (GCC)" },
            kizu025: { name: "Kizu 0.25.0" },
            cpp17: { name: "C++23 (GCC)" },
        });

        const cached = await resolveLanguageLabels("shareoj", ["cpp23-gcc-isolate"], {
            cacheDirectory: cacheRoot,
            allowNetwork: false,
        });
        expect(cached).toEqual({ "cpp23-gcc-isolate": "C++23 (GCC)" });
    });

    it("lists recorded yukicoder submissions with and without enrichment", async () => {
        const records = [1, 2, 3, 4, 5, 6].map((index) =>
            record({
                platform: "yukicoder",
                id: String(index),
                url: `https://yukicoder.me/submissions/${index}`,
                problemUrl: "https://yukicoder.me/problems/no/480",
                contestUrl: undefined,
                language: "5001",
            }),
        );

        const withoutKey = await fetchLatestSubmissions({
            metadata: { url: "https://yukicoder.me/problems/no/480" },
            records,
        });
        expect(withoutKey.scope).toBe("problem");
        expect(withoutKey.scopeLabel).toBe("480");
        expect(withoutKey.submissions).toHaveLength(5);
        expect(withoutKey.submissions.map((entry) => entry.submission.id)).toEqual([
            "1",
            "2",
            "3",
            "4",
            "5",
        ]);
        expect(withoutKey.submissions[0]).toMatchObject({
            submission: { verdict: "-", url: "https://yukicoder.me/submissions/1" },
        });

        await saveAuth("yukicoder", { method: "api-key", apiKey: "api-key" });
        setFetch(async (input) => {
            const url = String(input);
            if (url.endsWith("/statuses")) {
                return jsonResponse([{ id: "AC", category: "success" }]);
            }
            const id = /submissions\/(\d+)$/u.exec(url)?.[1] ?? "0";
            if (id === "2") {
                return new Response("error", { status: 500 });
            }
            return jsonResponse({
                submissionId: Number(id),
                problemId: 480,
                status: "AC",
                date: "2024-01-02 03:04:05",
            });
        });
        const enriched = await fetchLatestSubmissions({
            metadata: { url: "https://yukicoder.me/problems/no/480" },
            records,
        });
        expect(enriched.submissions).toHaveLength(5);
        expect(enriched.submissions[0]?.submission.verdict).toBe("AC");
        expect(enriched.submissions[0]?.submission.language).toBe("5001");
        // A failed lookup keeps the saved record with a dash verdict.
        expect(enriched.submissions[1]).toMatchObject({
            submission: { id: "2", verdict: "-", language: "5001" },
        });

        const contestList = await fetchLatestSubmissions({
            metadata: {
                url: "https://yukicoder.me/problems/no/480",
                contestUrl: "https://yukicoder.me/contests/999",
            },
            records: [
                record({
                    platform: "yukicoder",
                    id: "7",
                    url: "https://yukicoder.me/submissions/7",
                    problemUrl: "https://yukicoder.me/problems/no/480",
                    contestUrl: "https://yukicoder.me/contests/999",
                }),
            ],
        });
        expect(contestList.scope).toBe("contest");
        expect(contestList.scopeLabel).toBe("999");
        expect(contestList.submissions.map((entry) => entry.submission.id)).toEqual(["7"]);

        const problemOnly = await fetchLatestSubmissions(
            {
                metadata: {
                    url: "https://yukicoder.me/problems/no/480",
                    contestUrl: "https://yukicoder.me/contests/999",
                },
                records: [
                    record({
                        platform: "yukicoder",
                        id: "7",
                        url: "https://yukicoder.me/submissions/7",
                        problemUrl: "https://yukicoder.me/problems/no/480",
                        contestUrl: "https://yukicoder.me/contests/999",
                    }),
                ],
            },
            { problemOnly: true },
        );
        expect(problemOnly.scope).toBe("problem");
        expect(problemOnly.scopeLabel).toBe("480");
    });

    it("uses contest names and problem titles for AtCoder lists", async () => {
        await saveAuth("atcoder", { revelSession: "session" });
        const contestPage = `<html><head>
            <title>Tasks - AtCoder Beginner Contest 001 - AtCoder</title>
        </head><body><table>
            <tr>
                <td><a href="/contests/abc001/tasks/abc001_1">A</a></td>
                <td><a href="/contests/abc001/tasks/abc001_1">Sample Problem</a></td>
            </tr>
        </table></body></html>`;
        setFetch(async (input) => {
            const url = String(input);
            if (url === "https://atcoder.jp/settings") {
                return new Response("<html></html>", { status: 200 });
            }
            if (url.endsWith("/contests/abc001/tasks")) {
                return new Response(contestPage, { status: 200 });
            }
            return new Response(atCoderListHtml, { status: 200 });
        });

        const result = await fetchLatestSubmissions({
            metadata: { url: "https://atcoder.jp/contests/abc001/tasks/abc001_1" },
            records: [],
        });
        expect(result.scopeName).toBe("AtCoder Beginner Contest 001");
        expect(result.problemTitles?.["https://atcoder.jp/contests/abc001/tasks/abc001_1"]).toBe(
            "A - Sample Problem",
        );
        expect(await readProblemTitles("atcoder", { cacheDirectory: cacheRoot })).toEqual({
            "https://atcoder.jp/contests/abc001/tasks/abc001_1": "A - Sample Problem",
        });

        const problemOnly = await fetchLatestSubmissions(
            {
                metadata: { url: "https://atcoder.jp/contests/abc001/tasks/abc001_1" },
                records: [],
            },
            { problemOnly: true },
        );
        expect(problemOnly.scopeName).toBe("A - Sample Problem");
    });

    it("uses contest names, problem titles, and language labels for MOFE lists", async () => {
        await saveAuth("mofe", {
            accessToken: "tok",
            client: "client-id",
            uid: "uid",
            expiry: String(Math.floor(Date.now() / 1000) + 3600),
        });
        setFetch(async (input) => {
            const url = String(input);
            if (url === "https://api.mofecoder.com/api/auth/validate_token") {
                return new Response(null, { status: 200 });
            }
            if (url === "https://api.mofecoder.com/api/languages") {
                return jsonResponse([{ key: "cpp23", name: "C++23", active: true, legacy: false }]);
            }
            if (url === "https://api.mofecoder.com/api/contests/abc123") {
                return jsonResponse({
                    name: "MOFE Sample Contest",
                    tasks: [{ slug: "task_a", position: "A", name: "Task A Title" }],
                });
            }
            return jsonResponse({
                data: [{ id: 1, status: "AC", lang: "cpp23", task: { slug: "task_a" } }],
            });
        });

        const result = await fetchLatestSubmissions({
            metadata: { url: "https://mofecoder.com/contests/abc123/tasks/task_a" },
            records: [],
        });
        expect(result.scopeName).toBe("MOFE Sample Contest");
        expect(result.problemTitles?.["https://mofecoder.com/contests/abc123/tasks/task_a"]).toBe(
            "A - Task A Title",
        );
        expect(result.languageLabels?.["cpp23"]).toBe("C++23");
        expect(await readLanguageNames("mofe", { cacheDirectory: cacheRoot })).toEqual({
            cpp23: { name: "C++23" },
        });
    });

    it("enriches yukicoder problem names and languages through the official API only", async () => {
        await saveAuth("yukicoder", { method: "api-key", apiKey: "api-key" });
        const requests: Array<{ url: string; authorization: string | null }> = [];
        setFetch(async (input, init) => {
            const url = String(input);
            requests.push({ url, authorization: new Headers(init?.headers).get("Authorization") });
            if (url === "https://yukicoder.me/api/v1/statuses") {
                return jsonResponse([{ id: "AC", category: "success" }]);
            }
            if (url === "https://yukicoder.me/api/v1/languages") {
                return jsonResponse([{ Id: 5001, Name: "C++", Ver: "17" }]);
            }
            if (url.startsWith("https://yukicoder.me/api/v1/problems/")) {
                return jsonResponse({ No: 480, Title: "No.480 合計" });
            }
            if (url === "https://yukicoder.me/api/v1/submissions/1") {
                return jsonResponse({
                    submissionId: 1,
                    problemId: 480,
                    langId: 5001,
                    status: "AC",
                    date: "2024-01-02 03:04:05",
                });
            }
            return new Response("not found", { status: 404 });
        });

        const metadata = { url: "https://yukicoder.me/problems/no/480" };
        const result = await fetchLatestSubmissions({
            metadata,
            records: [
                record({
                    platform: "yukicoder",
                    id: "1",
                    url: "https://yukicoder.me/submissions/1",
                    problemUrl: metadata.url,
                    contestUrl: undefined,
                    language: "5001",
                }),
            ],
        });
        expect(result.scope).toBe("problem");
        expect(result.scopeName).toBe("No.480 合計");
        expect(result.problemTitles?.[metadata.url]).toBe("No.480 合計");
        expect(result.languageLabels?.["5001"]).toBe("C++ (17)");
        expect(await readProblemTitles("yukicoder", { cacheDirectory: cacheRoot })).toEqual({
            "https://yukicoder.me/problems/no/480": "No.480 合計",
        });
        expect(await readLanguageNames("yukicoder", { cacheDirectory: cacheRoot })).toEqual({
            "5001": { name: "C++", detail: "17" },
        });
        expect(requests.every(({ url }) => url.startsWith("https://yukicoder.me/api/v1/"))).toBe(
            true,
        );
        expect(
            requests.find(({ url }) => url === "https://yukicoder.me/api/v1/problems/no/480")
                ?.authorization,
        ).toBe("Bearer api-key");
    });
});
