import { afterEach, describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AtCoderProblem } from "@neoj/api/atcoder";

import {
    describeNoProblemUrl,
    getProblemKey,
    noRecordedProblemMessage,
    normalizeProblemTitle,
    parseBlankWorkspaceArgument,
    parseProblemMetadata,
    readBlankWorkspaceId,
    readProblemMetadata,
    saveProblemMetadata,
} from "@/lib/project/problem-metadata";

let testRoot: string | undefined;

afterEach(async () => {
    if (testRoot !== undefined) {
        await rm(testRoot, { recursive: true, force: true });
        testRoot = undefined;
    }
});

async function createProject(): Promise<string> {
    testRoot = await mkdtemp(join(tmpdir(), "neoj-problem-metadata-test-"));
    return testRoot;
}

function createProblem(): Pick<AtCoderProblem, "url" | "startTime" | "endTime"> {
    return {
        url: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
        startTime: Temporal.Instant.from("2026-10-30T00:00:00Z"),
        endTime: Temporal.Instant.from("2026-10-30T01:00:00Z"),
    };
}

describe("saveProblemMetadata", () => {
    it("creates the metadata directory and writes the problem URL and contest range", async () => {
        const projectRoot = await createProject();

        await saveProblemMetadata(projectRoot, createProblem());

        await expect(Bun.file(join(projectRoot, ".neoj", "problem.json")).json()).resolves.toEqual({
            url: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
            contestrange: {
                start: "2026-10-30T00:00:00Z",
                end: "2026-10-30T01:00:00Z",
            },
        });
        await expect(readdir(join(projectRoot, ".neoj"))).resolves.toEqual(["problem.json"]);
    });

    it("writes and reads back the problem key when the problem provides one", async () => {
        const projectRoot = await createProject();

        await saveProblemMetadata(projectRoot, {
            url: "https://www.share-oj.net/contests/6hxOlRWKFEHO8PdlMXxVPN/A",
            key: { platform: "shareoj", slug: "7f4a5126a79a47a0a5234f476156ba7e" },
        });

        await expect(Bun.file(join(projectRoot, ".neoj", "problem.json")).json()).resolves.toEqual({
            url: "https://www.share-oj.net/contests/6hxOlRWKFEHO8PdlMXxVPN/A",
            key: { platform: "shareoj", slug: "7f4a5126a79a47a0a5234f476156ba7e" },
        });
        await expect(readProblemMetadata(projectRoot)).resolves.toEqual({
            url: "https://www.share-oj.net/contests/6hxOlRWKFEHO8PdlMXxVPN/A",
            key: { platform: "shareoj", slug: "7f4a5126a79a47a0a5234f476156ba7e" },
        });
    });

    it("rejects a malformed problem key", () => {
        expect(() =>
            parseProblemMetadata({ url: "https://x.example.com/p", key: {} }, "problem.json"),
        ).toThrow(/invalid key/u);
        expect(() =>
            parseProblemMetadata(
                { url: "https://x.example.com/p", key: { platform: "shareoj" } },
                "problem.json",
            ),
        ).toThrow(/invalid key/u);
    });

    it("omits the contest window when the problem does not provide one", async () => {
        const projectRoot = await createProject();

        await saveProblemMetadata(projectRoot, {
            url: "https://yukicoder.me/problems/no/480",
        });

        await expect(Bun.file(join(projectRoot, ".neoj", "problem.json")).json()).resolves.toEqual({
            url: "https://yukicoder.me/problems/no/480",
        });
    });

    it("writes and reads a canonical contest URL", async () => {
        const projectRoot = await createProject();

        await saveProblemMetadata(projectRoot, {
            url: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
            contestUrl: "https://atcoder.jp/contests/abc300/tasks",
        });

        await expect(Bun.file(join(projectRoot, ".neoj", "problem.json")).json()).resolves.toEqual({
            url: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
            contestUrl: "https://atcoder.jp/contests/abc300",
        });
        await expect(readProblemMetadata(projectRoot)).resolves.toEqual({
            url: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
            contestUrl: "https://atcoder.jp/contests/abc300",
        });
    });

    it("clears a recorded contest URL on a direct download", async () => {
        const projectRoot = await createProject();
        await saveProblemMetadata(projectRoot, {
            url: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
            contestUrl: "https://atcoder.jp/contests/abc300",
        });

        await saveProblemMetadata(projectRoot, createProblem());

        await expect(readProblemMetadata(projectRoot)).resolves.not.toHaveProperty("contestUrl");
    });

    it("rejects a contest URL that is not a supported contest page", async () => {
        const projectRoot = await createProject();

        await expect(
            saveProblemMetadata(projectRoot, {
                url: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
                contestUrl: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
            }),
        ).rejects.toThrow("Invalid contest URL");
    });

    it("rejects a contest URL in a blank workspace", async () => {
        const projectRoot = await createProject();

        await expect(
            saveProblemMetadata(projectRoot, {
                key: { platform: "blank", slug: "scratch" },
                contestUrl: "https://atcoder.jp/contests/abc300",
            }),
        ).rejects.toThrow("A blank workspace cannot record a contest URL.");
    });

    it("rejects a partial contest window", async () => {
        const projectRoot = await createProject();

        await expect(
            saveProblemMetadata(projectRoot, {
                url: "https://yukicoder.me/problems/no/480",
                startTime: Temporal.Instant.from("2026-10-30T00:00:00Z"),
            }),
        ).rejects.toThrow("Problem contest range requires both a start and an end time.");
    });

    it("overwrites problem metadata while preserving other files in .neoj", async () => {
        const projectRoot = await createProject();
        const metadataDirectory = join(projectRoot, ".neoj");
        await mkdir(metadataDirectory);
        await Bun.write(join(metadataDirectory, "other.json"), '{"keep":true}');
        await Bun.write(join(metadataDirectory, "problem.json"), '{"old":true}');

        await saveProblemMetadata(projectRoot, createProblem());

        await expect(
            Bun.file(join(metadataDirectory, "problem.json")).json(),
        ).resolves.toMatchObject({ url: createProblem().url });
        await expect(Bun.file(join(metadataDirectory, "other.json")).text()).resolves.toBe(
            '{"keep":true}',
        );
        await expect(readdir(metadataDirectory).then((entries) => entries.sort())).resolves.toEqual(
            ["other.json", "problem.json"],
        );
    });

    it("rejects a non-directory .neoj path without replacing it", async () => {
        const projectRoot = await createProject();
        const metadataPath = join(projectRoot, ".neoj");
        await Bun.write(metadataPath, "keep");

        await expect(saveProblemMetadata(projectRoot, createProblem())).rejects.toThrow(
            "is not a directory",
        );
        await expect(Bun.file(metadataPath).text()).resolves.toBe("keep");
    });

    it("rejects a non-file problem.json path without replacing it", async () => {
        const projectRoot = await createProject();
        const metadataDirectory = join(projectRoot, ".neoj");
        await mkdir(join(metadataDirectory, "problem.json"), { recursive: true });

        await expect(saveProblemMetadata(projectRoot, createProblem())).rejects.toThrow(
            "is not a regular file",
        );
    });

    it("writes and reads the time and memory limits", async () => {
        const projectRoot = await createProject();

        await saveProblemMetadata(projectRoot, {
            url: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
            timeLimitSeconds: 2,
            memoryLimitMiB: 1024,
        });

        await expect(Bun.file(join(projectRoot, ".neoj", "problem.json")).json()).resolves.toEqual({
            url: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
            timeLimitSeconds: 2,
            memoryLimitMiB: 1024,
        });
        await expect(readProblemMetadata(projectRoot)).resolves.toEqual({
            url: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
            timeLimitSeconds: 2,
            memoryLimitMiB: 1024,
        });
    });

    it("omits limits that are undefined", async () => {
        const projectRoot = await createProject();

        await saveProblemMetadata(projectRoot, {
            url: "https://yukicoder.me/problems/no/480",
            timeLimitSeconds: undefined,
            memoryLimitMiB: undefined,
        });

        await expect(Bun.file(join(projectRoot, ".neoj", "problem.json")).json()).resolves.toEqual({
            url: "https://yukicoder.me/problems/no/480",
        });
    });

    it("rejects invalid limits when saving or parsing", async () => {
        const projectRoot = await createProject();
        for (const timeLimitSeconds of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
            await expect(
                saveProblemMetadata(projectRoot, {
                    url: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
                    timeLimitSeconds,
                }),
            ).rejects.toThrow("Invalid time limit");
        }
        for (const memoryLimitMiB of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
            await expect(
                saveProblemMetadata(projectRoot, {
                    url: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
                    memoryLimitMiB,
                }),
            ).rejects.toThrow("Invalid memory limit");
        }

        expect(() =>
            parseProblemMetadata(
                {
                    url: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
                    timeLimitSeconds: "2",
                },
                "problem.json",
            ),
        ).toThrow("invalid time limit");
        expect(() =>
            parseProblemMetadata(
                {
                    url: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
                    memoryLimitMiB: 0,
                },
                "problem.json",
            ),
        ).toThrow("invalid memory limit");
    });

    it("rejects limits in a blank workspace", async () => {
        const projectRoot = await createProject();
        expect(() =>
            parseProblemMetadata(
                { key: { platform: "blank", slug: "scratch" }, timeLimitSeconds: 2 },
                "problem.json",
            ),
        ).toThrow("cannot record a time limit without a problem URL");
        expect(() =>
            parseProblemMetadata(
                { key: { platform: "blank", slug: "scratch" }, memoryLimitMiB: 1024 },
                "problem.json",
            ),
        ).toThrow("cannot record a memory limit without a problem URL");
        await expect(
            saveProblemMetadata(projectRoot, {
                key: { platform: "blank", slug: "scratch" },
                timeLimitSeconds: 2,
            }),
        ).rejects.toThrow("A blank workspace cannot record a time limit.");
        await expect(
            saveProblemMetadata(projectRoot, {
                key: { platform: "blank", slug: "scratch" },
                memoryLimitMiB: 1024,
            }),
        ).rejects.toThrow("A blank workspace cannot record a memory limit.");
    });
});

