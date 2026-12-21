import { afterEach, describe, expect, it } from "bun:test";

import { USER_AGENT } from "@neoj/api";
import { AtCoderClient, parseAtCoderContestPage, parseAtCoderContestUrl } from "@neoj/api/atcoder";
import {
    CodeforcesBlockedError,
    CodeforcesClient,
    parseCodeforcesContestPage,
    parseCodeforcesContestUrl,
} from "@neoj/api/codeforces";
import { parseContestUrl } from "@neoj/api/contest";
import {
    decodeShareOjShortId,
    parseShareOjContestDetail,
    parseShareOjContestUrl,
    ShareOjClient,
} from "@neoj/api/shareoj";
import {
    parseYukicoderContestPage,
    parseYukicoderContestUrl,
    YukicoderClient,
} from "@neoj/api/yukicoder";

const atCoderContestUrl = "https://atcoder.jp/contests/abc300";
const atCoderProblemUrl = "https://atcoder.jp/contests/abc300/tasks/abc300_a";
const atCoderProblemUrlB = "https://atcoder.jp/contests/abc300/tasks/abc300_b";
const shareOjContestShortId = "6hxOlRWKFEHO8PdlMXxVPN";
const shareOjContestUrl = `https://www.share-oj.net/contests/${shareOjContestShortId}`;
const atCoderProblemsContestId = "d3b87410-248e-417a-83f8-788a45609b6e";
const atCoderProblemsContestUrl = `https://kenkoooo.com/atcoder/#/contest/show/${atCoderProblemsContestId}`;

const atCoderContestHtml = [
    "<!DOCTYPE html><html><head>",
    "<title>Tasks - UNIQUE VISION Programming Contest 2023 Spring(AtCoder Beginner Contest 300)</title>",
    "</head><body><table><tbody>",
    '<tr><td class="text-center no-break"><a href="/contests/abc300/tasks/abc300_a">A</a></td><td><a href="/contests/abc300/tasks/abc300_a">N-choice question</a></td></tr>',
    '<tr><td class="text-center no-break"><a href="/contests/abc300/tasks/abc300_a">A</a></td><td><a href="/contests/abc300/tasks/abc300_a">N-choice question</a></td></tr>',
    '<tr><td class="text-center no-break"><a href="/contests/abc300/tasks/abc300_b">B</a></td><td><a href="/contests/abc300/tasks/abc300_b">Same Map in the RPG World</a></td></tr>',
    "</tbody></table></body></html>",
].join("\n");

const codeforcesContestHtml = [
    "<!DOCTYPE html><html><head>",
    "<title>Dashboard - Codeforces Round 886 (Div. 4) - Codeforces</title>",
    '</head><body><table class="problems"><tbody>',
    "<tr><th>#</th><th>Name</th></tr>",
    '<tr><td class="id"><a href="/contest/1850/problem/A">A</a></td><td><a href="/contest/1850/problem/A">To My Critics</a></td></tr>',
    '<tr><td class="id"><a href="https://codeforces.com/contest/1850/problem/B?locale=en">B</a></td><td><a href="https://codeforces.com/contest/1850/problem/B?locale=en">Ten Words of Wisdom</a></td></tr>',
    "</tbody></table></body></html>",
].join("\n");

const yukicoderContestHtml = [
    "<!DOCTYPE html><html><head>",
    "<title>yukicoder contest 364 (Do you know Cherry Contest?) - yukicoder</title>",
    '</head><body><table class="contest-problems-table"><tbody>',
    '<tr><td class="col-index">A</td><td class="col-no">5008</td><td class="col-title"><a href="/problems/no/5008"><span class="problem-title" data-original-title="Cherry Alpha">Cherry Alpha</span></a></td></tr>',
    '<tr><td class="col-index">B</td><td class="col-no">No.5009</td><td class="col-title"><a href="/problems/no/5009"><span class="problem-title" data-original-title="Cherry Beta">Cherry Beta</span></a></td></tr>',
    '<tr><td class="col-index">C</td><td class="col-no">No.5010</td><td class="col-title"><span class="problem-title" data-original-title="Cherry Gamma">Cherry Gamma</span></td></tr>',
    "</tbody></table></body></html>",
].join("\n");

const originalFetch = globalThis.fetch;
type FetchHandler = (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch>;

function setFetch(handler: FetchHandler): void {
    globalThis.fetch = Object.assign(handler, { preconnect: originalFetch.preconnect });
}

function htmlResponse(html: string, status = 200): Response {
    return new Response(html, {
        status,
        headers: { "Content-Type": "text/html" },
    });
}

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
    });
}

afterEach(() => {
    globalThis.fetch = originalFetch;
});

