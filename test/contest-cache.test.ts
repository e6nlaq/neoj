import { afterEach, describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";

import type { ContestInfo, ContestRoute } from "@neoj/api/contest";

import { runContest } from "@/feature/contest";
import { contestCachePath, CONTEST_CACHE_TTL_MS, loadContestProblems } from "@/lib/cache/contest";

const route: ContestRoute = {
    platform: "atcoder",
    id: "abc300",
    url: "https://atcoder.jp/contests/abc300",
};

const contest: ContestInfo = {
    url: route.url,
    name: "AtCoder Beginner Contest 300",
    problems: [
        {
            label: "A",
            title: "N-choice question",
            url: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
        },
        {
            label: "B",
            title: "Same Map in the RPG World",
            url: "https://atcoder.jp/contests/abc300/tasks/abc300_b",
        },
    ],
};

const oldContest: ContestInfo = {
    url: route.url,
    name: "AtCoder Beginner Contest 300",
    problems: [
        {
            label: "A",
            title: "Old A",
            url: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
        },
    ],
};

const roots: string[] = [];
const originalCwd = process.cwd();

async function makeRoot(prefix = "neoj-contest-cache-"): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), prefix));
    roots.push(root);
    return root;
}

async function writeCache(
    cacheDirectory: string,
    fetchedAt: number,
    payload: ContestInfo,
    target: ContestRoute = route,
): Promise<void> {
    const path = contestCachePath(target, cacheDirectory);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify({ version: 1, fetchedAt, contest: payload }));
}

async function createProject(): Promise<void> {
    const root = await makeRoot("neoj-contest-cache-project-");
    await writeFile(join(root, "neoj.toml"), "");
    process.chdir(root);
}

afterEach(async () => {
    process.chdir(originalCwd);
    await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
    roots.length = 0;
});

describe("contestCachePath", () => {
    it("stores one file per platform and contest", () => {
        const root = join(tmpdir(), "neoj-cache-root");
        expect(contestCachePath(route, root)).toBe(
            join(root, "contests", "atcoder", "contest-abc300.json"),
        );
        expect(contestCachePath({ platform: "codeforces", id: "1842" }, root)).toBe(
            join(root, "contests", "codeforces", "contest-1842.json"),
        );
        expect(contestCachePath({ platform: "atcoder-problems", id: "abc.def" }, root)).toBe(
            join(root, "contests", "atcoder-problems", "contest-abc%2Edef.json"),
        );
    });

    it("keeps an ID with path separators inside the cache directory", () => {
        const root = join(tmpdir(), "neoj-cache-root");
        const path = contestCachePath({ platform: "mofe", id: "../escape" }, root);
        expect(path.startsWith(join(root, "contests", "mofe") + sep)).toBe(true);
        const name = path.slice(dirname(path).length + 1);
        expect(name).not.toContain("/");
        expect(name).not.toContain("\\");
        expect(name.slice(0, -".json".length)).not.toBe("..");
    });
});

