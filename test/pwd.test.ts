import { afterEach, describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import type { ContestInfo } from "@neoj/api/contest";

import { formatPwd, readPwd } from "@/feature/pwd";

const atCoderProblemUrl = "https://atcoder.jp/contests/abc300/tasks/abc300_a";
const atCoderContestUrl = "https://atcoder.jp/contests/abc300";
const yukicoderProblemUrl = "https://yukicoder.me/problems/no/480";
const yukicoderContestUrl = "https://yukicoder.me/contests/253";
const aojProblemUrl = "https://onlinejudge.u-aizu.ac.jp/courses/lesson/1/ALDS1/1/ALDS1_1_A";
const contestRange = { start: "2026-10-30T00:00:00Z", end: "2026-10-30T01:00:00Z" };

const atCoderContest: ContestInfo = {
    url: atCoderContestUrl,
    name: "AtCoder Beginner Contest 300",
    problems: [],
};

const roots: string[] = [];

afterEach(async () => {
    for (const root of roots.splice(0)) {
        await rm(root, { recursive: true, force: true });
    }
});

async function createProject(metadata?: unknown): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), "neoj-pwd-test-"));
    roots.push(root);
    await Bun.write(join(root, "neoj.toml"), "");
    if (metadata !== undefined) {
        await mkdir(join(root, ".neoj"));
        await Bun.write(join(root, ".neoj", "problem.json"), `${JSON.stringify(metadata)}\n`);
    }
    return root;
}

function readMetadata(root: string): Promise<unknown> {
    return Bun.file(join(root, ".neoj", "problem.json")).json();
}

function unreachable(): never {
    throw new Error("Unexpected network request.");
}