describe("contest URL parsers", () => {
    it("canonicalizes AtCoder contest and tasks URLs", () => {
        expect(parseAtCoderContestUrl(atCoderContestUrl)).toEqual({
            id: "abc300",
            url: atCoderContestUrl,
        });
        expect(parseAtCoderContestUrl(`${atCoderContestUrl}/tasks`)).toEqual({
            id: "abc300",
            url: atCoderContestUrl,
        });
        expect(parseAtCoderContestUrl(`${atCoderContestUrl}/`)).toEqual({
            id: "abc300",
            url: atCoderContestUrl,
        });
    });

    it("rejects an AtCoder task URL", () => {
        expect(() => parseAtCoderContestUrl(atCoderProblemUrl)).toThrow(
            'Expected an AtCoder contest URL: "https://atcoder.jp/contests/abc300/tasks/abc300_a".',
        );
    });

    it("canonicalizes Codeforces contest, problem, and problemset URLs", () => {
        expect(parseCodeforcesContestUrl("https://codeforces.com/contest/1850/problem/A")).toEqual({
            id: "1850",
            url: "https://codeforces.com/contest/1850",
        });
        expect(
            parseCodeforcesContestUrl("https://codeforces.com/problemset/problem/1900/B"),
        ).toEqual({
            id: "1900",
            url: "https://codeforces.com/contest/1900",
        });
    });

    it("rejects Codeforces gym and group URLs", () => {
        expect(() => parseCodeforcesContestUrl("https://codeforces.com/gym/104000")).toThrow();
        expect(() =>
            parseCodeforcesContestUrl("https://codeforces.com/group/abc123/contest/456"),
        ).toThrow();
    });

    it("canonicalizes yukicoder contest subpages", () => {
        expect(parseYukicoderContestUrl("https://yukicoder.me/contests/364/standings")).toEqual({
            id: "364",
            url: "https://yukicoder.me/contests/364",
        });
        expect(() => parseYukicoderContestUrl("https://yukicoder.me/contests/abc")).toThrow();
    });

    it("canonicalizes a ShareOJ contest URL", () => {
        expect(parseShareOjContestUrl(`${shareOjContestUrl}/`)).toEqual({
            id: shareOjContestShortId,
            url: shareOjContestUrl,
        });
        expect(() =>
            parseShareOjContestUrl("https://www.share-oj.net/problems/04N9rxR9eGNCjAvBNfjU8Z"),
        ).toThrow();
    });

    it("dispatches every supported contest URL", () => {
        expect(parseContestUrl(atCoderContestUrl)).toEqual({
            platform: "atcoder",
            id: "abc300",
            url: atCoderContestUrl,
        });
        expect(parseContestUrl("https://codeforces.com/contest/1850")).toEqual({
            platform: "codeforces",
            id: "1850",
            url: "https://codeforces.com/contest/1850",
        });
        expect(parseContestUrl("https://yukicoder.me/contests/364")).toEqual({
            platform: "yukicoder",
            id: "364",
            url: "https://yukicoder.me/contests/364",
        });
        expect(parseContestUrl(shareOjContestUrl)).toEqual({
            platform: "shareoj",
            id: shareOjContestShortId,
            url: shareOjContestUrl,
        });
        expect(parseContestUrl(atCoderProblemsContestUrl)).toEqual({
            platform: "atcoder-problems",
            id: atCoderProblemsContestId,
            url: atCoderProblemsContestUrl,
        });
    });

    it("rejects unsupported hosts and a standalone ShareOJ problem", () => {
        expect(() => parseContestUrl("https://example.com/contest/1")).toThrow(
            "Expected a contest URL from AtCoder, AtCoder Problems, Codeforces, MOFE, ShareOJ, or yukicoder.",
        );
        expect(() =>
            parseContestUrl("https://www.share-oj.net/problems/04N9rxR9eGNCjAvBNfjU8Z"),
        ).toThrow(
            "Expected a contest URL from AtCoder, AtCoder Problems, Codeforces, MOFE, ShareOJ, or yukicoder.",
        );
    });
});