describe("readBlankWorkspaceId", () => {
    it("returns the id of a recorded blank workspace", () => {
        expect(readBlankWorkspaceId({ key: { platform: "blank", slug: "scratch" } })).toBe(
            "scratch",
        );
        expect(readBlankWorkspaceId({ key: { platform: "blank", slug: "default" } })).toBe(
            "default",
        );
    });

    it("returns undefined without a blank workspace", () => {
        expect(readBlankWorkspaceId(undefined)).toBeUndefined();
        expect(
            readBlankWorkspaceId({ url: "https://atcoder.jp/contests/abc300/tasks/abc300_a" }),
        ).toBeUndefined();
    });
});

describe("contest URL metadata", () => {
    it("canonicalizes a contest URL read from disk", () => {
        expect(
            parseProblemMetadata(
                {
                    url: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
                    contestUrl: "https://atcoder.jp/contests/abc300/tasks",
                },
                "problem.json",
            ),
        ).toEqual({
            url: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
            contestUrl: "https://atcoder.jp/contests/abc300",
        });
    });

    it("rejects a contest URL without a problem URL", () => {
        expect(() =>
            parseProblemMetadata(
                {
                    key: { platform: "blank", slug: "scratch" },
                    contestUrl: "https://atcoder.jp/contests/abc300",
                },
                "problem.json",
            ),
        ).toThrow("cannot record a contest URL without a problem URL");
    });

    it("rejects an empty or non-string contest URL", () => {
        for (const contestUrl of ["", 1, null]) {
            expect(() =>
                parseProblemMetadata(
                    {
                        url: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
                        contestUrl,
                    },
                    "problem.json",
                ),
            ).toThrow("must contain a contest URL");
        }
    });
});

