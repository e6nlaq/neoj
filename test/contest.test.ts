import { afterEach, describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ContestInfo } from "@neoj/api/contest";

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
const atCoderProblemsContestId = "d3b87410-248e-417a-83f8-788a45609b6e";
const atCoderProblemsContestUrl = `https://kenkoooo.com/atcoder/#/contest/show/${atCoderProblemsContestId}`;

const atCoderContest: ContestInfo = {
    url: atCoderContestUrl,
    name: "AtCoder Beginner Contest 300",
    problems: [
        { label: "A", title: "N-choice question", url: atCoderProblemUrl },
        { label: "B", title: "Same Map in the RPG World", url: atCoderProblemUrlB },
    ],
};

const virtualContest: ContestInfo = {
    url: atCoderProblemsContestUrl,
    name: "Test Virtual Contest",
    problems: [
        { label: "1", title: "A. N-choice question", url: atCoderProblemUrl },
        { label: "2", title: "B. Same Map in the RPG World", url: atCoderProblemUrlB },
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

    it("resolves an AtCoder Problems virtual contest URL", async () => {
        await expect(resolveContestUrl(atCoderProblemsContestUrl)).resolves.toEqual({
            route: {
                platform: "atcoder-problems",
                id: atCoderProblemsContestId,
                url: atCoderProblemsContestUrl,
            },
        });
    });

    it("uses a recorded virtual contest URL without a network request", async () => {
        await expect(
            resolveContestUrl(undefined, {
                metadata: { url: atCoderProblemUrl, contestUrl: atCoderProblemsContestUrl },
            }),
        ).resolves.toEqual({
            route: {
                platform: "atcoder-problems",
                id: atCoderProblemsContestId,
                url: atCoderProblemsContestUrl,
            },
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
            '"neoj contest" supports AtCoder, AtCoder Problems, Codeforces, MOFE, ShareOJ, and yukicoder contest or problem URLs.',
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
        expect(downloadOptions).toEqual({
            contestUrl: atCoderContestUrl,
            contestName: "AtCoder Beginner Contest 300",
        });
    });

    it("downloads a numbered problem from a virtual contest", async () => {
        await createProject({ url: atCoderProblemUrl });
        let downloadedUrl: string | undefined;
        let downloadOptions: DownloadProblemOptions | undefined;

        await runContest({
            url: atCoderProblemsContestUrl,
            problem: "2",
            fetchContest: async (route) => {
                expect(route).toEqual({
                    platform: "atcoder-problems",
                    id: atCoderProblemsContestId,
                    url: atCoderProblemsContestUrl,
                });
                return virtualContest;
            },
            download: async (url, options) => {
                downloadedUrl = url;
                downloadOptions = options;
            },
            isInteractive: false,
        });

        expect(downloadedUrl).toBe(atCoderProblemUrlB);
        expect(downloadOptions).toEqual({
            contestUrl: atCoderProblemsContestUrl,
            contestName: "Test Virtual Contest",
        });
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
            '"neoj contest" supports AtCoder, AtCoder Problems, Codeforces, MOFE, ShareOJ, and yukicoder contest or problem URLs.',
        );
    });
});
