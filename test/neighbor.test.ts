import { afterEach, describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ContestInfo } from "@neoj/api/contest";

import type { DownloadProblemOptions } from "@/feature/download";
import { parseNeighborCount, runNeighborProblem } from "@/feature/neighbor";

const atCoderContestUrl = "https://atcoder.jp/contests/abc300";
const atCoderProblemUrlA = "https://atcoder.jp/contests/abc300/tasks/abc300_a";
const atCoderProblemUrlB = "https://atcoder.jp/contests/abc300/tasks/abc300_b";
const atCoderProblemUrlC = "https://atcoder.jp/contests/abc300/tasks/abc300_c";

const atCoderContest: ContestInfo = {
    url: atCoderContestUrl,
    name: "AtCoder Beginner Contest 300",
    problems: [
        { label: "A", title: "N-choice question", url: atCoderProblemUrlA },
        { label: "B", title: "Same Map in the RPG World", url: atCoderProblemUrlB },
        { label: "C", title: "Cross", url: atCoderProblemUrlC },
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
    testRoot = await mkdtemp(join(tmpdir(), "neoj-neighbor-test-"));
    await Bun.write(join(testRoot, "neoj.toml"), "");
    if (metadata !== undefined) {
        await mkdir(join(testRoot, ".neoj"));
        await Bun.write(join(testRoot, ".neoj", "problem.json"), `${JSON.stringify(metadata)}\n`);
    }
    process.chdir(testRoot);
    return testRoot;
}

describe("parseNeighborCount", () => {
    it("defaults to one and accepts positive integers", () => {
        expect(parseNeighborCount(undefined)).toBe(1);
        expect(parseNeighborCount("1")).toBe(1);
        expect(parseNeighborCount("3")).toBe(3);
    });

    it("rejects zero, negative, fractional, and non-numeric values", () => {
        for (const value of ["0", "-1", "1.5", "abc", "1e2", " 2"]) {
            expect(() => parseNeighborCount(value)).toThrow(
                `Invalid count "${value}". Pass a positive integer.`,
            );
        }
    });

    it("rejects numbers that are not safe integers", () => {
        expect(() => parseNeighborCount("99999999999999999999")).toThrow(
            "The number is too large.",
        );
    });
});

describe("runNeighborProblem", () => {
    it("downloads the next problem and records the contest URL", async () => {
        await createProject({ url: atCoderProblemUrlA, contestUrl: atCoderContestUrl });
        let downloadedUrl: string | undefined;
        let downloadOptions: DownloadProblemOptions | undefined;

        await runNeighborProblem({
            direction: "next",
            fetchContest: async () => atCoderContest,
            download: async (url, options) => {
                downloadedUrl = url;
                downloadOptions = options;
            },
        });

        expect(downloadedUrl).toBe(atCoderProblemUrlB);
        expect(downloadOptions).toEqual({
            contestUrl: atCoderContestUrl,
            contestName: "AtCoder Beginner Contest 300",
        });
    });

    it("downloads the previous problem", async () => {
        await createProject({ url: atCoderProblemUrlB, contestUrl: atCoderContestUrl });
        let downloadedUrl: string | undefined;

        await runNeighborProblem({
            direction: "prev",
            fetchContest: async () => atCoderContest,
            download: async (url) => {
                downloadedUrl = url;
            },
        });

        expect(downloadedUrl).toBe(atCoderProblemUrlA);
    });

    it("moves by the optional count", async () => {
        await createProject({ url: atCoderProblemUrlA, contestUrl: atCoderContestUrl });
        let downloadedUrl: string | undefined;

        await runNeighborProblem({
            direction: "next",
            count: "2",
            fetchContest: async () => atCoderContest,
            download: async (url) => {
                downloadedUrl = url;
            },
        });

        expect(downloadedUrl).toBe(atCoderProblemUrlC);
    });

    it("derives the contest from the recorded problem URL", async () => {
        await createProject({ url: atCoderProblemUrlA });
        let routePlatform: string | undefined;
        let downloadedUrl: string | undefined;

        await runNeighborProblem({
            direction: "next",
            fetchContest: async (route) => {
                routePlatform = route.platform;
                return atCoderContest;
            },
            download: async (url) => {
                downloadedUrl = url;
            },
        });

        expect(routePlatform).toBe("atcoder");
        expect(downloadedUrl).toBe(atCoderProblemUrlB);
    });

    it("errors without downloading at the first problem for prev", async () => {
        await createProject({ url: atCoderProblemUrlA, contestUrl: atCoderContestUrl });
        let downloaded = false;

        await expect(
            runNeighborProblem({
                direction: "prev",
                fetchContest: async () => atCoderContest,
                download: async () => {
                    downloaded = true;
                },
            }),
        ).rejects.toThrow(
            'Cannot move 1 problem back: "A" is at position 1 of 3 in "AtCoder Beginner Contest 300", with 0 before it.',
        );
        expect(downloaded).toBe(false);
    });

    it("errors without downloading when moving past the last problem", async () => {
        await createProject({ url: atCoderProblemUrlB, contestUrl: atCoderContestUrl });
        let downloaded = false;

        await expect(
            runNeighborProblem({
                direction: "next",
                count: "2",
                fetchContest: async () => atCoderContest,
                download: async () => {
                    downloaded = true;
                },
            }),
        ).rejects.toThrow(
            'Cannot move 2 problems ahead: "B" is at position 2 of 3 in "AtCoder Beginner Contest 300", with 1 left.',
        );
        expect(downloaded).toBe(false);
    });

    it("rejects an invalid count before fetching", async () => {
        await createProject({ url: atCoderProblemUrlA, contestUrl: atCoderContestUrl });

        await expect(
            runNeighborProblem({
                direction: "next",
                count: "0",
                fetchContest: async () => {
                    throw new Error("should not fetch");
                },
            }),
        ).rejects.toThrow('Invalid count "0". Pass a positive integer.');
    });

    it("reports when the current problem is not in the contest list", async () => {
        await createProject({
            url: "https://atcoder.jp/contests/abc301/tasks/abc301_a",
            contestUrl: atCoderContestUrl,
        });

        await expect(
            runNeighborProblem({
                direction: "next",
                fetchContest: async () => atCoderContest,
                download: async () => {
                    throw new Error("should not download");
                },
            }),
        ).rejects.toThrow(
            'The current problem "https://atcoder.jp/contests/abc301/tasks/abc301_a" was not found in the contest "AtCoder Beginner Contest 300".',
        );
    });

    it("reports a blank workspace without fetching", async () => {
        await createProject({ key: { platform: "blank", slug: "default" } });

        await expect(
            runNeighborProblem({
                direction: "next",
                fetchContest: async () => {
                    throw new Error("should not fetch");
                },
            }),
        ).rejects.toThrow('"blank/default" is a blank workspace with no problem URL.');
    });

    it("reuses the cached contest list and refreshes it on request", async () => {
        const root = await createProject({
            url: atCoderProblemUrlA,
            contestUrl: atCoderContestUrl,
        });
        const cache = { cacheDirectory: join(root, "cache") };
        let requests = 0;
        const downloadedUrls: string[] = [];
        const download = async (url: string) => {
            downloadedUrls.push(url);
        };

        await runNeighborProblem({
            direction: "next",
            cache,
            fetchContest: async () => {
                requests += 1;
                return atCoderContest;
            },
            download,
        });
        await runNeighborProblem({
            direction: "next",
            cache,
            fetchContest: async () => {
                requests += 1;
                return atCoderContest;
            },
            download,
        });

        expect(requests).toBe(1);
        expect(downloadedUrls).toEqual([atCoderProblemUrlB, atCoderProblemUrlB]);

        await runNeighborProblem({
            direction: "next",
            cache,
            refresh: true,
            fetchContest: async () => {
                requests += 1;
                return atCoderContest;
            },
            download,
        });

        expect(requests).toBe(2);
    });
});
