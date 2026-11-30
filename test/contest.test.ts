import { afterEach, describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AtCoderClient, parseAtCoderContestPage } from "@neoj/api/atcoder";
import { CodeforcesClient, parseCodeforcesContestPage } from "@neoj/api/codeforces";
import { parseContestUrl } from "@neoj/api/contest";
import type { ContestInfo } from "@neoj/api/contest";
import {
    parseShareOjContestDetail,
    parseShareOjContestUrl,
    ShareOjClient,
} from "@neoj/api/shareoj";
import { parseYukicoderContestPage, YukicoderClient } from "@neoj/api/yukicoder";

import {
    findInitialProblem,
    findProblemByLabel,
    isSameProblem,
    resolveContestUrl,
    runContest,
} from "@/feature/contest";
import type { DownloadProblemOptions } from "@/feature/download";

const atCoderContestUrl = "https://atcoder.jp/contests/abc300";
const atCoderProblemUrl = "https://atcoder.jp/contests/abc300/tasks/abc300_a";
const atCoderProblemUrlB = "https://atcoder.jp/contests/abc300/tasks/abc300_b";
const shareOjContestShortId = "6hxOlRWKFEHO8PdlMXxVPN";
const shareOjContestUrl = `https://www.share-oj.net/contests/${shareOjContestShortId}`;

const atCoderContestHtml = `<!DOCTYPE html><html><head>
<title>Tasks - UNIQUE VISION Programming Contest 2023 Spring(AtCoder Beginner Contest 300)</title>
</head><body><table><tbody>
<tr><td class="text-center no-break"><a href="/contests/abc300/tasks/abc300_a">A</a></td><td><a href="/contests/abc300/tasks/abc300_a">N-choice question</a></td></tr>
<tr><td class="text-center no-break"><a href="/contests/abc300/tasks/abc300_b">B</a></td><td><a href="/contests/abc300/tasks/abc300_b">Same Map in the RPG World</a></td></tr>
</tbody></table></body></html>`;

const codeforcesContestHtml = `<!DOCTYPE html><html><head>
<title>Dashboard - Codeforces Round 886 (Div. 4) - Codeforces</title>
</head><body><table class="problems"><tbody>
<tr><th>#</th><th>Name</th></tr>
<tr><td class="id"><a href="/contest/1850/problem/A">A</a></td><td><a href="/contest/1850/problem/A">To My Critics</a></td></tr>
<tr><td class="id"><a href="/contest/1850/problem/B">B</a></td><td><a href="/contest/1850/problem/B">Ten Words of Wisdom</a></td></tr>
</tbody></table></body></html>`;

const yukicoderContestHtml = `<!DOCTYPE html><html><head>
<title>yukicoder contest 364 (Do you know Cherry Contest?) - yukicoder</title>
</head><body><table class="contest-problems-table"><tbody>
<tr><td class="col-index">A</td><td class="col-no">5008</td><td class="col-title"><a href="/problems/no/5008"><span class="problem-title" data-original-title="Cherry Alpha">Cherry Alpha</span></a></td></tr>
<tr><td class="col-index">B</td><td class="col-no">No.5009</td><td class="col-title"><a href="/problems/no/5009"><span class="problem-title" data-original-title="Cherry Beta">Cherry Beta</span></a></td></tr>
<tr><td class="col-index">C</td><td class="col-no">No.5010</td><td class="col-title"><span class="problem-title" data-original-title="Cherry Gamma">Cherry Gamma</span></td></tr>
</tbody></table></body></html>`;

const atCoderContest: ContestInfo = {
    url: atCoderContestUrl,
    name: "AtCoder Beginner Contest 300",
    problems: [
        { label: "A", title: "N-choice question", url: atCoderProblemUrl },
        { label: "B", title: "Same Map in the RPG World", url: atCoderProblemUrlB },
    ],
};

let testRoot: string | undefined;
const originalCwd = process.cwd();

afterEach(async () => {
    process.chdir(originalCwd);
    if (testRoot !== undefined) {
        await rm(testRoot, { recursive: true, force: true });
        testRoot = undefined;
    }
});

