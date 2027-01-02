import { afterEach, describe, expect, it } from "bun:test";

import { parseContestUrl } from "@neoj/api/contest";
import {
    buildMofeContestUrl,
    buildMofeProblemUrl,
    buildMofeSubmissionUrl,
    buildMofeSubmissionsUrl,
    deriveMofeProblemSlug,
    isMofePendingStatus,
    MofeApiError,
    MofeClient,
    parseMofeContestUrl,
    parseMofeProblemRoute,
    parseMofeProblemUrl,
    parseMofeRetryAfterSeconds,
    parseMofeSubmissionUrl,
} from "@neoj/api/mofe";
import { deriveProblemKey } from "@neoj/api/problem-key";

const originalFetch = globalThis.fetch;
type FetchHandler = (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch>;

function setFetch(handler: FetchHandler): void {
    globalThis.fetch = Object.assign(handler, { preconnect: originalFetch.preconnect });
}

function jsonResponse(
    body: unknown,
    options: { status?: number; headers?: Record<string, string> } = {},
): Response {
    return new Response(JSON.stringify(body), {
        status: options.status ?? 200,
        headers: { "Content-Type": "application/json", ...options.headers },
    });
}

afterEach(() => {
    globalThis.fetch = originalFetch;
});

describe("MOFE URL parsing", () => {
    it("parses and canonicalizes problem URLs", () => {
        expect(
            parseMofeProblemRoute("https://www.mofecoder.com/contests/abc123/tasks/task_a/"),
        ).toEqual({ contestSlug: "abc123", taskSlug: "task_a" });
        expect(
            parseMofeProblemUrl("https://www.mofecoder.com/contests/abc123/tasks/task_a").href,
        ).toBe("https://mofecoder.com/contests/abc123/tasks/task_a");
        expect(buildMofeProblemUrl("abc123", "task_a").href).toBe(
            "https://mofecoder.com/contests/abc123/tasks/task_a",
        );
        expect(deriveProblemKey("https://www.mofecoder.com/contests/abc123/tasks/task_a")).toEqual({
            platform: "mofe",
            slug: "abc123_task_a",
        });
        expect(deriveMofeProblemSlug("abc123", "task_a")).toBe("abc123_task_a");
    });

    it("rejects non-MOFE, insecure, and malformed problem URLs", () => {
        for (const url of [
            "http://mofecoder.com/contests/abc123/tasks/task_a",
            "https://example.com/contests/abc123/tasks/task_a",
            "https://mofecoder.com/contests/abc123",
            "https://mofecoder.com/contests/abc123/tasks/",
            "https://mofecoder.com/contests/abc123/tasks/task_a/extra",
            "https://mofecoder.com/problems/abc123",
            "https://user:pass@mofecoder.com/contests/abc123/tasks/task_a",
            "https://mofecoder.com/contests/-bad/tasks/task_a",
        ]) {
            expect(() => parseMofeProblemRoute(url)).toThrow(TypeError);
        }
    });

    it("parses contest URLs with or without /tasks and canonicalizes www", () => {
        expect(parseMofeContestUrl("https://mofecoder.com/contests/abc123")).toEqual({
            id: "abc123",
            url: "https://mofecoder.com/contests/abc123",
        });
        expect(parseContestUrl("https://www.mofecoder.com/contests/abc123/tasks")).toEqual({
            platform: "mofe",
            id: "abc123",
            url: "https://mofecoder.com/contests/abc123",
        });
        expect(buildMofeContestUrl("abc123").href).toBe("https://mofecoder.com/contests/abc123");
        expect(buildMofeSubmissionsUrl("abc123").href).toBe(
            "https://mofecoder.com/contests/abc123/submissions/me",
        );
        expect(buildMofeSubmissionUrl("abc123", "42").href).toBe(
            "https://mofecoder.com/contests/abc123/submissions/42",
        );
    });

    it("rejects problem URLs and malformed segments as contests", () => {
        for (const url of [
            "https://mofecoder.com/contests/abc123/tasks/task_a",
            "https://mofecoder.com/contests/abc123/tasks/task_a/submissions",
            "https://mofecoder.com/contests",
            "https://mofecoder.com/contests/abc123/standings",
            "http://mofecoder.com/contests/abc123",
            "https://example.com/contests/abc123",
        ]) {
            expect(() => parseMofeContestUrl(url)).toThrow(TypeError);
        }
    });

    it("parses Retry-After as whole seconds", () => {
        expect(
            parseMofeRetryAfterSeconds(new Response(null, { headers: { "Retry-After": "17" } })),
        ).toBe(17);
        expect(
            parseMofeRetryAfterSeconds(
                new Response(null, { headers: { "Retry-After": "Wed, 21 Oct 2015 07:28:00 GMT" } }),
            ),
        ).toBeUndefined();
        expect(parseMofeRetryAfterSeconds(new Response(null))).toBeUndefined();
    });
});

describe("MofeClient", () => {
    const problemUrl = "https://www.mofecoder.com/contests/abc123/tasks/task_a";
    const apiBase = "https://api.mofecoder.com/api";

    it("fetches a task through the /api path and parses its samples", async () => {
        const requests: Array<{ url: string; headers: Headers }> = [];
        setFetch(async (input, init) => {
            requests.push({ url: String(input), headers: new Headers(init?.headers) });
            return jsonResponse({
                slug: "abc123_a",
                position: "A",
                name: "A + B",
                samples: [
                    { input: "1 2\r\n", output: "3\r\n", explanation: "sum" },
                    { input: "4\n5\n", output: "9" },
                ],
                execution_time_limit: 2000,
                execution_memory_limit: 1536,
                tle_knockout: true,
            });
        });

        const problem = await new MofeClient().getProblem(problemUrl, {
            accessToken: "tok",
            client: "client-id",
            uid: "user@example.com",
        });

        expect(requests).toHaveLength(1);
        expect(requests[0]?.url).toBe(`${apiBase}/contests/abc123/tasks/task_a`);
        expect(requests[0]?.headers.get("Accept")).toBe("application/json");
        expect(requests[0]?.headers.get("access-token")).toBe("tok");
        expect(requests[0]?.headers.get("client")).toBe("client-id");
        expect(requests[0]?.headers.get("uid")).toBe("user@example.com");
        expect(problem).toEqual({
            url: "https://mofecoder.com/contests/abc123/tasks/task_a",
            title: "A + B",
            samples: [
                { input: "1 2", output: "3" },
                { input: "4\n5", output: "9" },
            ],
            timeLimitSeconds: 2,
            memoryLimitMiB: 1536,
            key: { platform: "mofe", slug: "abc123_task_a" },
        });
    });

    it("accepts numeric-string limits and ignores invalid limits", async () => {
        setFetch(async () =>
            jsonResponse({
                name: "A + B",
                samples: [],
                execution_time_limit: "2500",
                execution_memory_limit: "512",
            }),
        );
        const problem = await new MofeClient().getProblem(problemUrl);
        expect(problem.timeLimitSeconds).toBe(2.5);
        expect(problem.memoryLimitMiB).toBe(512);

        setFetch(async () =>
            jsonResponse({
                name: "A + B",
                samples: [],
                execution_time_limit: "0",
                execution_memory_limit: "invalid",
            }),
        );
        const withoutLimits = await new MofeClient().getProblem(problemUrl);
        expect(withoutLimits.timeLimitSeconds).toBeUndefined();
        expect(withoutLimits.memoryLimitMiB).toBeUndefined();
    });

    it("rejects a malformed task response", async () => {
        setFetch(async () => jsonResponse({ name: "Title", samples: [{ input: 1, output: "2" }] }));
        await expect(new MofeClient().getProblem(problemUrl)).rejects.toThrow(
            "MOFE problem response was malformed.",
        );
        setFetch(async () => new Response("not json", { status: 200 }));
        await expect(new MofeClient().getProblem(problemUrl)).rejects.toThrow(
            "MOFE problem response was not valid JSON.",
        );
    });

    it("maps non-2xx problem responses to MofeApiError", async () => {
        setFetch(async () => jsonResponse({ error: "Problem not found" }, { status: 404 }));
        await expect(new MofeClient().getProblem(problemUrl)).rejects.toMatchObject({
            name: "MofeApiError",
            status: 404,
            detail: "Problem not found",
        });
    });

    it("fetches a contest with its tasks and label ordering", async () => {
        let requestedUrl: string | undefined;
        setFetch(async (input) => {
            requestedUrl = String(input);
            return jsonResponse({
                slug: "abc123",
                name: "Test Contest",
                tasks: [
                    { slug: "abc123_a", name: "A + B", position: "A" },
                    { slug: "abc123_b", name: "C * D", position: "B" },
                ],
            });
        });

        const contest = await new MofeClient().getContest("abc123", {
            accessToken: "tok",
            client: "client-id",
            uid: "uid",
        });

        expect(requestedUrl).toBe(`${apiBase}/contests/abc123`);
        expect(contest).toEqual({
            url: "https://mofecoder.com/contests/abc123",
            name: "Test Contest",
            problems: [
                {
                    label: "A",
                    title: "A + B",
                    url: "https://mofecoder.com/contests/abc123/tasks/abc123_a",
                },
                {
                    label: "B",
                    title: "C * D",
                    url: "https://mofecoder.com/contests/abc123/tasks/abc123_b",
                },
            ],
        });
    });

    it("rejects malformed contest responses and invalid contest slugs before fetching", async () => {
        let fetched = false;
        setFetch(async () => {
            fetched = true;
            return jsonResponse({ tasks: [] });
        });
        await expect(new MofeClient().getContest("-bad")).rejects.toThrow(TypeError);
        expect(fetched).toBe(false);

        setFetch(async () =>
            jsonResponse({ tasks: [{ slug: "abc123_a", name: "No position", position: "" }] }),
        );
        await expect(new MofeClient().getContest("abc123")).rejects.toThrow(
            "MOFE contest response was malformed.",
        );
    });

    it("logs in with JSON credentials and returns the header tokens", async () => {
        let requestedUrl: string | undefined;
        let body: unknown;
        setFetch(async (input, init) => {
            requestedUrl = String(input);
            body = JSON.parse(String(init?.body));
            return jsonResponse(
                { data: { id: 1 } },
                {
                    headers: {
                        "access-token": "tok",
                        client: "client-id",
                        uid: "alice",
                        expiry: "4102444800",
                    },
                },
            );
        });

        await expect(new MofeClient().login("alice", "s3cret")).resolves.toEqual({
            accessToken: "tok",
            client: "client-id",
            uid: "alice",
            expiry: 4102444800,
        });
        expect(requestedUrl).toBe(`${apiBase}/auth/sign_in`);
        expect(body).toEqual({ name: "alice", password: "s3cret" });
    });

    it("reports invalid credentials and missing session headers on login", async () => {
        setFetch(async () =>
            jsonResponse(
                { success: false, errors: ["Invalid login credentials"] },
                { status: 401 },
            ),
        );
        await expect(new MofeClient().login("alice", "wrong")).rejects.toMatchObject({
            name: "MofeApiError",
            status: 401,
            detail: "Invalid login credentials",
        });

        setFetch(async () => jsonResponse({ data: {} }));
        await expect(new MofeClient().login("alice", "secret")).rejects.toThrow(
            "MOFE login response did not include session tokens.",
        );
    });

    it("validates tokens, returning false only for a 401", async () => {
        const seen: Array<{ url: string; headers: Headers }> = [];
        setFetch(async (input, init) => {
            seen.push({ url: String(input), headers: new Headers(init?.headers) });
            return jsonResponse({ data: { id: 1 } });
        });
        await expect(
            new MofeClient().validateToken({
                accessToken: "tok",
                client: "client-id",
                uid: "uid",
            }),
        ).resolves.toBe(true);
        expect(seen[0]?.url).toBe(`${apiBase}/auth/validate_token`);
        expect(seen[0]?.headers.get("access-token")).toBe("tok");
        expect(seen[0]?.headers.get("client")).toBe("client-id");
        expect(seen[0]?.headers.get("uid")).toBe("uid");

        setFetch(async () => jsonResponse({ error: "invalid" }, { status: 401 }));
        await expect(
            new MofeClient().validateToken({
                accessToken: "tok",
                client: "client-id",
                uid: "uid",
            }),
        ).resolves.toBe(false);

        setFetch(async () => jsonResponse({ error: "server error" }, { status: 500 }));
        await expect(
            new MofeClient().validateToken({
                accessToken: "tok",
                client: "client-id",
                uid: "uid",
            }),
        ).rejects.toBeInstanceOf(MofeApiError);
    });

    it("rejects auth header values containing control characters", async () => {
        let fetched = false;
        setFetch(async () => {
            fetched = true;
            return jsonResponse({});
        });
        await expect(
            new MofeClient().validateToken({
                accessToken: "tok\r\nX-Injected: 1",
                client: "client-id",
                uid: "uid",
            }),
        ).rejects.toThrow("MOFE access token contains characters that cannot be sent in a header.");
        expect(fetched).toBe(false);
    });

    it("lists languages with active, legacy, and grouping metadata", async () => {
        let requestedUrl: string | undefined;
        setFetch(async (input) => {
            requestedUrl = String(input);
            return jsonResponse([
                {
                    key: "cpp23",
                    name: "C++23",
                    mime: "text/x-c++src",
                    active: true,
                    legacy: false,
                    aliases: ["cpp"],
                    group: "cpp",
                    group_name: "C++",
                },
                {
                    key: "old_cpp",
                    name: "C++14",
                    active: true,
                    legacy: true,
                    group: "cpp",
                    group_name: "C++",
                },
                {
                    key: "retired",
                    name: "Retired",
                    active: false,
                    legacy: false,
                },
            ]);
        });

        const languages = await new MofeClient().getLanguages();
        expect(requestedUrl).toBe(`${apiBase}/languages`);
        expect(languages).toEqual([
            {
                key: "cpp23",
                name: "C++23",
                active: true,
                legacy: false,
                group: "cpp",
                groupName: "C++",
            },
            {
                key: "old_cpp",
                name: "C++14",
                active: true,
                legacy: true,
                group: "cpp",
                groupName: "C++",
            },
            { key: "retired", name: "Retired", active: false, legacy: false },
        ]);

        setFetch(async () => jsonResponse({ languages: [] }));
        await expect(new MofeClient().getLanguages()).rejects.toThrow(
            "MOFE languages response was malformed.",
        );
    });

    it("submits plain text with the lang query and auth headers, falling back without an ID", async () => {
        const requests: Array<{
            url: string;
            method: string | undefined;
            headers: Headers;
            body: unknown;
        }> = [];
        setFetch(async (input, init) => {
            requests.push({
                url: String(input),
                method: init?.method,
                headers: new Headers(init?.headers),
                body: init?.body,
            });
            return new Response(null, { status: 200 });
        });

        const result = await new MofeClient().submit(
            problemUrl,
            { accessToken: "tok", client: "client-id", uid: "uid" },
            "cpp23",
            "int main() {}",
        );

        expect(result).toEqual({
            submissionUrl: "https://mofecoder.com/contests/abc123/submissions/me",
        });
        expect(requests).toHaveLength(1);
        expect(requests[0]?.url).toBe(`${apiBase}/contests/abc123/tasks/task_a/submit?lang=cpp23`);
        expect(requests[0]?.method).toBe("POST");
        expect(requests[0]?.headers.get("Content-Type")).toBe("text/plain");
        expect(requests[0]?.headers.get("access-token")).toBe("tok");
        expect(requests[0]?.headers.get("client")).toBe("client-id");
        expect(requests[0]?.headers.get("uid")).toBe("uid");
        expect(requests[0]?.body).toBe("int main() {}");
    });

    it("returns the specific submission URL when the response reports an ID", async () => {
        setFetch(async () => jsonResponse({ submission_id: 987 }));
        await expect(
            new MofeClient().submit(
                problemUrl,
                { accessToken: "tok", client: "client-id", uid: "uid" },
                "cpp23",
                "source",
            ),
        ).resolves.toEqual({
            submissionId: "987",
            submissionUrl: "https://mofecoder.com/contests/abc123/submissions/987",
        });

        setFetch(async () => jsonResponse({ submission: { id: 321 } }));
        await expect(
            new MofeClient().submit(
                problemUrl,
                { accessToken: "tok", client: "client-id", uid: "uid" },
                "cpp23",
                "source",
            ),
        ).resolves.toEqual({
            submissionId: "321",
            submissionUrl: "https://mofecoder.com/contests/abc123/submissions/321",
        });

        setFetch(async () => new Response("not json", { status: 200 }));
        await expect(
            new MofeClient().submit(
                problemUrl,
                { accessToken: "tok", client: "client-id", uid: "uid" },
                "cpp23",
                "source",
            ),
        ).resolves.toEqual({
            submissionUrl: "https://mofecoder.com/contests/abc123/submissions/me",
        });
    });

    it("reports rate limits with Retry-After and other submit errors as MofeApiError", async () => {
        setFetch(async () =>
            jsonResponse(
                { error: "Submission is too early" },
                { status: 425, headers: { "Retry-After": "12" } },
            ),
        );
        await expect(
            new MofeClient().submit(
                problemUrl,
                { accessToken: "tok", client: "client-id", uid: "uid" },
                "cpp23",
                "source",
            ),
        ).rejects.toMatchObject({
            name: "MofeApiError",
            status: 425,
            detail: "Submission is too early",
            retryAfterSeconds: 12,
        });

        setFetch(async () => jsonResponse({ error: "Forbidden" }, { status: 403 }));
        const error = await new MofeClient()
            .submit(
                problemUrl,
                { accessToken: "tok", client: "client-id", uid: "uid" },
                "cpp23",
                "source",
            )
            .catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(MofeApiError);
        expect((error as MofeApiError).status).toBe(403);
    });

    it("does not follow redirects on authenticated or submitting requests", async () => {
        const auth = { accessToken: "tok", client: "client-id", uid: "uid" };
        const requests: Array<{ url: string; redirect: string | undefined }> = [];
        setFetch(async (input, init) => {
            requests.push({ url: String(input), redirect: init?.redirect });
            return new Response(null, {
                status: 307,
                headers: { Location: "https://example.com/redirected" },
            });
        });
        const client = new MofeClient();

        for (const call of [
            () => client.getProblem(problemUrl, auth),
            () => client.getContest("abc123", auth),
            () => client.login("user", "password"),
            () => client.validateToken(auth),
            () => client.getLanguages(),
            () => client.submit(problemUrl, auth, "cpp23", "source"),
        ]) {
            await expect(call()).rejects.toMatchObject({ name: "MofeApiError", status: 307 });
        }

        expect(requests).toHaveLength(6);
        expect(requests.map((request) => request.redirect)).toEqual([
            "manual",
            "manual",
            "manual",
            "manual",
            "manual",
            "manual",
        ]);
    });

    it("reports a network failure as a connection error", async () => {
        setFetch(async () => {
            throw new TypeError("fetch failed");
        });
        await expect(new MofeClient().getProblem(problemUrl)).rejects.toThrow(
            "Failed to connect to MOFE.",
        );
    });
});

describe("MOFE submission results", () => {
    const contestSlug = "abc123";
    const submissionUrl = "https://www.mofecoder.com/contests/abc123/submissions/987";

    it("parses submission URLs and rejects list pages", () => {
        expect(parseMofeSubmissionUrl(submissionUrl)).toEqual({
            contestSlug,
            submissionId: "987",
            url: "https://mofecoder.com/contests/abc123/submissions/987",
        });
        for (const url of [
            "https://mofecoder.com/contests/abc123/submissions/me",
            "https://mofecoder.com/contests/abc123/submissions",
            "https://mofecoder.com/contests/abc123/tasks/task_a",
            "http://mofecoder.com/contests/abc123/submissions/987",
            "https://example.com/contests/abc123/submissions/987",
        ]) {
            expect(() => parseMofeSubmissionUrl(url)).toThrow(TypeError);
        }
        expect(isMofePendingStatus("WJ")).toBe(true);
        expect(isMofePendingStatus("queued")).toBe(true);
        expect(isMofePendingStatus("AC")).toBe(false);
        expect(isMofePendingStatus(undefined)).toBe(false);
    });

    it("fetches a submission and parses its status", async () => {
        const requests: Array<{
            url: string;
            headers: Headers;
            redirect: string | undefined;
        }> = [];
        setFetch(async (input, init) => {
            requests.push({
                url: String(input),
                headers: new Headers(init?.headers),
                redirect: init?.redirect,
            });
            return jsonResponse({
                id: 987,
                status: "AC",
                lang: "cpp23",
                timestamp: "2024-01-02T03:04:05Z",
                execution_time: 12.4,
                execution_memory: 2048,
                task: { slug: "task_a" },
            });
        });

        await expect(new MofeClient().getSubmission(submissionUrl)).resolves.toEqual({
            id: "987",
            contestSlug,
            url: "https://mofecoder.com/contests/abc123/submissions/987",
            problemUrl: "https://mofecoder.com/contests/abc123/tasks/task_a",
            verdict: "AC",
            language: "cpp23",
            submittedAt: "2024-01-02T03:04:05Z",
            timeMs: 12,
            memoryKb: 2048,
            pending: false,
        });
        expect(requests).toEqual([
            {
                url: "https://api.mofecoder.com/api/contests/abc123/submissions/987",
                headers: expect.anything(),
                redirect: "manual",
            },
        ]);
        expect(requests[0]?.headers.get("Accept")).toBe("application/json");

        setFetch(async () => jsonResponse({ id: 987, status: "judging" }));
        const pending = await new MofeClient().getSubmission(submissionUrl, {
            accessToken: "tok",
            client: "client-id",
            uid: "uid",
        });
        expect(pending.pending).toBe(true);

        setFetch(async () => jsonResponse({ error: "Unauthorized" }, { status: 401 }));
        await expect(new MofeClient().getSubmission(submissionUrl)).rejects.toMatchObject({
            name: "MofeApiError",
            status: 401,
        });

        setFetch(async () => jsonResponse({ id: 987 }));
        await expect(new MofeClient().getSubmission(submissionUrl)).rejects.toThrow(
            "MOFE submission response was malformed.",
        );
    });

    it("lists the account submissions with auth, task filter, and limit", async () => {
        const auth = { accessToken: "tok", client: "client-id", uid: "uid" };
        const requests: Array<{ url: string; headers: Headers }> = [];
        setFetch(async (input, init) => {
            requests.push({ url: String(input), headers: new Headers(init?.headers) });
            return jsonResponse({
                data: [
                    {
                        id: 2,
                        status: "WJ",
                        task: { slug: "task_b" },
                    },
                    {
                        id: 1,
                        status: "AC",
                        task: { slug: "task_a" },
                    },
                ],
            });
        });

        const all = await new MofeClient().getMySubmissions(contestSlug, auth);
        expect(all).toHaveLength(2);
        expect(all[0]).toMatchObject({ id: "2", verdict: "WJ", pending: true });
        expect(all[1]).toMatchObject({ id: "1", verdict: "AC", pending: false });
        expect(requests[0]?.url).toBe("https://api.mofecoder.com/api/contests/abc123/submissions");
        expect(requests[0]?.headers.get("access-token")).toBe("tok");
        expect(requests[0]?.headers.get("client")).toBe("client-id");
        expect(requests[0]?.headers.get("uid")).toBe("uid");

        const filtered = await new MofeClient().getMySubmissions(contestSlug, auth, {
            taskSlug: "task_a",
            limit: 1,
        });
        expect(filtered.map((submission) => submission.id)).toEqual(["1"]);

        setFetch(async () => jsonResponse([]));
        await expect(new MofeClient().getMySubmissions(contestSlug, auth)).resolves.toEqual([]);

        setFetch(async () => jsonResponse({ error: "Unauthorized" }, { status: 401 }));
        await expect(new MofeClient().getMySubmissions(contestSlug, auth)).rejects.toMatchObject({
            name: "MofeApiError",
            status: 401,
        });

        setFetch(async () => jsonResponse({ data: "bad" }));
        await expect(new MofeClient().getMySubmissions(contestSlug, auth)).rejects.toThrow(
            "MOFE submissions response was malformed.",
        );
    });
});