describe("loadContestProblems", () => {
    it("fetches once and reuses the cache within the TTL", async () => {
        const root = await makeRoot();
        let calls = 0;
        const fetchContest = async (): Promise<ContestInfo> => {
            calls++;
            return contest;
        };

        const first = await loadContestProblems(route, fetchContest, {
            cacheDirectory: root,
            now: () => 1_000_000,
        });
        const second = await loadContestProblems(route, fetchContest, {
            cacheDirectory: root,
            now: () => 1_000_000 + CONTEST_CACHE_TTL_MS - 1,
        });

        expect(first).toEqual(contest);
        expect(second).toEqual(contest);
        expect(calls).toBe(1);

        const directory = dirname(contestCachePath(route, root));
        expect(await readdir(directory)).toEqual(["contest-abc300.json"]);
    });

    it("refreshes an expired cache and replaces the file", async () => {
        const root = await makeRoot();
        await writeCache(root, 0, oldContest);

        let calls = 0;
        const refreshed = await loadContestProblems(
            route,
            async () => {
                calls++;
                return contest;
            },
            { cacheDirectory: root, ttlMs: 1000, now: () => 2000 },
        );

        expect(refreshed).toEqual(contest);
        expect(calls).toBe(1);

        const cached = await loadContestProblems(
            route,
            async () => {
                calls++;
                return contest;
            },
            { cacheDirectory: root, ttlMs: 1000, now: () => 2000 },
        );
        expect(cached).toEqual(contest);
        expect(calls).toBe(1);
    });

    it("fetches again with refresh even when the cache is fresh", async () => {
        const root = await makeRoot();
        await writeCache(root, 1_000_000, oldContest);

        let calls = 0;
        const refreshed = await loadContestProblems(
            route,
            async () => {
                calls++;
                return contest;
            },
            { cacheDirectory: root, now: () => 1_000_001, refresh: true },
        );

        expect(refreshed).toEqual(contest);
        expect(calls).toBe(1);

        const reused = await loadContestProblems(
            route,
            async () => {
                calls++;
                return oldContest;
            },
            { cacheDirectory: root, now: () => 1_000_002 },
        );
        expect(reused).toEqual(contest);
        expect(calls).toBe(1);
    });

    it("falls back to a stale cache when the refresh fails", async () => {
        const root = await makeRoot();
        await writeCache(root, 0, contest);

        const warnings: string[] = [];
        const result = await loadContestProblems(
            route,
            async () => {
                throw new Error("network down");
            },
            {
                cacheDirectory: root,
                ttlMs: 1000,
                now: () => 2000,
                onWarning: (message) => warnings.push(message),
            },
        );

        expect(result).toEqual(contest);
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain(route.url);
        expect(warnings[0]).toContain("using cached data from 1970-01-01T00:00:00.000Z");
        expect(warnings[0]).toContain("network down");
    });

    it("does not cache an empty problem list", async () => {
        const root = await makeRoot();
        const empty: ContestInfo = { url: route.url, problems: [] };

        let calls = 0;
        const fetchEmpty = async (): Promise<ContestInfo> => {
            calls++;
            return empty;
        };

        const first = await loadContestProblems(route, fetchEmpty, {
            cacheDirectory: root,
            now: () => 1_000_000,
        });
        const second = await loadContestProblems(route, fetchEmpty, {
            cacheDirectory: root,
            now: () => 1_000_001,
        });

        expect(first).toEqual(empty);
        expect(second).toEqual(empty);
        expect(calls).toBe(2);
        expect(await Bun.file(contestCachePath(route, root)).exists()).toBe(false);
    });

    it("keeps a cached list when a later fetch returns an empty list", async () => {
        const root = await makeRoot();
        await writeCache(root, 0, contest);

        const empty: ContestInfo = { url: route.url, problems: [] };
        const result = await loadContestProblems(route, async () => empty, {
            cacheDirectory: root,
            ttlMs: 1000,
            now: () => 2000,
        });

        expect(result).toEqual(empty);
        const fallback = await loadContestProblems(
            route,
            async () => {
                throw new Error("network down");
            },
            {
                cacheDirectory: root,
                ttlMs: 1000,
                now: () => 2001,
                onWarning: () => undefined,
            },
        );
        expect(fallback).toEqual(contest);
    });

    it("ignores a cache with an empty problem list", async () => {
        const root = await makeRoot();
        await writeCache(root, 1_000_000, { url: route.url, problems: [] });

        let calls = 0;
        const result = await loadContestProblems(
            route,
            async () => {
                calls++;
                return contest;
            },
            { cacheDirectory: root, now: () => 1_000_000 },
        );

        expect(result).toEqual(contest);
        expect(calls).toBe(1);
    });

    it("refreshes a cache whose timestamp is far in the future", async () => {
        const root = await makeRoot();
        await writeCache(root, 1_000_000, oldContest);

        let calls = 0;
        const result = await loadContestProblems(
            route,
            async () => {
                calls++;
                return contest;
            },
            { cacheDirectory: root, now: () => 1000 },
        );

        expect(result).toEqual(contest);
        expect(calls).toBe(1);
    });

    it("ignores a corrupt cache and downloads again", async () => {
        const root = await makeRoot();
        const path = contestCachePath(route, root);
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, "not json");

        let calls = 0;
        const result = await loadContestProblems(
            route,
            async () => {
                calls++;
                return contest;
            },
            { cacheDirectory: root, onWarning: () => undefined },
        );

        expect(result).toEqual(contest);
        expect(calls).toBe(1);
    });

    it("does not hide a network error when there is no cache", async () => {
        const root = await makeRoot();
        await expect(
            loadContestProblems(
                route,
                async () => {
                    throw new Error("network down");
                },
                { cacheDirectory: root },
            ),
        ).rejects.toThrow("network down");
    });

    it("returns the contest when the cache cannot be written", async () => {
        const root = await makeRoot();
        const notADirectory = join(root, "cache-file");
        await writeFile(notADirectory, "");

        const warnings: string[] = [];
        const result = await loadContestProblems(route, async () => contest, {
            cacheDirectory: notADirectory,
            onWarning: (message) => warnings.push(message),
        });

        expect(result).toEqual(contest);
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain("Could not cache the contest problem list for");
    });
});

describe("runContest with the contest cache", () => {
    it("reuses the cached list and refetches with refresh", async () => {
        await createProject();
        const root = await makeRoot();
        const cache = { cacheDirectory: root, now: () => 1_000_000 };
        let calls = 0;
        const downloaded: string[] = [];
        const fetchContest = async (): Promise<ContestInfo> => {
            calls++;
            return contest;
        };
        const download = async (url: string): Promise<void> => {
            downloaded.push(url);
        };

        for (const refresh of [undefined, undefined, true]) {
            await runContest({
                url: route.url,
                problem: "A",
                fetchContest,
                cache,
                ...(refresh === undefined ? {} : { refresh }),
                download,
                isInteractive: false,
            });
        }

        expect(calls).toBe(2);
        expect(downloaded).toEqual([
            "https://atcoder.jp/contests/abc300/tasks/abc300_a",
            "https://atcoder.jp/contests/abc300/tasks/abc300_a",
            "https://atcoder.jp/contests/abc300/tasks/abc300_a",
        ]);
    });
});