async function createProject(metadata?: Record<string, unknown>): Promise<string> {
    testRoot = await mkdtemp(join(tmpdir(), "neoj-contest-test-"));
    await Bun.write(join(testRoot, "neoj.toml"), "");
    if (metadata !== undefined) {
        await mkdir(join(testRoot, ".neoj"));
        await Bun.write(join(testRoot, ".neoj", "problem.json"), `${JSON.stringify(metadata)}\n`);
    }
    process.chdir(testRoot);
    return testRoot;
}

async function withMockFetch<T>(
    handler: (url: string) => Response | Promise<Response>,
    run: () => Promise<T>,
): Promise<T> {
    const originalFetch = globalThis.fetch;
    Object.defineProperty(globalThis, "fetch", {
        configurable: true,
        writable: true,
        value: async (input: Parameters<typeof fetch>[0]) => handler(String(input)),
    });
    try {
        return await run();
    } finally {
        Object.defineProperty(globalThis, "fetch", {
            configurable: true,
            writable: true,
            value: originalFetch,
        });
    }
}

function htmlResponse(body: string): Response {
    return new Response(body, { status: 200, headers: { "Content-Type": "text/html" } });
}

function jsonResponse(body: unknown): Response {
    return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "Content-Type": "application/json" },
    });
}

describe("parseContestUrl", () => {
    it("canonicalizes AtCoder contest and tasks URLs", () => {
        expect(parseContestUrl(atCoderContestUrl)).toEqual({
            platform: "atcoder",
            id: "abc300",
            url: atCoderContestUrl,
        });
        expect(parseContestUrl(`${atCoderContestUrl}/tasks`).url).toBe(atCoderContestUrl);
    });

    it("rejects an AtCoder task URL", () => {
        expect(() => parseContestUrl(atCoderProblemUrl)).toThrow(
            "Expected a contest URL from AtCoder, Codeforces, yukicoder, or ShareOJ.",
        );
    });

    it("canonicalizes Codeforces contest and problem URLs", () => {
        const route = parseContestUrl("https://codeforces.com/contest/1850/problem/A");
        expect(route).toEqual({
            platform: "codeforces",
            id: "1850",
            url: "https://codeforces.com/contest/1850",
        });
        expect(parseContestUrl("https://codeforces.com/problemset/problem/1900/B").url).toBe(
            "https://codeforces.com/contest/1900",
        );
    });

    it("rejects Codeforces gym URLs", () => {
        expect(() => parseContestUrl("https://codeforces.com/gym/104000")).toThrow(
            "Expected a contest URL from AtCoder, Codeforces, yukicoder, or ShareOJ.",
        );
    });

    it("canonicalizes yukicoder contest subpages", () => {
        expect(parseContestUrl("https://yukicoder.me/contests/400/standings")).toEqual({
            platform: "yukicoder",
            id: "400",
            url: "https://yukicoder.me/contests/400",
        });
    });

    it("canonicalizes a ShareOJ contest URL", () => {
        expect(parseShareOjContestUrl(`${shareOjContestUrl}/`)).toEqual({
            id: shareOjContestShortId,
            url: shareOjContestUrl,
        });
        expect(parseContestUrl(shareOjContestUrl)).toEqual({
            platform: "shareoj",
            id: shareOjContestShortId,
            url: shareOjContestUrl,
        });
    });

    it("rejects unsupported hosts and standalone ShareOJ problems", () => {
        expect(() => parseContestUrl("https://example.com/contest/1")).toThrow(
            "Expected a contest URL from AtCoder, Codeforces, yukicoder, or ShareOJ.",
        );
        expect(() =>
            parseContestUrl("https://www.share-oj.net/problems/04N9rxR9eGNCjAvBNfjU8Z"),
        ).toThrow("Expected a contest URL from AtCoder, Codeforces, yukicoder, or ShareOJ.");
    });
});