describe("contest page parsers", () => {
    it("reads the AtCoder task list, deduplicates, and extracts the name", () => {
        expect(parseAtCoderContestPage(atCoderContestHtml, "abc300")).toEqual({
            url: atCoderContestUrl,
            name: "UNIQUE VISION Programming Contest 2023 Spring(AtCoder Beginner Contest 300)",
            problems: [
                { label: "A", title: "N-choice question", url: atCoderProblemUrl },
                { label: "B", title: "Same Map in the RPG World", url: atCoderProblemUrlB },
            ],
        });
    });

    it("reports an AtCoder task list with no tasks", () => {
        expect(() => parseAtCoderContestPage("<html><body></body></html>", "abc300")).toThrow(
            'AtCoder contest "abc300" has no tasks in its task list.',
        );
    });

    it("reads the Codeforces problem table and accepts absolute links", () => {
        expect(parseCodeforcesContestPage(codeforcesContestHtml, "1850")).toEqual({
            url: "https://codeforces.com/contest/1850",
            name: "Codeforces Round 886 (Div. 4)",
            problems: [
                {
                    label: "A",
                    title: "To My Critics",
                    url: "https://codeforces.com/contest/1850/problem/A",
                },
                {
                    label: "B",
                    title: "Ten Words of Wisdom",
                    url: "https://codeforces.com/contest/1850/problem/B",
                },
            ],
        });
    });

    it("reports a missing Codeforces problem table", () => {
        expect(() => parseCodeforcesContestPage("<html><body></body></html>", "1850")).toThrow(
            "Codeforces contest problem table was not found.",
        );
    });

    it("reads the yukicoder problem table and reconstructs a number-only row", () => {
        expect(parseYukicoderContestPage(yukicoderContestHtml, "364")).toEqual({
            url: "https://yukicoder.me/contests/364",
            name: "yukicoder contest 364 (Do you know Cherry Contest?)",
            problems: [
                {
                    label: "A",
                    title: "Cherry Alpha",
                    url: "https://yukicoder.me/problems/no/5008",
                },
                {
                    label: "B",
                    title: "Cherry Beta",
                    url: "https://yukicoder.me/problems/no/5009",
                },
                {
                    label: "C",
                    title: "Cherry Gamma",
                    url: "https://yukicoder.me/problems/no/5010",
                },
            ],
        });
    });

    it("reports a missing yukicoder problem table", () => {
        expect(() => parseYukicoderContestPage("<html><body></body></html>", "364")).toThrow(
            "yukicoder contest problem table was not found.",
        );
    });

    it("maps ShareOJ problem positions to labels and contest URLs", () => {
        expect(
            parseShareOjContestDetail(
                {
                    title: "Test Contest",
                    problems: [
                        { id: "7f4a5126-a79a-47a0-a523-4f476156ba7e", title: "Welp, Reset." },
                        { id: "a79a47a0-a523-4f47-8156-ba7e7f4a5126", title: "Second" },
                    ],
                },
                shareOjContestShortId,
            ),
        ).toEqual({
            url: shareOjContestUrl,
            name: "Test Contest",
            problems: [
                {
                    label: "A",
                    title: "Welp, Reset.",
                    url: `${shareOjContestUrl}/A`,
                },
                { label: "B", title: "Second", url: `${shareOjContestUrl}/B` },
            ],
        });
    });

    it("reports malformed, empty, and not-started ShareOJ contests", () => {
        expect(() => parseShareOjContestDetail([], shareOjContestShortId)).toThrow(
            "ShareOJ contest response was malformed.",
        );
        expect(() =>
            parseShareOjContestDetail({ title: "Empty", problems: [] }, shareOjContestShortId),
        ).toThrow("has no problems");
        expect(() =>
            parseShareOjContestDetail(
                { title: "Soon", problems: [{ id: "" }] },
                shareOjContestShortId,
            ),
        ).toThrow("has not started");
    });
});

