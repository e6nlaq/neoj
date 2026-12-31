import { afterEach, describe, expect, it } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
    formatLanguageName,
    nameCachePath,
    problemNameKey,
    readLanguageNames,
    readProblemTitles,
    rememberLanguageNames,
    rememberProblemTitles,
} from "@/lib/cache/names";

let cacheDirectory: string | undefined;

afterEach(async () => {
    if (cacheDirectory !== undefined) {
        await rm(cacheDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
        cacheDirectory = undefined;
    }
});

async function createCacheDirectory(): Promise<string> {
    cacheDirectory = await mkdtemp(join(tmpdir(), "neoj-names-cache-"));
    return cacheDirectory;
}

describe("name cache", () => {
    it("remembers problem titles per platform with normalized URLs", async () => {
        const directory = await createCacheDirectory();
        await rememberProblemTitles(
            "atcoder",
            {
                "https://atcoder.jp/contests/abc001/tasks/abc001_1/": " Sample Problem ",
                "https://atcoder.jp/contests/abc001/tasks/abc001_2": "",
            },
            { cacheDirectory: directory },
        );
        await rememberProblemTitles(
            "yukicoder",
            { "https://yukicoder.me/problems/no/480": "No.480 合計" },
            { cacheDirectory: directory },
        );
        await rememberProblemTitles(
            "atcoder",
            { "https://atcoder.jp/contests/abc001/tasks/abc001_1": "Sample Problem" },
            { cacheDirectory: directory },
        );

        expect(await readProblemTitles("atcoder", { cacheDirectory: directory })).toEqual({
            "https://atcoder.jp/contests/abc001/tasks/abc001_1": "Sample Problem",
        });
        expect(await readProblemTitles("yukicoder", { cacheDirectory: directory })).toEqual({
            "https://yukicoder.me/problems/no/480": "No.480 合計",
        });
        expect(await readProblemTitles("mofe", { cacheDirectory: directory })).toEqual({});
        expect(problemNameKey(" https://example.com/a/ ")).toBe("https://example.com/a");
    });

    it("remembers language display names and formats them like neoj languages", async () => {
        const directory = await createCacheDirectory();
        await rememberLanguageNames(
            "yukicoder",
            {
                "5001": { name: " C++ ", detail: "17" },
                "5002": { name: "Python", detail: "  " },
                "": { name: "Empty", detail: "1" },
            },
            { cacheDirectory: directory },
        );

        expect(await readLanguageNames("yukicoder", { cacheDirectory: directory })).toEqual({
            "5001": { name: "C++", detail: "17" },
            "5002": { name: "Python" },
        });
        expect(formatLanguageName({ name: "C++", detail: "17" })).toBe("C++ (17)");
        expect(formatLanguageName({ name: "Python" })).toBe("Python");
        expect(formatLanguageName({ name: "Python", detail: "" })).toBe("Python");
    });

    it("ignores corrupt cache files and rebuilds them on the next write", async () => {
        const directory = await createCacheDirectory();
        await writeFile(nameCachePath(directory), "{not json");

        expect(await readProblemTitles("atcoder", { cacheDirectory: directory })).toEqual({});
        expect(await readLanguageNames("atcoder", { cacheDirectory: directory })).toEqual({});

        await rememberProblemTitles(
            "atcoder",
            { "https://atcoder.jp/contests/abc001/tasks/abc001_1": "Sample" },
            { cacheDirectory: directory },
        );
        expect(await readProblemTitles("atcoder", { cacheDirectory: directory })).toEqual({
            "https://atcoder.jp/contests/abc001/tasks/abc001_1": "Sample",
        });
    });

    it("ignores unexpected entries in a partially malformed cache", async () => {
        const directory = await createCacheDirectory();
        await writeFile(
            nameCachePath(directory),
            `${JSON.stringify({
                version: 1,
                problems: {
                    atcoder: {
                        "https://atcoder.jp/contests/abc001/tasks/abc001_1": "Sample",
                        "https://atcoder.jp/contests/abc001/tasks/abc001_2": 42,
                    },
                    mofe: "broken",
                },
                languages: {
                    yukicoder: {
                        "5001": { name: "C++", detail: 17 },
                        "5002": { name: "Python" },
                        "5003": "broken",
                    },
                },
            })}\n`,
        );

        expect(await readProblemTitles("atcoder", { cacheDirectory: directory })).toEqual({
            "https://atcoder.jp/contests/abc001/tasks/abc001_1": "Sample",
        });
        expect(await readProblemTitles("mofe", { cacheDirectory: directory })).toEqual({});
        expect(await readLanguageNames("yukicoder", { cacheDirectory: directory })).toEqual({
            "5001": { name: "C++" },
            "5002": { name: "Python" },
        });
    });
});