describe("contest page parsers", () => {
    it("reads the AtCoder task list and contest name", () => {
        expect(parseAtCoderContestPage(atCoderContestHtml, "abc300")).toEqual({
            url: atCoderContestUrl,
            name: "UNIQUE VISION Programming Contest 2023 Spring(AtCoder Beginner Contest 300)",
            problems: [
                { label: "A", title: "N-choice question", url: atCoderProblemUrl },
                { label: "B", title: "Same Map in the RPG World", url: atCoderProblemUrlB },
            ],
        });
    });

    it("reads the Codeforces problem table", () => {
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

    it("reads the yukicoder problem table", () => {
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

    it("reports a ShareOJ contest whose problems are not visible yet", () => {
        expect(() =>
            parseShareOjContestDetail(
                { title: "Soon", problems: [{ id: "" }] },
                shareOjContestShortId,
            ),
        ).toThrow("has not started");
        expect(() =>
            parseShareOjContestDetail({ title: "Empty", problems: [] }, shareOjContestShortId),
        ).toThrow("has no problems");
    });
});

describe("contest clients", () => {
    it("requests the AtCoder tasks page", async () => {
        const requests: string[] = [];
        const contest = await withMockFetch(
            (url) => {
                requests.push(url);
                return htmlResponse(atCoderContestHtml);
            },
            () => new AtCoderClient().getContest("abc300"),
        );

        expect(requests).toEqual([`${atCoderContestUrl}/tasks`]);
        expect(contest.problems).toHaveLength(2);
    });

    it("requests the Codeforces contest page", async () => {
        const requests: string[] = [];
        const contest = await withMockFetch(
            (url) => {
                requests.push(url);
                return htmlResponse(codeforcesContestHtml);
            },
            () => new CodeforcesClient().getContest("1850"),
        );

        expect(requests).toEqual(["https://codeforces.com/contest/1850"]);
        expect(contest.name).toBe("Codeforces Round 886 (Div. 4)");
    });

    it("requests the yukicoder contest page", async () => {
        const requests: string[] = [];
        const contest = await withMockFetch(
            (url) => {
                requests.push(url);
                return htmlResponse(yukicoderContestHtml);
            },
            () => new YukicoderClient().getContest("364"),
        );

        expect(requests).toEqual(["https://yukicoder.me/contests/364"]);
        expect(contest.problems[0]?.label).toBe("A");
    });

    it("requests the ShareOJ contest API with the decoded ID", async () => {
        const requests: string[] = [];
        const contest = await withMockFetch(
            (url) => {
                requests.push(url);
                return jsonResponse({
                    title: "Test Contest",
                    problems: [{ id: "7f4a5126-a79a-47a0-a523-4f476156ba7e", title: "Welp" }],
                });
            },
            () => new ShareOjClient().getContest(shareOjContestShortId),
        );

        expect(requests).toHaveLength(1);
        expect(requests[0]?.startsWith("https://api.share-oj.net/contests/")).toBe(true);
        expect(contest.problems[0]?.url).toBe(`${shareOjContestUrl}/A`);
    });
});

describe("isSameProblem", () => {
    it("compares canonical AtCoder task URLs", () => {
        expect(isSameProblem(atCoderProblemUrl, `${atCoderProblemUrl}?lang=en`)).toBe(true);
        expect(isSameProblem(atCoderProblemUrl, atCoderProblemUrlB)).toBe(false);
    });

    it("compares ShareOJ contest problem URLs by contest and label", () => {
        expect(isSameProblem(`${shareOjContestUrl}/A`, `${shareOjContestUrl}/A?view=x`)).toBe(true);
        expect(isSameProblem(`${shareOjContestUrl}/A`, `${shareOjContestUrl}/B`)).toBe(false);
    });
});

describe("findProblemByLabel", () => {
    it("matches a label without regard to case", () => {
        expect(findProblemByLabel(atCoderContest, "b").url).toBe(atCoderProblemUrlB);
    });

    it("lists the available labels when the label is unknown", () => {
        expect(() => findProblemByLabel(atCoderContest, "Z")).toThrow(
            'Problem "Z" was not found in this contest. Available labels: A, B.',
        );
    });
});

describe("findInitialProblem", () => {
    it("selects the current problem when it belongs to the contest", () => {
        expect(findInitialProblem(atCoderContest, { initialUrl: atCoderProblemUrl })).toEqual(
            atCoderContest.problems[0],
        );
    });

    it("ignores a problem from another contest", () => {
        expect(
            findInitialProblem(atCoderContest, {
                initialUrl: "https://atcoder.jp/contests/abc301/tasks/abc301_a",
            }),
        ).toBeUndefined();
    });
});

describe("resolveContestUrl", () => {
    it("prefers an explicit contest URL", async () => {
        await expect(
            resolveContestUrl("https://codeforces.com/contest/1850", {
                metadata: { url: atCoderProblemUrl, contestUrl: atCoderContestUrl },
            }),
        ).resolves.toEqual({
            route: {
                platform: "codeforces",
                id: "1850",
                url: "https://codeforces.com/contest/1850",
            },
        });
    });

    it("resolves an explicit problem URL and keeps it for the initial cursor", async () => {
        await expect(resolveContestUrl(atCoderProblemUrlB)).resolves.toEqual({
            route: { platform: "atcoder", id: "abc300", url: atCoderContestUrl },
            currentProblemUrl: atCoderProblemUrlB,
        });
    });

    it("preselects an explicit Codeforces problem URL", async () => {
        await expect(
            resolveContestUrl("https://codeforces.com/contest/1850/problem/A"),
        ).resolves.toEqual({
            route: {
                platform: "codeforces",
                id: "1850",
                url: "https://codeforces.com/contest/1850",
            },
            currentProblemUrl: "https://codeforces.com/contest/1850/problem/A",
        });
    });

    it("uses the recorded contest URL and problem URL without a network request", async () => {
        await expect(
            resolveContestUrl(undefined, {
                metadata: { url: atCoderProblemUrl, contestUrl: atCoderContestUrl },
            }),
        ).resolves.toEqual({
            route: { platform: "atcoder", id: "abc300", url: atCoderContestUrl },
            currentProblemUrl: atCoderProblemUrl,
        });
    });

    it("derives the contest from the recorded problem URL", async () => {
        await expect(
            resolveContestUrl(undefined, { metadata: { url: atCoderProblemUrl } }),
        ).resolves.toEqual({
            route: { platform: "atcoder", id: "abc300", url: atCoderContestUrl },
            currentProblemUrl: atCoderProblemUrl,
        });
    });

    it("reports an unsupported recorded contest URL with an actionable message", async () => {
        await expect(
            resolveContestUrl(undefined, {
                metadata: { url: atCoderProblemUrl, contestUrl: atCoderProblemUrl },
            }),
        ).rejects.toThrow(
            `The recorded contest URL "${atCoderProblemUrl}" is not supported. Run "neoj contest <url>" to choose another contest.`,
        );
    });

    it("explains that no problem URL is recorded", async () => {
        await expect(resolveContestUrl(undefined)).rejects.toThrow(
            'No problem URL is recorded. Run "neoj download <url>" first, or "neoj download blank" to start without a problem.',
        );
    });

    it("suggests a direct download for a standalone ShareOJ problem", async () => {
        await expect(
            resolveContestUrl("https://www.share-oj.net/problems/04N9rxR9eGNCjAvBNfjU8Z"),
        ).rejects.toThrow(
            'ShareOJ problem "https://www.share-oj.net/problems/04N9rxR9eGNCjAvBNfjU8Z" does not belong to a contest. Run "neoj download https://www.share-oj.net/problems/04N9rxR9eGNCjAvBNfjU8Z" to download it directly.',
        );
    });

    it("rejects an AOJ problem with an explicit message", async () => {
        await expect(
            resolveContestUrl(
                "https://onlinejudge.u-aizu.ac.jp/courses/lesson/1/ALDS1/1/ALDS1_1_A",
            ),
        ).rejects.toThrow('Aizu Online Judge does not support "neoj contest".');
    });

    it("suggests a direct download for a yukicoder problem outside a contest", async () => {
        await expect(
            resolveContestUrl("https://yukicoder.me/problems/no/480", {
                fetchContestUrl: async () => {
                    throw new Error("This yukicoder problem does not belong to a contest.");
                },
            }),
        ).rejects.toThrow(
            'This yukicoder problem does not belong to a contest. Run "neoj download https://yukicoder.me/problems/no/480" to download it directly.',
        );
    });

    it("rejects an unsupported host", async () => {
        await expect(resolveContestUrl("https://example.com/contest/1")).rejects.toThrow(
            '"neoj contest" supports AtCoder, Codeforces, yukicoder, and ShareOJ contest or problem URLs.',
        );
    });

    it("rejects Codeforces gym and group contests explicitly", async () => {
        await expect(resolveContestUrl("https://codeforces.com/gym/104000")).rejects.toThrow(
            "gym and group contests are not supported",
        );
        await expect(
            resolveContestUrl("https://codeforces.com/group/abc123/contest/456"),
        ).rejects.toThrow("gym and group contests are not supported");
    });
});

describe("runContest", () => {
    it("downloads the chosen problem and records the contest URL", async () => {
        await createProject({ url: atCoderProblemUrl });
        let initialUrl: string | undefined;
        let downloadedUrl: string | undefined;
        let downloadOptions: DownloadProblemOptions | undefined;

        await runContest({
            url: `${atCoderContestUrl}/tasks`,
            fetchContest: async (route) => {
                expect(route).toEqual({
                    platform: "atcoder",
                    id: "abc300",
                    url: atCoderContestUrl,
                });
                return atCoderContest;
            },
            chooseProblem: async (_contest, options) => {
                initialUrl = options.initialUrl;
                return atCoderProblemUrlB;
            },
            download: async (url, options) => {
                downloadedUrl = url;
                downloadOptions = options;
            },
            isInteractive: true,
        });

        expect(initialUrl).toBe(atCoderProblemUrl);
        expect(downloadedUrl).toBe(atCoderProblemUrlB);
        expect(downloadOptions).toEqual({ contestUrl: atCoderContestUrl });
    });

    it("preselects the current problem when no URL is given", async () => {
        await createProject({ url: atCoderProblemUrl, contestUrl: atCoderContestUrl });
        let initialUrl: string | undefined;
        let currentUrl: string | undefined;

        await runContest({
            fetchContest: async () => atCoderContest,
            chooseProblem: async (_contest, options) => {
                initialUrl = options.initialUrl;
                currentUrl = options.currentUrl;
                return undefined;
            },
            download: async () => {
                throw new Error("should not download");
            },
            isInteractive: true,
        });

        expect(initialUrl).toBe(atCoderProblemUrl);
        expect(currentUrl).toBe(atCoderProblemUrl);
    });

    it("preselects an explicit problem URL instead of the current problem", async () => {
        await createProject({ url: atCoderProblemUrl, contestUrl: atCoderContestUrl });
        let initialUrl: string | undefined;

        await runContest({
            url: atCoderProblemUrlB,
            fetchContest: async () => atCoderContest,
            chooseProblem: async (_contest, options) => {
                initialUrl = options.initialUrl;
                return undefined;
            },
            download: async () => {
                throw new Error("should not download");
            },
            isInteractive: true,
        });

        expect(initialUrl).toBe(atCoderProblemUrlB);
    });

    it("uses --problem without prompting", async () => {
        await createProject({ url: atCoderProblemUrl });
        let downloadedUrl: string | undefined;

        await runContest({
            url: atCoderContestUrl,
            problem: "b",
            fetchContest: async () => atCoderContest,
            chooseProblem: async () => {
                throw new Error("should not prompt");
            },
            download: async (url) => {
                downloadedUrl = url;
            },
            isInteractive: false,
        });

        expect(downloadedUrl).toBe(atCoderProblemUrlB);
    });

    it("reports an unknown --problem label with the available labels", async () => {
        await createProject();

        await expect(
            runContest({
                url: atCoderContestUrl,
                problem: "Z",
                fetchContest: async () => atCoderContest,
                download: async () => {
                    throw new Error("should not download");
                },
                isInteractive: false,
            }),
        ).rejects.toThrow('Problem "Z" was not found in this contest. Available labels: A, B.');
    });

    it("returns without downloading when the prompt is cancelled", async () => {
        await createProject({ url: atCoderProblemUrl });
        let downloaded = false;

        await runContest({
            url: atCoderContestUrl,
            fetchContest: async () => atCoderContest,
            chooseProblem: async () => undefined,
            download: async () => {
                downloaded = true;
            },
            isInteractive: true,
        });

        expect(downloaded).toBe(false);
    });

    it("requires --problem when stdin is not a terminal", async () => {
        await createProject();

        await expect(
            runContest({
                url: atCoderContestUrl,
                fetchContest: async () => {
                    throw new Error("should not fetch");
                },
                isInteractive: false,
            }),
        ).rejects.toThrow("needs an interactive terminal to choose a problem");
    });

    it("rejects an unsupported contest URL before fetching", async () => {
        await createProject();

        await expect(
            runContest({
                url: "https://example.com/contest/1",
                fetchContest: async () => {
                    throw new Error("should not fetch");
                },
                isInteractive: false,
            }),
        ).rejects.toThrow(
            '"neoj contest" supports AtCoder, Codeforces, yukicoder, and ShareOJ contest or problem URLs.',
        );
    });
});