describe("readPwd", () => {
    it("prints the recorded problem and contest without a request", async () => {
        const root = await createProject({
            url: atCoderProblemUrl,
            title: "A - N-choice question",
            contestUrl: atCoderContestUrl,
            contestName: "AtCoder Beginner Contest 300",
        });

        const result = await readPwd({
            cwd: root,
            offline: true,
            fetchProblem: unreachable,
            fetchContest: unreachable,
            resolveContestUrl: unreachable,
        });

        expect(result.warnings).toEqual([]);
        expect(formatPwd(result.info)).toEqual([
            "Problem: A - N-choice question",
            `URL: ${atCoderProblemUrl}`,
            "Contest: AtCoder Beginner Contest 300",
            `Contest URL: ${atCoderContestUrl}`,
        ]);
    });

    it("fetches a missing contest name once and records it", async () => {
        const root = await createProject({
            url: atCoderProblemUrl,
            title: "A - N-choice question",
        });

        const result = await readPwd({
            cwd: root,
            fetchProblem: unreachable,
            fetchContest: async () => atCoderContest,
        });

        expect(result.warnings).toEqual([]);
        expect(formatPwd(result.info)).toEqual([
            "Problem: A - N-choice question",
            `URL: ${atCoderProblemUrl}`,
            "Contest: AtCoder Beginner Contest 300",
            `Contest URL: ${atCoderContestUrl}`,
        ]);
        expect(await readMetadata(root)).toEqual({
            url: atCoderProblemUrl,
            title: "A - N-choice question",
            contestUrl: atCoderContestUrl,
            contestName: "AtCoder Beginner Contest 300",
        });
    });

    it("fetches and normalizes a title recorded by an older download", async () => {
        const root = await createProject({ url: yukicoderProblemUrl, contestrange: contestRange });

        const result = await readPwd({
            cwd: root,
            fetchProblem: async () => ({ title: " No.480 合計 - yukicoder " }),
            resolveContestUrl: async () => yukicoderContestUrl,
            fetchContest: async () => ({
                url: yukicoderContestUrl,
                name: "yukicoder contest 253",
                problems: [],
            }),
        });

        expect(result.warnings).toEqual([]);
        expect(formatPwd(result.info)).toEqual([
            "Problem: No.480 合計",
            `URL: ${yukicoderProblemUrl}`,
            "Contest: yukicoder contest 253",
            `Contest URL: ${yukicoderContestUrl}`,
        ]);
        expect(await readMetadata(root)).toEqual({
            url: yukicoderProblemUrl,
            title: "No.480 合計",
            contestUrl: yukicoderContestUrl,
            contestName: "yukicoder contest 253",
            contestrange: contestRange,
        });
    });

    it("shows only recorded values in offline mode", async () => {
        const root = await createProject({ url: atCoderProblemUrl });

        const result = await readPwd({
            cwd: root,
            offline: true,
            fetchProblem: unreachable,
            fetchContest: unreachable,
        });

        expect(result.warnings).toEqual([
            `The problem title is not recorded. Run "neoj download ${atCoderProblemUrl}" or drop --offline to record it.`,
            "The contest name is not recorded. Drop --offline to fetch it.",
        ]);
        expect(formatPwd(result.info)).toEqual([
            "Problem: (unknown)",
            `URL: ${atCoderProblemUrl}`,
            `Contest URL: ${atCoderContestUrl}`,
        ]);
    });

    it("omits the contest of a problem without a contest page", async () => {
        const root = await createProject({ url: aojProblemUrl, title: "Two Sum" });

        const result = await readPwd({ cwd: root });

        expect(result.warnings).toEqual([]);
        expect(formatPwd(result.info)).toEqual(["Problem: Two Sum", `URL: ${aojProblemUrl}`]);
    });

    it("keeps the derived contest URL when the name lookup fails", async () => {
        const root = await createProject({
            url: atCoderProblemUrl,
            title: "A - N-choice question",
        });

        const result = await readPwd({
            cwd: root,
            fetchContest: async () => {
                throw new Error("network down");
            },
        });

        expect(result.warnings).toEqual(["Could not read the contest name: network down"]);
        expect(formatPwd(result.info)).toEqual([
            "Problem: A - N-choice question",
            `URL: ${atCoderProblemUrl}`,
            `Contest URL: ${atCoderContestUrl}`,
        ]);
        expect(await readMetadata(root)).toEqual({
            url: atCoderProblemUrl,
            title: "A - N-choice question",
            contestUrl: atCoderContestUrl,
        });
    });

    it("keeps the recorded contest when only the title lookup fails", async () => {
        const root = await createProject({
            url: atCoderProblemUrl,
            contestUrl: atCoderContestUrl,
            contestName: "AtCoder Beginner Contest 300",
        });

        const result = await readPwd({
            cwd: root,
            fetchProblem: async () => {
                throw new Error("login required");
            },
        });

        expect(result.warnings).toEqual(["Could not read the problem title: login required"]);
        expect(formatPwd(result.info)).toEqual([
            "Problem: (unknown)",
            `URL: ${atCoderProblemUrl}`,
            "Contest: AtCoder Beginner Contest 300",
            `Contest URL: ${atCoderContestUrl}`,
        ]);
    });

    it("shows a blank workspace without a problem", async () => {
        const root = await createProject({ key: { platform: "blank", slug: "scratch" } });

        const result = await readPwd({ cwd: root });

        expect(result.warnings).toEqual([]);
        expect(formatPwd(result.info)).toEqual([
            `Project: ${resolve(root)}`,
            "Workspace: blank/scratch",
            "Problem: (none)",
        ]);
    });

    it("shows an initialized project with no recorded problem", async () => {
        const root = await createProject();

        const result = await readPwd({ cwd: root });

        expect(formatPwd(result.info)).toEqual([`Project: ${resolve(root)}`, "Problem: (none)"]);
    });

    it("shows an uninitialized working directory", async () => {
        const root = await createProject();
        await rm(join(root, "neoj.toml"));

        const result = await readPwd({ cwd: root });

        expect(result.info.initialized).toBe(false);
        expect(formatPwd(result.info)).toEqual([
            `Project: ${resolve(root)}`,
            "Problem: (none)",
            '(run "neoj init" to start a project)',
        ]);
    });
});
