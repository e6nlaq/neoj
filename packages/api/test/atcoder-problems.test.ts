import { afterEach, describe, expect, it } from "bun:test";

import { USER_AGENT } from "@neoj/api";
import {
    AtCoderProblemsClient,
    parseAtCoderProblemsContestDetails,
    parseAtCoderProblemsContestUrl,
    parseAtCoderProblemsProblems,
} from "@neoj/api/atcoder-problems";

const contestId = "d3b87410-248e-417a-83f8-788a45609b6e";
const contestUrl = `https://kenkoooo.com/atcoder/#/contest/show/${contestId}`;

const contestInfo = {
    id: contestId,
    title: "Test Virtual Contest",
    start_epoch_second: 1,
    duration_second: 3600,
    mode: null,
    is_public: true,
    penalty_second: 300,
};

const problemResource = [
    {
        id: "abc300_b",
        contest_id: "abc300",
        problem_index: "B",
        name: "Same Map in the RPG World",
        title: "B. Same Map in the RPG World",
    },
    {
        id: "abc300_a",
        contest_id: "abc300",
        problem_index: "A",
        name: "N-choice question",
        title: "A. N-choice question",
    },
    {
        id: "1202Contest_a",
        contest_id: "DEGwer2023",
        problem_index: "A",
        name: "DEGwer's Doctoral Dissertation",
        title: "A. DEGwer's Doctoral Dissertation",
    },
];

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

afterEach(() => {
    globalThis.fetch = originalFetch;
});

describe("parseAtCoderProblemsContestUrl", () => {
    it("canonicalizes the hash route and ignores a query and trailing slash", () => {
        expect(
            parseAtCoderProblemsContestUrl(
                `https://kenkoooo.com/atcoder/#/contest/show/${contestId}/?tab=problems`,
            ),
        ).toEqual({ id: contestId, url: contestUrl });
    });

    it("normalizes an uppercase UUID", () => {
        expect(
            parseAtCoderProblemsContestUrl(
                `https://kenkoooo.com/atcoder/#/contest/show/${contestId.toUpperCase()}`,
            ),
        ).toEqual({ id: contestId, url: contestUrl });
    });

    it("rejects other AtCoder Problems pages", () => {
        for (const value of [
            "https://kenkoooo.com/atcoder/#/contest/recent",
            "https://kenkoooo.com/atcoder/#/contest/create",
            "https://kenkoooo.com/atcoder/#/contest/show/not-a-uuid",
            "https://kenkoooo.com/atcoder/contests/abc300",
            "https://example.com/atcoder/#/contest/show/" + contestId,
        ]) {
            expect(() => parseAtCoderProblemsContestUrl(value)).toThrow(
                "Expected an AtCoder Problems virtual contest URL",
            );
        }
    });
});

describe("AtCoder Problems response parsing", () => {
    it("accepts a valid problem catalog", () => {
        expect(parseAtCoderProblemsProblems(problemResource)).toHaveLength(3);
    });

    it("rejects a malformed problem catalog", () => {
        expect(() => parseAtCoderProblemsProblems([{ id: "abc300_a" }])).toThrow(
            "AtCoder Problems problem list response was invalid.",
        );
    });

    it("accepts a contest response with optional fields omitted", () => {
        const parsed = parseAtCoderProblemsContestDetails({
            info: {
                id: contestId,
                title: "Test",
                start_epoch_second: 1,
                duration_second: 2,
            },
            problems: [{ id: "abc300_a" }],
        });
        expect(parsed.info.mode).toBeUndefined();
        expect(parsed.problems[0]?.point).toBeUndefined();
    });
});