describe("contest clients", () => {
    it("requests the AtCoder tasks page with the shared user agent", async () => {
        let requestedUrl: string | undefined;
        let requestedHeaders: Headers | undefined;
        setFetch((input, init) => {
            requestedUrl = String(input);
            requestedHeaders = new Headers(init?.headers);
            return Promise.resolve(htmlResponse(atCoderContestHtml));
        });

        const contest = await new AtCoderClient().getContest("abc300");

        expect(requestedUrl).toBe(`${atCoderContestUrl}/tasks`);
        expect(requestedHeaders?.get("User-Agent")).toBe(USER_AGENT);
        expect(contest.problems).toHaveLength(2);
    });

    it("reports an AtCoder redirect to a login page", async () => {
        setFetch(() =>
            Promise.resolve(
                new Response(null, {
                    status: 302,
                    headers: { Location: "https://atcoder.jp/login" },
                }),
            ),
        );

        await expect(new AtCoderClient().getContest("abc300")).rejects.toThrow(
            "AtCoder redirected the task list (302).",
        );
    });

    it("reports AtCoder failures and invalid IDs", async () => {
        setFetch(() => Promise.resolve(htmlResponse("error", 500)));
        await expect(new AtCoderClient().getContest("abc300")).rejects.toThrow(
            "AtCoder contest request failed (500).",
        );

        let called = false;
        setFetch(() => {
            called = true;
            return Promise.resolve(htmlResponse(atCoderContestHtml));
        });
        await expect(new AtCoderClient().getContest("../abc300")).rejects.toThrow(
            'Invalid AtCoder contest ID: "../abc300".',
        );
        expect(called).toBe(false);
    });

    it("requests the Codeforces contest page with the shared user agent", async () => {
        let requestedUrl: string | undefined;
        let requestedHeaders: Headers | undefined;
        setFetch((input, init) => {
            requestedUrl = String(input);
            requestedHeaders = new Headers(init?.headers);
            return Promise.resolve(htmlResponse(codeforcesContestHtml));
        });

        const contest = await new CodeforcesClient().getContest("1850");

        expect(requestedUrl).toBe("https://codeforces.com/contest/1850");
        expect(requestedHeaders?.get("User-Agent")).toBe(USER_AGENT);
        expect(contest.name).toBe("Codeforces Round 886 (Div. 4)");
    });

    it("reports a Codeforces redirect", async () => {
        setFetch(() =>
            Promise.resolve(
                new Response(null, {
                    status: 302,
                    headers: { Location: "https://codeforces.com/enter" },
                }),
            ),
        );

        await expect(new CodeforcesClient().getContest("1850")).rejects.toThrow(
            "Codeforces redirected the contest page (302).",
        );
    });

    it("reports the Codeforces browser check", async () => {
        setFetch(() =>
            Promise.resolve(
                htmlResponse("<html><head><title>Just a moment...</title></head></html>"),
            ),
        );

        await expect(new CodeforcesClient().getContest("1850")).rejects.toBeInstanceOf(
            CodeforcesBlockedError,
        );
    });

    it("reports Codeforces failures and invalid IDs", async () => {
        setFetch(() => Promise.resolve(htmlResponse("error", 500)));
        await expect(new CodeforcesClient().getContest("1850")).rejects.toThrow(
            "Codeforces contest request failed (500).",
        );

        let called = false;
        setFetch(() => {
            called = true;
            return Promise.resolve(htmlResponse(codeforcesContestHtml));
        });
        await expect(new CodeforcesClient().getContest("round-886")).rejects.toThrow(
            'Invalid Codeforces contest ID: "round-886".',
        );
        expect(called).toBe(false);
    });

    it("requests the yukicoder contest page with the shared user agent", async () => {
        let requestedUrl: string | undefined;
        let requestedHeaders: Headers | undefined;
        setFetch((input, init) => {
            requestedUrl = String(input);
            requestedHeaders = new Headers(init?.headers);
            return Promise.resolve(htmlResponse(yukicoderContestHtml));
        });

        const contest = await new YukicoderClient().getContest("364");

        expect(requestedUrl).toBe("https://yukicoder.me/contests/364");
        expect(requestedHeaders?.get("User-Agent")).toBe(USER_AGENT);
        expect(contest.problems[0]?.label).toBe("A");
    });

    it("reports yukicoder failures and invalid IDs", async () => {
        setFetch(() => Promise.resolve(htmlResponse("error", 500)));
        await expect(new YukicoderClient().getContest("364")).rejects.toThrow(
            "yukicoder contest request failed (500).",
        );

        let called = false;
        setFetch(() => {
            called = true;
            return Promise.resolve(htmlResponse(yukicoderContestHtml));
        });
        await expect(new YukicoderClient().getContest("abc")).rejects.toThrow(
            'Invalid yukicoder contest ID: "abc".',
        );
        expect(called).toBe(false);
    });

    it("requests the ShareOJ contest API with the decoded ID", async () => {
        const uuid = decodeShareOjShortId(shareOjContestShortId);
        let requestedUrl: string | undefined;
        setFetch((input) => {
            requestedUrl = String(input);
            return Promise.resolve(
                jsonResponse({
                    title: "Test Contest",
                    problems: [{ id: "7f4a5126-a79a-47a0-a523-4f476156ba7e", title: "Welp" }],
                }),
            );
        });

        const contest = await new ShareOjClient().getContest(shareOjContestShortId);

        expect(requestedUrl).toBe(`https://api.share-oj.net/contests/${uuid}`);
        expect(contest.problems[0]?.url).toBe(`${shareOjContestUrl}/A`);
    });

    it("reports an invalid ShareOJ contest ID before fetching", async () => {
        let called = false;
        setFetch(() => {
            called = true;
            return Promise.resolve(htmlResponse("not found", 404));
        });

        await expect(new ShareOjClient().getContest("invalid")).rejects.toThrow(
            'Expected a ShareOJ ID: "invalid".',
        );
        expect(called).toBe(false);
    });
});
