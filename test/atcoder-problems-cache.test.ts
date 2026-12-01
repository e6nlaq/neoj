import { afterEach, describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { AtCoderProblemsProblemResource } from "@neoj/api/atcoder-problems";

import {
    atCoderProblemsCachePath,
    loadAtCoderProblemsProblems,
} from "@/lib/cache/atcoder-problems";

const problems: AtCoderProblemsProblemResource[] = [
    {
        id: "abc300_a",
        contest_id: "abc300",
        problem_index: "A",
        name: "N-choice question",
        title: "A. N-choice question",
    },
];

const roots: string[] = [];

async function makeRoot(): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), "neoj-atcoder-problems-cache-"));
    roots.push(root);
    return root;
}

async function writeCache(
    cacheDirectory: string,
    fetchedAt: number,
    entries: AtCoderProblemsProblemResource[],
): Promise<void> {
    const path = atCoderProblemsCachePath(cacheDirectory);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify({ version: 1, fetchedAt, problems: entries }));
}

afterEach(async () => {
    await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
    roots.length = 0;
});

describe("loadAtCoderProblemsProblems", () => {
    it("downloads once and reuses the cache within the TTL", async () => {
        const root = await makeRoot();
        let calls = 0;
        const fetchProblems = async (): Promise<AtCoderProblemsProblemResource[]> => {
            calls++;
            return problems;
        };

        const first = await loadAtCoderProblemsProblems({
            cacheDirectory: root,
            now: () => 1_000_000,
            fetchProblems,
        });
        const second = await loadAtCoderProblemsProblems({
            cacheDirectory: root,
            now: () => 1_000_001,
            fetchProblems,
        });

        expect(first).toEqual(problems);
        expect(second).toEqual(problems);
        expect(calls).toBe(1);

        const cacheDirectory = dirname(atCoderProblemsCachePath(root));
        expect(await readdir(cacheDirectory)).toEqual(["problems.json"]);
    });

    it("refreshes an expired cache and replaces the file", async () => {
        const root = await makeRoot();
        await writeCache(root, 0, [
            {
                id: "abc001_a",
                contest_id: "abc001",
                problem_index: "A",
                name: "Old",
                title: "A. Old",
            },
        ]);

        let calls = 0;
        const refreshed = await loadAtCoderProblemsProblems({
            cacheDirectory: root,
            ttlMs: 1000,
            now: () => 2000,
            fetchProblems: async () => {
                calls++;
                return problems;
            },
        });

        expect(refreshed).toEqual(problems);
        expect(calls).toBe(1);

        const cached = await loadAtCoderProblemsProblems({
            cacheDirectory: root,
            ttlMs: 1000,
            now: () => 2000,
            fetchProblems: async () => {
                calls++;
                return problems;
            },
        });
        expect(cached).toEqual(problems);
        expect(calls).toBe(1);
    });

    it("falls back to a stale cache when the refresh fails", async () => {
        const root = await makeRoot();
        await writeCache(root, 0, problems);

        const warnings: string[] = [];
        const result = await loadAtCoderProblemsProblems({
            cacheDirectory: root,
            ttlMs: 1000,
            now: () => 2000,
            fetchProblems: async () => {
                throw new Error("network down");
            },
            onWarning: (message) => warnings.push(message),
        });

        expect(result).toEqual(problems);
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain("using cached data from 1970-01-01T00:00:00.000Z");
        expect(warnings[0]).toContain("network down");
    });

    it("refreshes a cache whose timestamp is far in the future", async () => {
        const root = await makeRoot();
        await writeCache(root, 1_000_000, [
            {
                id: "abc001_a",
                contest_id: "abc001",
                problem_index: "A",
                name: "Old",
                title: "A. Old",
            },
        ]);

        let calls = 0;
        const result = await loadAtCoderProblemsProblems({
            cacheDirectory: root,
            now: () => 1000,
            fetchProblems: async () => {
                calls++;
                return problems;
            },
        });

        expect(result).toEqual(problems);
        expect(calls).toBe(1);
    });

    it("ignores a corrupt cache and downloads again", async () => {
        const root = await makeRoot();
        const path = atCoderProblemsCachePath(root);
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, "not json");

        let calls = 0;
        const result = await loadAtCoderProblemsProblems({
            cacheDirectory: root,
            fetchProblems: async () => {
                calls++;
                return problems;
            },
            onWarning: () => undefined,
        });

        expect(result).toEqual(problems);
        expect(calls).toBe(1);
    });

    it("does not hide a network error when there is no cache", async () => {
        const root = await makeRoot();
        await expect(
            loadAtCoderProblemsProblems({
                cacheDirectory: root,
                fetchProblems: async () => {
                    throw new Error("network down");
                },
            }),
        ).rejects.toThrow("network down");
    });

    it("returns the catalog when the cache cannot be written", async () => {
        const root = await makeRoot();
        const notADirectory = join(root, "cache-file");
        await writeFile(notADirectory, "");

        const warnings: string[] = [];
        const result = await loadAtCoderProblemsProblems({
            cacheDirectory: notADirectory,
            fetchProblems: async () => problems,
            onWarning: (message) => warnings.push(message),
        });

        expect(result).toEqual(problems);
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain("Could not cache the AtCoder Problems problem list.");
    });
});