describe("AtCoderProblemsClient", () => {
    it("maps the virtual contest order to AtCoder task URLs", async () => {
        const requests: Array<{ url: string; userAgent: string | null }> = [];
        setFetch((input, init) => {
            const url = String(input);
            requests.push({
                url,
                userAgent: new Headers(init?.headers).get("User-Agent"),
            });
            if (url === `https://kenkoooo.com/atcoder/internal-api/contest/get/${contestId}`) {
                return Promise.resolve(
                    jsonResponse({
                        info: contestInfo,
                        problems: [
                            { id: "abc300_b", point: null, order: 1 },
                            { id: "abc300_a", point: null, order: 0 },
                            { id: "missing_1", point: null, order: null },
                        ],
                        participants: [],
                    }),
                );
            }
            if (url === "https://kenkoooo.com/atcoder/resources/problems.json") {
                return Promise.resolve(jsonResponse(problemResource));
            }
            return Promise.resolve(jsonResponse({ error: "unexpected" }, 500));
        });

        const contest = await new AtCoderProblemsClient().getContest(contestId);

        expect(requests).toEqual([
            {
                url: `https://kenkoooo.com/atcoder/internal-api/contest/get/${contestId}`,
                userAgent: USER_AGENT,
            },
            {
                url: "https://kenkoooo.com/atcoder/resources/problems.json",
                userAgent: USER_AGENT,
            },
        ]);
        expect(contest).toEqual({
            url: contestUrl,
            name: "Test Virtual Contest",
            problems: [
                {
                    label: "1",
                    title: "A. N-choice question",
                    url: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
                },
                {
                    label: "2",
                    title: "B. Same Map in the RPG World",
                    url: "https://atcoder.jp/contests/abc300/tasks/abc300_b",
                },
                {
                    label: "3",
                    title: "missing_1",
                    url: "https://atcoder.jp/contests/missing/tasks/missing_1",
                },
            ],
        });
    });

    it("uses the catalog's owning contest when the task ID does not match it", async () => {
        setFetch((input) => {
            const url = String(input);
            if (url.includes("/internal-api/contest/get/")) {
                return Promise.resolve(
                    jsonResponse({
                        info: contestInfo,
                        problems: [{ id: "1202Contest_a", point: null, order: 0 }],
                    }),
                );
            }
            return Promise.resolve(jsonResponse(problemResource));
        });

        const contest = await new AtCoderProblemsClient().getContest(contestId);
        expect(contest.problems[0]).toEqual({
            label: "1",
            title: "A. DEGwer's Doctoral Dissertation",
            url: "https://atcoder.jp/contests/DEGwer2023/tasks/1202Contest_a",
        });
    });

    it("sorts by task ID when the virtual contest has no explicit order", async () => {
        setFetch((input) => {
            const url = String(input);
            if (url.includes("/internal-api/contest/get/")) {
                return Promise.resolve(
                    jsonResponse({
                        info: contestInfo,
                        problems: [
                            { id: "abc300_b", point: null, order: null },
                            { id: "abc300_a", point: null, order: null },
                        ],
                    }),
                );
            }
            return Promise.resolve(jsonResponse(problemResource));
        });

        const contest = await new AtCoderProblemsClient().getContest(contestId);
        expect(contest.problems.map((problem) => problem.url)).toEqual([
            "https://atcoder.jp/contests/abc300/tasks/abc300_a",
            "https://atcoder.jp/contests/abc300/tasks/abc300_b",
        ]);
    });

    it("uses the supplied cached catalog without fetching problems.json", async () => {
        let loaded = false;
        const requests: string[] = [];
        setFetch((input) => {
            const url = String(input);
            requests.push(url);
            return Promise.resolve(
                jsonResponse({
                    info: contestInfo,
                    problems: [{ id: "abc300_a", point: null, order: 0 }],
                }),
            );
        });

        const contest = await new AtCoderProblemsClient({
            loadProblems: () => {
                loaded = true;
                return Promise.resolve(problemResource);
            },
        }).getContest(contestId);

        expect(loaded).toBe(true);
        expect(requests).toHaveLength(1);
        expect(contest.problems[0]?.title).toBe("A. N-choice question");
    });

    it("rejects a virtual contest that has not started", async () => {
        const start = Math.floor(Date.now() / 1000) + 3600;
        setFetch(() =>
            Promise.resolve(
                jsonResponse({
                    info: { ...contestInfo, start_epoch_second: start },
                    problems: [{ id: "abc300_a", point: null, order: 0 }],
                }),
            ),
        );

        await expect(new AtCoderProblemsClient().getContest(contestId)).rejects.toThrow(
            'AtCoder Problems virtual contest "Test Virtual Contest" has not started yet.',
        );
    });

    it("normalizes a millisecond start timestamp", async () => {
        const start = Math.floor(Date.now() / 1000) - 3600;
        setFetch((input) => {
            const url = String(input);
            if (url.includes("/internal-api/contest/get/")) {
                return Promise.resolve(
                    jsonResponse({
                        info: { ...contestInfo, start_epoch_second: start * 1000 },
                        problems: [{ id: "abc300_a", point: null, order: 0 }],
                    }),
                );
            }
            return Promise.resolve(jsonResponse(problemResource));
        });

        await expect(new AtCoderProblemsClient().getContest(contestId)).resolves.toMatchObject({
            name: "Test Virtual Contest",
        });
    });

    it("rejects a future millisecond start timestamp", async () => {
        const start = Math.floor(Date.now() / 1000) + 3600;
        setFetch(() =>
            Promise.resolve(
                jsonResponse({
                    info: { ...contestInfo, start_epoch_second: start * 1000 },
                    problems: [{ id: "abc300_a", point: null, order: 0 }],
                }),
            ),
        );

        await expect(new AtCoderProblemsClient().getContest(contestId)).rejects.toThrow(
            "has not started yet",
        );
    });

    it("reports a missing or private contest", async () => {
        setFetch(() => Promise.resolve(jsonResponse({ error: "not found" }, 404)));
        await expect(new AtCoderProblemsClient().getContest(contestId)).rejects.toThrow(
            "was not found. It may be private or deleted.",
        );

        setFetch(() => Promise.resolve(jsonResponse({ error: "forbidden" }, 403)));
        await expect(new AtCoderProblemsClient().getContest(contestId)).rejects.toThrow(
            "is not public. Only public virtual contests can be listed.",
        );

        setFetch(() =>
            Promise.resolve(
                jsonResponse({
                    info: { ...contestInfo, is_public: false },
                    problems: [{ id: "abc300_a", point: null, order: 0 }],
                }),
            ),
        );
        await expect(new AtCoderProblemsClient().getContest(contestId)).rejects.toThrow(
            'AtCoder Problems virtual contest "Test Virtual Contest" is not public.',
        );
    });

    it("reports a malformed contest response", async () => {
        setFetch(() => Promise.resolve(jsonResponse({ info: {}, problems: [] })));
        await expect(new AtCoderProblemsClient().getContest(contestId)).rejects.toThrow(
            "AtCoder Problems virtual contest response was invalid.",
        );
    });

    it("reports an empty problem list", async () => {
        setFetch(() =>
            Promise.resolve(jsonResponse({ info: contestInfo, problems: [], participants: [] })),
        );
        await expect(new AtCoderProblemsClient().getContest(contestId)).rejects.toThrow(
            'AtCoder Problems virtual contest "Test Virtual Contest" has no problems.',
        );
    });

    it("reports a failed problem catalog request", async () => {
        setFetch((input) => {
            const url = String(input);
            if (url.includes("/internal-api/contest/get/")) {
                return Promise.resolve(
                    jsonResponse({
                        info: contestInfo,
                        problems: [{ id: "abc300_a", point: null, order: 0 }],
                    }),
                );
            }
            return Promise.resolve(jsonResponse({ error: "server error" }, 500));
        });

        await expect(new AtCoderProblemsClient().getContest(contestId)).rejects.toThrow(
            "AtCoder Problems problem list request failed (500).",
        );
    });

    it("rejects an invalid contest ID before fetching", async () => {
        let called = false;
        setFetch(() => {
            called = true;
            return Promise.resolve(jsonResponse({}, 500));
        });

        await expect(new AtCoderProblemsClient().getContest("../../etc/passwd")).rejects.toThrow(
            'Invalid AtCoder Problems virtual contest ID: "../../etc/passwd".',
        );
        expect(called).toBe(false);
    });
});