describe("blank workspaces", () => {
    it("parses blank/<id> into a blank problem key", () => {
        expect(parseBlankWorkspaceArgument("blank/scratch")).toEqual({
            platform: "blank",
            slug: "scratch",
        });
        expect(parseBlankWorkspaceArgument("blank/abc.def_ghi-1")).toEqual({
            platform: "blank",
            slug: "abc.def_ghi-1",
        });
    });

    it("rejects an id the stash layout cannot store", () => {
        for (const value of ["blank/", "blank/foo/bar", "blank/あ", "blank/-leading"]) {
            expect(() => parseBlankWorkspaceArgument(value)).toThrow("Invalid blank workspace id");
        }
    });

    it("writes and reads back a blank key without a URL", async () => {
        const projectRoot = await createProject();

        await saveProblemMetadata(projectRoot, {
            key: { platform: "blank", slug: "scratch" },
        });

        await expect(Bun.file(join(projectRoot, ".neoj", "problem.json")).json()).resolves.toEqual({
            key: { platform: "blank", slug: "scratch" },
        });
        await expect(readProblemMetadata(projectRoot)).resolves.toEqual({
            key: { platform: "blank", slug: "scratch" },
        });
    });

    it("requires a URL for a key from a real platform", async () => {
        const projectRoot = await createProject();

        await expect(
            saveProblemMetadata(projectRoot, {
                key: { platform: "atcoder", slug: "abc300_a" },
            }),
        ).rejects.toThrow("requires a URL");
        expect(() =>
            parseProblemMetadata(
                { key: { platform: "atcoder", slug: "abc300_a" } },
                "problem.json",
            ),
        ).toThrow("must contain a problem URL");
    });

    it("rejects a contest range without a URL", () => {
        expect(() =>
            parseProblemMetadata(
                {
                    key: { platform: "blank", slug: "scratch" },
                    contestrange: { start: "2026-01-01T00:00:00Z", end: "2026-01-01T01:00:00Z" },
                },
                "problem.json",
            ),
        ).toThrow("cannot record a contest range without a problem URL");
    });

    it("returns the recorded key or derives one from the URL", () => {
        expect(getProblemKey({ key: { platform: "blank", slug: "scratch" } })).toEqual({
            platform: "blank",
            slug: "scratch",
        });
        expect(getProblemKey(createProblem())).toEqual({
            platform: "atcoder",
            slug: "abc300_a",
        });
        expect(() => getProblemKey({})).toThrow("neither a URL nor a key");
    });

    it("explains that a blank workspace has no problem URL", () => {
        expect(describeNoProblemUrl({ key: { platform: "blank", slug: "scratch" } })).toBe(
            '"blank/scratch" is a blank workspace with no problem URL. Run "neoj download <url>" to work on a problem.',
        );
        expect(describeNoProblemUrl(createProblem())).toBe(noRecordedProblemMessage);
    });
});
describe("problem title and contest name metadata", () => {
    it("normalizes the platform suffix and records the contest name", async () => {
        const projectRoot = await createProject();

        await saveProblemMetadata(projectRoot, {
            url: "https://yukicoder.me/problems/no/480",
            title: " No.480 合計 - yukicoder ",
            contestUrl: "https://yukicoder.me/contests/253",
            contestName: "yukicoder contest 253",
        });

        await expect(Bun.file(join(projectRoot, ".neoj", "problem.json")).json()).resolves.toEqual({
            url: "https://yukicoder.me/problems/no/480",
            title: "No.480 合計",
            contestUrl: "https://yukicoder.me/contests/253",
            contestName: "yukicoder contest 253",
        });
    });

    it("strips only the platform suffix", () => {
        expect(normalizeProblemTitle("A - N-choice question")).toBe("A - N-choice question");
        expect(normalizeProblemTitle("No.480 合計 - yukicoder")).toBe("No.480 合計");
        expect(normalizeProblemTitle("Tasks - AtCoder")).toBe("Tasks");
    });

    it("rejects a title without a problem URL", () => {
        expect(() =>
            parseProblemMetadata(
                { key: { platform: "blank", slug: "scratch" }, title: "Two Sum" },
                "problem.json",
            ),
        ).toThrow("cannot record a problem title without a problem URL");
    });

    it("rejects an empty or non-string title", () => {
        for (const title of ["", 1, null]) {
            expect(() =>
                parseProblemMetadata(
                    { url: "https://atcoder.jp/contests/abc300/tasks/abc300_a", title },
                    "problem.json",
                ),
            ).toThrow("must contain a problem title");
        }
    });

    it("rejects a contest name without a contest URL", () => {
        expect(() =>
            parseProblemMetadata(
                {
                    url: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
                    contestName: "AtCoder Beginner Contest 300",
                },
                "problem.json",
            ),
        ).toThrow("cannot record a contest name without a contest URL");
        expect(() =>
            parseProblemMetadata(
                {
                    url: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
                    contestUrl: "https://atcoder.jp/contests/abc300",
                    contestName: "",
                },
                "problem.json",
            ),
        ).toThrow("must contain a contest name");
    });
});
