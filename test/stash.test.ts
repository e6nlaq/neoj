import { afterEach, describe, expect, it, mock } from "bun:test";
import { lstat, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { deriveProblemKey } from "@neoj/api";

import {
    clearProblemStashes,
    createStashCommand,
    dropProblemStash,
    listProblemStashes,
    applyCurrentProblemStash,
    popCurrentProblemStash,
    saveCurrentProblemStash,
} from "@/feature/stash";
import type { Config } from "@/lib/project/config";
import { unStashableWorkspaceMessage } from "@/lib/project/problem-metadata";
import {
    applyStash,
    clearStashes,
    dropStash,
    EmptyStashError,
    findStash,
    formatStashTimestamp,
    isStashExpired,
    listStashes,
    lookupStash,
    parseStashId,
    saveStash,
    sweepExpiredStashes,
} from "@/lib/project/stash";

let testRoot: string | undefined;
const originalCwd = process.cwd();
const originalUserProfile = process.env.USERPROFILE;
const originalHome = process.env.HOME;

afterEach(async () => {
    process.chdir(originalCwd);
    for (const [name, value] of [
        ["USERPROFILE", originalUserProfile],
        ["HOME", originalHome],
    ] as const) {
        if (value === undefined) {
            delete process.env[name];
        } else {
            process.env[name] = value;
        }
    }

    if (testRoot !== undefined) {
        await rm(testRoot, { recursive: true, force: true });
        testRoot = undefined;
    }
});

async function createProject(): Promise<string> {
    testRoot = await mkdtemp(join(tmpdir(), "neoj-stash-test-"));
    return testRoot;
}

function createConfig(
    options: { sourceFolder?: string; folder?: string; include?: string[] } = {},
): Config {
    return {
        source: options.sourceFolder === undefined ? {} : { folder: options.sourceFolder },
        alias: {},
        run: { silent: false },
        login: { open_browser: true, auto_login: true },
        submit: {
            confirm: true,
            wait: 3,
            open: true,
            watch: false,
            preview_lines: 5,
            presubmit_timeout: 30,
            presubmit_output_limit: 8,
            check_limit: true,
            fallback: "clip",
            browser_timeout: 120,
        },
        testcase: { folder: options.folder ?? "test", filename: "sample-{}" },
        handmade: { filename: "handmade-{}" },
        generate: {
            gen: undefined,
            naive: undefined,
            filename: "random-{}",
            count: 1,
            timeout: 10,
            stress_timeout: 10,
            output_limit: 64,
            parallel: true,
        },
        test: {
            timeout: 10,
            memory: 1024,
            output_limit: 64,
            parallel: true,
            cache: false,
            error: 6,
            ignore_trailing_space: false,
            ignore_trailing_newline: false,
            show_stderr: "always",
            display_lines: 30,
            show_line_numbers: true,
            diff_background: "none",
        },
        languages: {},
        update: { enabled: true, interval: 259_200 },
        download: { show_sample: false },
        stash: {
            auto_stash: false,
            auto_apply: false,
            force: true,
            expire_days: 0,
            include: options.include ?? ["src/**/*", "judge/**/*", "test/**/*"],
        },
        progress: { osc: "auto" },
        template: { enable: false, exclude: [], mode: "overlay" },
    };
}

const key = { platform: "atcoder", slug: "abc300_a" };
const url = "https://atcoder.jp/contests/abc300/tasks/abc300_a";

async function writeProblemFiles(projectRoot: string): Promise<void> {
    await mkdir(join(projectRoot, "src"), { recursive: true });
    await mkdir(join(projectRoot, "test"), { recursive: true });
    await writeFile(join(projectRoot, "src", "main.cpp"), "solution");
    await writeFile(join(projectRoot, "test", "sample-1.in"), "1 2");
}

function stashDirectory(projectRoot: string, name = "default"): string {
    return join(projectRoot, ".neoj", "stash", "atcoder", "abc300_a", name);
}

describe("deriveProblemKey", () => {
    it("derives the platform and a readable slug from problem URLs", () => {
        expect(deriveProblemKey(url)).toEqual({ platform: "atcoder", slug: "abc300_a" });
        expect(deriveProblemKey(`${url}/`)).toEqual({ platform: "atcoder", slug: "abc300_a" });
        expect(deriveProblemKey("https://yukicoder.me/problems/no/480")).toEqual({
            platform: "yukicoder",
            slug: "no480",
        });
        expect(deriveProblemKey("https://yukicoder.me/problems/1480")).toEqual({
            platform: "yukicoder",
            slug: "id1480",
        });
    });

    it("rejects URLs from unsupported platforms", () => {
        expect(() => deriveProblemKey("https://example.com/problems/no/480")).toThrow(
            "Expected a problem URL from a supported platform (Aizu Online Judge, AtCoder, Codeforces, MOFE, ShareOJ, yukicoder).",
        );
    });
});

describe("saveStash", () => {
    it("saves the files matched by stash.include with metadata", async () => {
        const projectRoot = await createProject();
        await writeProblemFiles(projectRoot);
        await mkdir(join(projectRoot, "judge"), { recursive: true });
        await writeFile(join(projectRoot, "judge", "verify.cpp"), "judge");

        const result = await saveStash(
            projectRoot,
            createConfig({ sourceFolder: "src" }),
            { url, key },
            { force: true, now: new Date("2026-10-30T12:00:00Z") },
        );

        expect(result.fileCount).toBe(3);
        expect(result.replacedAt).toBeUndefined();
        await expect(
            readdir(stashDirectory(projectRoot)).then((entries) => entries.sort()),
        ).resolves.toEqual(["files", "meta.json"]);
        await expect(
            Bun.file(join(stashDirectory(projectRoot), "meta.json")).json(),
        ).resolves.toEqual({
            url,
            platform: "atcoder",
            slug: "abc300_a",
            saved_at: "2026-10-30T12:00:00.000Z",
            include: ["src/**/*", "judge/**/*", "test/**/*"],
            file_count: 3,
        });
        await expect(
            Bun.file(join(stashDirectory(projectRoot), "files", "test", "sample-1.in")).text(),
        ).resolves.toBe("1 2");
        await expect(
            Bun.file(join(stashDirectory(projectRoot), "files", "judge", "verify.cpp")).text(),
        ).resolves.toBe("judge");
    });

    it("saves only the files a custom stash.include matches", async () => {
        const projectRoot = await createProject();
        await writeProblemFiles(projectRoot);
        await mkdir(join(projectRoot, "judge"), { recursive: true });
        await writeFile(join(projectRoot, "judge", "verify.cpp"), "judge");
        await writeFile(join(projectRoot, "src", "notes.txt"), "notes");

        const result = await saveStash(
            projectRoot,
            createConfig({ sourceFolder: "src", include: ["src/*.cpp"] }),
            { url, key },
            { force: true },
        );

        expect(result.fileCount).toBe(1);
        await expect(findStash(projectRoot, key)).resolves.toMatchObject({
            meta: { include: ["src/*.cpp"], file_count: 1 },
        });
        await expect(readdir(join(stashDirectory(projectRoot), "files", "src"))).resolves.toEqual([
            "main.cpp",
        ]);
    });

    it("saves a blank workspace without a URL", async () => {
        const projectRoot = await createProject();
        await writeProblemFiles(projectRoot);
        const blankKey = { platform: "blank", slug: "scratch" };

        const result = await saveStash(
            projectRoot,
            createConfig({ sourceFolder: "src" }),
            { key: blankKey },
            { force: true, now: new Date("2026-10-30T12:00:00Z") },
        );

        expect(result.fileCount).toBe(2);
        const metaPath = join(
            projectRoot,
            ".neoj",
            "stash",
            "blank",
            "scratch",
            "default",
            "meta.json",
        );
        await expect(Bun.file(metaPath).json()).resolves.toEqual({
            platform: "blank",
            slug: "scratch",
            saved_at: "2026-10-30T12:00:00.000Z",
            include: ["src/**/*", "judge/**/*", "test/**/*"],
            file_count: 2,
        });
        await expect(findStash(projectRoot, blankKey)).resolves.toMatchObject({
            meta: { platform: "blank", slug: "scratch" },
        });
    });

    it("rejects the plain blank workspace", async () => {
        const projectRoot = await createProject();
        await writeProblemFiles(projectRoot);

        await expect(
            saveStash(
                projectRoot,
                createConfig({ sourceFolder: "src" }),
                { key: { platform: "blank", slug: "default" } },
                { force: true },
            ),
        ).rejects.toThrow(unStashableWorkspaceMessage);
        await expect(
            findStash(projectRoot, { platform: "blank", slug: "default" }),
        ).resolves.toBeUndefined();
    });

    it("refuses to replace an existing stash without force", async () => {
        const projectRoot = await createProject();
        await writeProblemFiles(projectRoot);
        const config = createConfig({ sourceFolder: "src" });
        await saveStash(projectRoot, config, { url, key }, { force: true });

        await expect(
            saveStash(projectRoot, config, { url, key }, { force: false }),
        ).rejects.toThrow('A stash for "atcoder/abc300_a" already exists');

        const replaced = await saveStash(
            projectRoot,
            config,
            { url, key },
            { force: true, now: new Date("2026-10-31T12:00:00Z") },
        );
        expect(replaced.replacedAt).toBeDefined();
        await expect(
            Bun.file(join(stashDirectory(projectRoot), "meta.json")).json(),
        ).resolves.toMatchObject({ saved_at: "2026-10-31T12:00:00.000Z" });
    });

    it("reports an empty stash when there are no files", async () => {
        const projectRoot = await createProject();
        await mkdir(join(projectRoot, "src"));
        await mkdir(join(projectRoot, "test"));

        await expect(
            saveStash(
                projectRoot,
                createConfig({ sourceFolder: "src" }),
                { url, key },
                { force: true },
            ),
        ).rejects.toBeInstanceOf(EmptyStashError);
    });

    it("rejects globs that escape the project or target metadata", async () => {
        const projectRoot = await createProject();
        await writeProblemFiles(projectRoot);

        await expect(
            saveStash(
                projectRoot,
                createConfig({ include: ["../**/*"] }),
                { url, key },
                { force: true },
            ),
        ).rejects.toThrow("must stay inside the project");
        await expect(
            saveStash(
                projectRoot,
                createConfig({ include: [join(projectRoot, "src/**/*")] }),
                { url, key },
                { force: true },
            ),
        ).rejects.toThrow("must be relative to the project root");
        await expect(
            saveStash(
                projectRoot,
                createConfig({ include: [".git/**/*"] }),
                { url, key },
                { force: true },
            ),
        ).rejects.toThrow("cannot target the Git metadata directory");
        await expect(
            saveStash(projectRoot, createConfig({ include: [] }), { url, key }, { force: true }),
        ).rejects.toThrow("must list at least one glob");
    });
    describe("applyStash", () => {
        it("restores an exact mirror and counts removed files", async () => {
            const projectRoot = await createProject();
            await writeProblemFiles(projectRoot);
            const config = createConfig({ sourceFolder: "src" });
            await saveStash(projectRoot, config, { url, key }, { force: true });

            await writeFile(join(projectRoot, "src", "main.cpp"), "edited");
            await writeFile(join(projectRoot, "src", "extra.cpp"), "extra");
            await rm(join(projectRoot, "test"), { recursive: true });
            await mkdir(join(projectRoot, "test"));
            await writeFile(join(projectRoot, "test", "stale.in"), "stale");

            const applied = await applyStash(projectRoot, config, key);

            expect(applied.written).toBe(2);
            expect(applied.removed).toBe(2);
            expect(applied.warnings).toEqual([]);
            await expect(readdir(join(projectRoot, "src"))).resolves.toEqual(["main.cpp"]);
            await expect(Bun.file(join(projectRoot, "src", "main.cpp")).text()).resolves.toBe(
                "solution",
            );
            await expect(readdir(join(projectRoot, "test"))).resolves.toEqual(["sample-1.in"]);
        });

        it("restores the saved paths and warns when stash.include changed", async () => {
            const projectRoot = await createProject();
            await writeProblemFiles(projectRoot);
            await saveStash(
                projectRoot,
                createConfig({ sourceFolder: "src" }),
                { url, key },
                { force: true },
            );
            await rm(join(projectRoot, "src"), { recursive: true });
            await rm(join(projectRoot, "test"), { recursive: true });

            const applied = await applyStash(
                projectRoot,
                createConfig({ include: ["app/**/*", "tests/**/*"] }),
                key,
            );

            expect(applied.warnings).toHaveLength(1);
            expect(applied.warnings[0]).toContain("but the current setting is");
            expect(applied.written).toBe(2);
            expect(applied.removed).toBe(0);
            await expect(Bun.file(join(projectRoot, "src", "main.cpp")).text()).resolves.toBe(
                "solution",
            );
            await expect(Bun.file(join(projectRoot, "test", "sample-1.in")).text()).resolves.toBe(
                "1 2",
            );
        });

        it("leaves files outside stash.include alone", async () => {
            const projectRoot = await createProject();
            await writeProblemFiles(projectRoot);
            await writeFile(join(projectRoot, "README.md"), "readme");
            await saveStash(
                projectRoot,
                createConfig({ sourceFolder: "src" }),
                { url, key },
                { force: true },
            );
            await writeFile(join(projectRoot, "src", "main.cpp"), "edited");

            const applied = await applyStash(
                projectRoot,
                createConfig({ sourceFolder: "src" }),
                key,
            );

            expect(applied.written).toBe(2);
            expect(applied.removed).toBe(0);
            await expect(Bun.file(join(projectRoot, "src", "main.cpp")).text()).resolves.toBe(
                "solution",
            );
            await expect(Bun.file(join(projectRoot, "README.md")).text()).resolves.toBe("readme");
        });

        it("puts every touched path back when the restore fails", async () => {
            const projectRoot = await createProject();
            await writeProblemFiles(projectRoot);
            await saveStash(
                projectRoot,
                createConfig({ sourceFolder: "src" }),
                { url, key },
                { force: true },
            );

            // A symbolic link where the stash has a directory makes the copy fail
            // after the stale sample was already deleted and "src" was restored.
            await rm(join(projectRoot, "test"), { recursive: true });
            await writeFile(join(projectRoot, "stale.txt"), "stale");
            await symlink(join(projectRoot, "stale.txt"), join(projectRoot, "test"), "file");

            await expect(
                applyStash(projectRoot, createConfig({ sourceFolder: "src" }), key),
            ).rejects.toThrow("symbolic link");
            await expect(Bun.file(join(projectRoot, "stale.txt")).text()).resolves.toBe("stale");
            await expect(
                lstat(join(projectRoot, "test")).then((stats) => stats.isSymbolicLink()),
            ).resolves.toBe(true);
            await expect(Bun.file(join(projectRoot, "src", "main.cpp")).text()).resolves.toBe(
                "solution",
            );
        });
    });

    it("rejects the plain blank workspace", async () => {
        const projectRoot = await createProject();
        await writeProblemFiles(projectRoot);

        await expect(
            applyStash(projectRoot, createConfig({ sourceFolder: "src" }), {
                platform: "blank",
                slug: "default",
            }),
        ).rejects.toThrow(unStashableWorkspaceMessage);
    });

    it("fails when the problem has no stash", async () => {
        const projectRoot = await createProject();

        await expect(
            applyStash(projectRoot, createConfig({ sourceFolder: "src" }), key),
        ).rejects.toThrow('No stash found for "atcoder/abc300_a".');
    });
});

describe("named stashes", () => {
    it("keeps multiple named stashes for the same problem independently", async () => {
        const projectRoot = await createProject();
        await writeProblemFiles(projectRoot);
        const config = createConfig({ sourceFolder: "src" });
        await saveStash(projectRoot, config, { url, key }, { force: true });

        await writeFile(join(projectRoot, "src", "main.cpp"), "dp");
        await saveStash(projectRoot, config, { url, key, name: "dp" }, { force: true });
        await writeFile(join(projectRoot, "src", "main.cpp"), "brute");
        await saveStash(projectRoot, config, { url, key, name: "brute" }, { force: true });

        await expect(
            listStashes(projectRoot).then((entries) =>
                entries.map((entry) => `${entry.key.platform}/${entry.key.slug}/${entry.name}`),
            ),
        ).resolves.toEqual([
            "atcoder/abc300_a/default",
            "atcoder/abc300_a/brute",
            "atcoder/abc300_a/dp",
        ]);

        await writeFile(join(projectRoot, "src", "main.cpp"), "current");
        await applyStash(projectRoot, config, key, { name: "dp" });
        await expect(Bun.file(join(projectRoot, "src", "main.cpp")).text()).resolves.toBe("dp");
        await applyStash(projectRoot, config, key);
        await expect(Bun.file(join(projectRoot, "src", "main.cpp")).text()).resolves.toBe(
            "solution",
        );

        await expect(dropStash(projectRoot, key, "dp")).resolves.toBe(true);
        await expect(dropStash(projectRoot, key, "dp")).resolves.toBe(false);
        await expect(
            listStashes(projectRoot).then((entries) => entries.map((entry) => entry.name)),
        ).resolves.toEqual(["default", "brute"]);
    });

    it("requires force only when the same name already exists", async () => {
        const projectRoot = await createProject();
        await writeProblemFiles(projectRoot);
        const config = createConfig({ sourceFolder: "src" });
        await saveStash(projectRoot, config, { url, key }, { force: true });
        await saveStash(projectRoot, config, { url, key, name: "dp" }, { force: true });

        await expect(
            saveStash(projectRoot, config, { url, key }, { force: false }),
        ).rejects.toThrow('A stash for "atcoder/abc300_a" already exists');
        await expect(
            saveStash(projectRoot, config, { url, key, name: "dp" }, { force: false }),
        ).rejects.toThrow('A stash for "atcoder/abc300_a/dp" already exists');
        await expect(
            saveStash(projectRoot, config, { url, key, name: "brute" }, { force: false }),
        ).resolves.toMatchObject({ name: "brute", replacedAt: undefined });
    });

    it("reads a legacy stash as the default stash and migrates it when saving a named one", async () => {
        const projectRoot = await createProject();
        await writeProblemFiles(projectRoot);
        const legacyDirectory = join(projectRoot, ".neoj", "stash", "atcoder", "abc300_a");
        await mkdir(join(legacyDirectory, "files", "src"), { recursive: true });
        await writeFile(
            join(legacyDirectory, "meta.json"),
            `${JSON.stringify(
                {
                    url,
                    platform: key.platform,
                    slug: key.slug,
                    saved_at: "2026-10-30T12:00:00.000Z",
                    include: ["src/**/*", "judge/**/*", "test/**/*"],
                    file_count: 1,
                },
                null,
                2,
            )}\n`,
        );
        await writeFile(join(legacyDirectory, "files", "src", "main.cpp"), "legacy");
        const config = createConfig({ sourceFolder: "src" });

        await expect(findStash(projectRoot, key)).resolves.toMatchObject({
            name: "default",
            legacy: true,
        });
        await writeFile(join(projectRoot, "src", "main.cpp"), "current");
        await applyStash(projectRoot, config, key);
        await expect(Bun.file(join(projectRoot, "src", "main.cpp")).text()).resolves.toBe("legacy");

        await writeFile(join(projectRoot, "src", "main.cpp"), "dp");
        await saveStash(projectRoot, config, { url, key, name: "dp" }, { force: true });

        await expect(lstat(join(legacyDirectory, "meta.json"))).rejects.toMatchObject({
            code: "ENOENT",
        });
        await expect(
            Bun.file(join(stashDirectory(projectRoot, "default"), "meta.json")).json(),
        ).resolves.toMatchObject({ saved_at: "2026-10-30T12:00:00.000Z" });

        await writeFile(join(projectRoot, "src", "main.cpp"), "current");
        await applyStash(projectRoot, config, key);
        await expect(Bun.file(join(projectRoot, "src", "main.cpp")).text()).resolves.toBe("legacy");
        await applyStash(projectRoot, config, key, { name: "dp" });
        await expect(Bun.file(join(projectRoot, "src", "main.cpp")).text()).resolves.toBe("dp");
    });

    it("rejects an invalid or reserved stash name", async () => {
        const projectRoot = await createProject();
        await writeProblemFiles(projectRoot);
        const config = createConfig({ sourceFolder: "src" });

        await expect(
            saveStash(projectRoot, config, { url, key, name: "dp x" }, { force: true }),
        ).rejects.toThrow('Invalid stash name "dp x".');
        await expect(
            saveStash(projectRoot, config, { url, key, name: ".git" }, { force: true }),
        ).rejects.toThrow('Invalid stash name ".git".');
    });

    it("reports a missing named stash by its full id", async () => {
        const projectRoot = await createProject();

        await expect(
            applyStash(projectRoot, createConfig({ sourceFolder: "src" }), key, { name: "dp" }),
        ).rejects.toThrow('No stash found for "atcoder/abc300_a/dp".');
    });

    it("expires each stash independently", async () => {
        const projectRoot = await createProject();
        await writeProblemFiles(projectRoot);
        const config = createConfig({ sourceFolder: "src" });
        await saveStash(
            projectRoot,
            config,
            { url, key },
            {
                force: true,
                now: new Date("2026-10-01T00:00:00Z"),
            },
        );
        await saveStash(
            projectRoot,
            config,
            { url, key, name: "dp" },
            {
                force: true,
                now: new Date("2026-10-19T00:00:00Z"),
            },
        );

        const lookup = await lookupStash(projectRoot, key, {
            expireDays: 14,
            now: new Date("2026-10-20T00:00:00Z"),
        });
        expect(lookup.entry).toBeUndefined();
        expect(lookup.expired).toMatchObject({ saved_at: "2026-10-01T00:00:00.000Z" });
        expect(lookup.expiredName).toBe("default");

        await expect(
            lstat(join(projectRoot, ".neoj", "stash", "atcoder", "abc300_a", "default")),
        ).rejects.toMatchObject({ code: "ENOENT" });
        await expect(
            listStashes(projectRoot).then((entries) => entries.map((entry) => entry.name)),
        ).resolves.toEqual(["dp"]);
        await expect(
            lookupStash(projectRoot, key, {
                name: "dp",
                expireDays: 14,
                now: new Date("2026-10-20T00:00:00Z"),
            }),
        ).resolves.toMatchObject({ entry: { name: "dp" } });
    });
});

describe("stash bookkeeping", () => {
    it("lists stashes in a stable order", async () => {
        const projectRoot = await createProject();
        await writeProblemFiles(projectRoot);
        await saveStash(
            projectRoot,
            createConfig({ sourceFolder: "src" }),
            { url, key },
            { force: true },
        );
        await saveStash(
            projectRoot,
            createConfig({ sourceFolder: "src" }),
            {
                url: "https://yukicoder.me/problems/no/480",
                key: { platform: "yukicoder", slug: "no480" },
            },
            { force: true },
        );

        const entries = await listStashes(projectRoot);
        expect(entries.map((entry) => `${entry.key.platform}/${entry.key.slug}`)).toEqual([
            "atcoder/abc300_a",
            "yukicoder/no480",
        ]);
    });

    it("drops one stash and clears the rest", async () => {
        const projectRoot = await createProject();
        await writeProblemFiles(projectRoot);
        await saveStash(
            projectRoot,
            createConfig({ sourceFolder: "src" }),
            { url, key },
            { force: true },
        );
        await saveStash(
            projectRoot,
            createConfig({ sourceFolder: "src" }),
            {
                url: "https://yukicoder.me/problems/no/480",
                key: { platform: "yukicoder", slug: "no480" },
            },
            { force: true },
        );

        await expect(dropStash(projectRoot, key)).resolves.toBe(true);
        await expect(dropStash(projectRoot, key)).resolves.toBe(false);
        await expect(clearStashes(projectRoot)).resolves.toBe(1);
        await expect(listStashes(projectRoot)).resolves.toEqual([]);
    });

    it("formats saved timestamps for display", () => {
        expect(formatStashTimestamp("not-a-date")).toBe("not-a-date");
        expect(formatStashTimestamp("2026-10-30T12:00:00.000Z")).toMatch(
            /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/,
        );
    });
});

describe("stash expiration", () => {
    const savedAt = new Date("2026-10-01T00:00:00Z");

    async function saveBackdatedStash(projectRoot: string, config: Config): Promise<void> {
        await saveStash(projectRoot, config, { url, key }, { force: true, now: savedAt });
    }

    it("detects a stash saved at least expireDays days ago", () => {
        const meta = {
            url,
            platform: key.platform,
            slug: key.slug,
            saved_at: "2026-10-01T00:00:00.000Z",
            include: ["src/**/*", "test/**/*"],
            file_count: 1,
        };
        expect(isStashExpired(meta, 14, new Date("2026-10-14T23:59:59Z"))).toBe(false);
        expect(isStashExpired(meta, 14, new Date("2026-10-15T00:00:00Z"))).toBe(true);
        expect(isStashExpired(meta, 0, new Date("2027-10-15T00:00:00Z"))).toBe(false);
    });

    it("removes an expired stash on lookup and reports it", async () => {
        const projectRoot = await createProject();
        await writeProblemFiles(projectRoot);
        await saveBackdatedStash(projectRoot, createConfig({ sourceFolder: "src" }));

        const lookup = await lookupStash(projectRoot, key, {
            expireDays: 14,
            now: new Date("2026-10-20T00:00:00Z"),
        });
        expect(lookup.entry).toBeUndefined();
        expect(lookup.expired).toMatchObject({ saved_at: "2026-10-01T00:00:00.000Z" });
        await expect(findStash(projectRoot, key)).resolves.toBeUndefined();
        await expect(
            lstat(join(projectRoot, ".neoj", "stash", "atcoder", "abc300_a")),
        ).rejects.toMatchObject({ code: "ENOENT" });
    });

    it("keeps a stash that is not yet expired", async () => {
        const projectRoot = await createProject();
        await writeProblemFiles(projectRoot);
        await saveBackdatedStash(projectRoot, createConfig({ sourceFolder: "src" }));

        const lookup = await lookupStash(projectRoot, key, {
            expireDays: 14,
            now: new Date("2026-10-10T00:00:00Z"),
        });
        expect(lookup.entry).toBeDefined();
        expect(lookup.expired).toBeUndefined();
        await expect(findStash(projectRoot, key)).resolves.toMatchObject({ key });
    });

    it("ignores expiration when expireDays is 0", async () => {
        const projectRoot = await createProject();
        await writeProblemFiles(projectRoot);
        await saveBackdatedStash(projectRoot, createConfig({ sourceFolder: "src" }));

        const lookup = await lookupStash(projectRoot, key, {
            expireDays: 0,
            now: new Date("2027-10-01T00:00:00Z"),
        });
        expect(lookup.entry).toBeDefined();
    });

    it("replaces an expired stash without --force", async () => {
        const projectRoot = await createProject();
        await writeProblemFiles(projectRoot);
        await saveBackdatedStash(projectRoot, createConfig({ sourceFolder: "src" }));

        const saved = await saveStash(
            projectRoot,
            createConfig({ sourceFolder: "src" }),
            { url, key },
            {
                force: false,
                now: new Date("2026-10-20T00:00:00Z"),
                expireDays: 14,
            },
        );
        expect(saved.replacedAt).toBeUndefined();
        await expect(
            Bun.file(join(stashDirectory(projectRoot), "meta.json")).json(),
        ).resolves.toMatchObject({ saved_at: "2026-10-20T00:00:00.000Z" });
    });

    it("still requires --force for a stash that is not expired", async () => {
        const projectRoot = await createProject();
        await writeProblemFiles(projectRoot);
        await saveBackdatedStash(projectRoot, createConfig({ sourceFolder: "src" }));

        await expect(
            saveStash(
                projectRoot,
                createConfig({ sourceFolder: "src" }),
                { url, key },
                {
                    force: false,
                    now: new Date("2026-10-10T00:00:00Z"),
                    expireDays: 14,
                },
            ),
        ).rejects.toThrow("already exists");
    });

    it("fails apply of an expired stash after removing it", async () => {
        const projectRoot = await createProject();
        await writeProblemFiles(projectRoot);
        await saveBackdatedStash(projectRoot, createConfig({ sourceFolder: "src" }));

        await expect(
            applyStash(projectRoot, createConfig({ sourceFolder: "src" }), key, {
                expireDays: 14,
                now: new Date("2026-10-20T00:00:00Z"),
            }),
        ).rejects.toThrow(
            /^The stash for "atcoder\/abc300_a" expired \(saved .+\) and was removed\.$/,
        );
        await expect(findStash(projectRoot, key)).resolves.toBeUndefined();
    });

    it("sweeps only expired stashes", async () => {
        const projectRoot = await createProject();
        await writeProblemFiles(projectRoot);
        await saveBackdatedStash(projectRoot, createConfig({ sourceFolder: "src" }));
        const recentKey = { platform: "yukicoder", slug: "no480" as const };
        await saveStash(
            projectRoot,
            createConfig({ sourceFolder: "src" }),
            { url: "https://yukicoder.me/problems/no/480", key: recentKey },
            { force: true, now: new Date("2026-10-19T00:00:00Z") },
        );

        await expect(
            sweepExpiredStashes(projectRoot, {
                expireDays: 14,
                now: new Date("2026-10-20T00:00:00Z"),
            }),
        ).resolves.toBe(1);
        await expect(
            listStashes(projectRoot).then((entries) =>
                entries.map((entry) => `${entry.key.platform}/${entry.key.slug}`),
            ),
        ).resolves.toEqual(["yukicoder/no480"]);
        await expect(sweepExpiredStashes(projectRoot, { expireDays: 0 })).resolves.toBe(0);
    });

    it("sweeps expired stashes during list and reports the count", async () => {
        const projectRoot = await createConfiguredProject(
            '[source]\nfolder = "src"\n\n[stash]\nexpire_days = 1\n',
        );
        await writeProblemFiles(projectRoot);
        await saveBackdatedStash(projectRoot, createConfig({ sourceFolder: "src" }));
        const metaPath = join(stashDirectory(projectRoot), "meta.json");
        const meta = (await Bun.file(metaPath).json()) as Record<string, unknown>;
        meta.saved_at = "2026-10-01T00:00:00.000Z";
        await Bun.write(metaPath, `${JSON.stringify(meta, null, 2)}\n`);

        await expect(listProblemStashes()).resolves.toMatchObject({
            entries: [],
            expired: 1,
        });
        await expect(findStash(projectRoot, key)).resolves.toBeUndefined();
    });

    it("replaces an expired stash without --force at the command level", async () => {
        await createConfiguredProject(
            '[source]\nfolder = "src"\n\n[stash]\nforce = false\nexpire_days = 14\n',
        );
        await writeProblemFiles(testRoot!);
        await saveBackdatedStash(testRoot!, createConfig({ sourceFolder: "src" }));
        const metaPath = join(stashDirectory(testRoot!), "meta.json");
        const meta = (await Bun.file(metaPath).json()) as Record<string, unknown>;
        meta.saved_at = "2020-01-01T00:00:00.000Z";
        await Bun.write(metaPath, `${JSON.stringify(meta, null, 2)}\n`);

        await expect(saveCurrentProblemStash(false)).resolves.toMatchObject({
            replacedAt: undefined,
        });
    });

    it("fails apply of an expired stash at the command level", async () => {
        await createConfiguredProject('[source]\nfolder = "src"\n\n[stash]\nexpire_days = 14\n');
        await writeProblemFiles(testRoot!);
        await saveBackdatedStash(testRoot!, createConfig({ sourceFolder: "src" }));
        const metaPath = join(stashDirectory(testRoot!), "meta.json");
        const meta = (await Bun.file(metaPath).json()) as Record<string, unknown>;
        meta.saved_at = "2020-01-01T00:00:00.000Z";
        await Bun.write(metaPath, `${JSON.stringify(meta, null, 2)}\n`);

        await expect(applyCurrentProblemStash()).rejects.toThrow("expired");
        await expect(findStash(testRoot!, key)).resolves.toBeUndefined();
    });
});

describe("parseStashId", () => {
    it("splits an id into a platform and a slug", () => {
        expect(parseStashId("atcoder/abc300_a")).toEqual({ ...key, name: "default" });
        expect(parseStashId("yukicoder/no480")).toEqual({
            platform: "yukicoder",
            slug: "no480",
            name: "default",
        });
    });

    it("parses a named stash id", () => {
        expect(parseStashId("atcoder/abc300_a/dp")).toEqual({ ...key, name: "dp" });
    });

    it("rejects ids without a separator", () => {
        expect(() => parseStashId("abc300_a")).toThrow(
            'Invalid stash id "abc300_a". Expected "platform/slug" or "platform/slug/name", e.g. "atcoder/abc300_a" or "atcoder/abc300_a/dp".',
        );
    });

    it("rejects unsafe platform and slug characters", () => {
        expect(() => parseStashId("at coder/abc300_a")).toThrow(
            'Invalid stash platform "at coder".',
        );
        expect(() => parseStashId("atcoder/abc300 a")).toThrow('Invalid stash name "abc300 a".');
        expect(() => parseStashId("atcoder/abc300_a/dp x")).toThrow('Invalid stash name "dp x".');
        expect(() => parseStashId("atcoder/abc300_a/dp/extra")).toThrow("Invalid stash id");
    });
});

async function createConfiguredProject(
    configToml: string,
    options: { withProblem?: boolean } = {},
): Promise<string> {
    const projectRoot = await createProject();
    const homeDirectory = join(projectRoot, "home");
    await mkdir(homeDirectory);
    await writeFile(join(projectRoot, "neoj.toml"), configToml);
    if (options.withProblem !== false) {
        await mkdir(join(projectRoot, ".neoj"));
        await writeFile(join(projectRoot, ".neoj", "problem.json"), `${JSON.stringify({ url })}\n`);
    }
    process.env.USERPROFILE = homeDirectory;
    process.env.HOME = homeDirectory;
    process.chdir(projectRoot);
    return projectRoot;
}

describe("stash commands", () => {
    it("honours stash.force before replacing a stash", async () => {
        const projectRoot = await createConfiguredProject(
            '[source]\nfolder = "src"\n\n[stash]\nforce = false\n',
        );
        await writeProblemFiles(projectRoot);

        await saveCurrentProblemStash(false);
        await expect(saveCurrentProblemStash(false)).rejects.toThrow("already exists");
        await expect(saveCurrentProblemStash(true)).resolves.toMatchObject({
            replacedAt: expect.any(String),
        });
    });

    it("saves the current blank workspace under blank/<id>", async () => {
        const projectRoot = await createConfiguredProject('[source]\nfolder = "src"\n', {
            withProblem: false,
        });
        await mkdir(join(projectRoot, ".neoj"), { recursive: true });
        await writeFile(
            join(projectRoot, ".neoj", "problem.json"),
            `${JSON.stringify({ key: { platform: "blank", slug: "scratch" } })}\n`,
        );
        await writeProblemFiles(projectRoot);

        await expect(saveCurrentProblemStash(false)).resolves.toMatchObject({
            key: { platform: "blank", slug: "scratch" },
        });
        await expect(listProblemStashes()).resolves.toMatchObject({
            current: { platform: "blank", slug: "scratch" },
        });
        await expect(
            Bun.file(
                join(projectRoot, ".neoj", "stash", "blank", "scratch", "default", "meta.json"),
            ).json(),
        ).resolves.toMatchObject({ platform: "blank", slug: "scratch" });
    });

    it("refuses to stash the plain blank workspace", async () => {
        const projectRoot = await createConfiguredProject('[source]\nfolder = "src"\n', {
            withProblem: false,
        });
        await mkdir(join(projectRoot, ".neoj"), { recursive: true });
        await writeFile(
            join(projectRoot, ".neoj", "problem.json"),
            `${JSON.stringify({ key: { platform: "blank", slug: "default" } })}\n`,
        );
        await writeProblemFiles(projectRoot);

        await expect(saveCurrentProblemStash(false)).rejects.toThrow(unStashableWorkspaceMessage);
        await expect(applyCurrentProblemStash()).rejects.toThrow(unStashableWorkspaceMessage);
        const listed = await listProblemStashes();
        expect(listed.current).toBeUndefined();
        expect(listed.entries).toEqual([]);
        await expect(
            findStash(projectRoot, { platform: "blank", slug: "default" }),
        ).resolves.toBeUndefined();
    });

    it("asks for confirmation before clearing every stash", async () => {
        const projectRoot = await createConfiguredProject('[source]\nfolder = "src"\n');
        await writeProblemFiles(projectRoot);
        await saveCurrentProblemStash(false);
        const confirm = mock<(options: { message: string; default: boolean }) => Promise<boolean>>(
            async () => true,
        );

        await expect(clearProblemStashes({ confirm })).resolves.toEqual({
            cleared: 1,
            cancelled: false,
        });
        expect(confirm).toHaveBeenCalledTimes(1);
        const options = confirm.mock.calls[0]?.[0];
        expect(options?.default).toBe(false);
        expect(options?.message).toContain("Permanently delete all 1 stash(es)?");
        await expect(listProblemStashes()).resolves.toMatchObject({ entries: [], current: key });
    });

    it("clears stashes whose metadata is invalid or missing", async () => {
        const projectRoot = await createConfiguredProject('[source]\nfolder = "src"\n');
        await writeProblemFiles(projectRoot);
        await saveCurrentProblemStash(false);
        const brokenDirectory = join(projectRoot, ".neoj", "stash", "yukicoder", "no480");
        await mkdir(brokenDirectory, { recursive: true });
        await writeFile(join(brokenDirectory, "meta.json"), "{not json");
        const missingMetaDirectory = join(projectRoot, ".neoj", "stash", "atcoder", "abc300_b");
        await mkdir(missingMetaDirectory, { recursive: true });
        const confirm = mock<(options: { message: string; default: boolean }) => Promise<boolean>>(
            async () => true,
        );

        await expect(clearProblemStashes({ confirm })).resolves.toEqual({
            cleared: 3,
            cancelled: false,
        });
        expect(confirm.mock.calls[0]?.[0]?.message).toContain(
            "Permanently delete all 3 stash(es)?",
        );
        await expect(lstat(join(projectRoot, ".neoj", "stash"))).rejects.toThrow();
    });

    it("keeps every stash when the clear confirmation is declined", async () => {
        const projectRoot = await createConfiguredProject('[source]\nfolder = "src"\n');
        await writeProblemFiles(projectRoot);
        await saveCurrentProblemStash(false);
        const confirm = mock<(options: { message: string; default: boolean }) => Promise<boolean>>(
            async () => false,
        );

        await expect(clearProblemStashes({ confirm })).resolves.toEqual({
            cleared: 0,
            cancelled: true,
        });
        expect(confirm).toHaveBeenCalledTimes(1);
        await expect(listProblemStashes()).resolves.toMatchObject({
            entries: [{ key }],
            current: key,
        });
    });

    it("does not prompt when there are no stashes to clear", async () => {
        await createConfiguredProject('[source]\nfolder = "src"\n');
        const confirm = mock<(options: { message: string; default: boolean }) => Promise<boolean>>(
            async () => true,
        );

        await expect(clearProblemStashes({ confirm })).resolves.toEqual({
            cleared: 0,
            cancelled: false,
        });
        expect(confirm).not.toHaveBeenCalled();
    });

    it("does not offer --force on stash clear", () => {
        const clear = createStashCommand().commands.find((command) => command.name() === "clear");

        expect(clear?.options).toEqual([]);
    });

    it("drops the current problem's stash when no id is given", async () => {
        const projectRoot = await createConfiguredProject('[source]\nfolder = "src"\n');
        await writeProblemFiles(projectRoot);
        await saveCurrentProblemStash(false);

        await expect(dropProblemStash()).resolves.toEqual({ ...key, name: "default" });
        await expect(listStashes(projectRoot)).resolves.toEqual([]);
    });

    it("drops a stash by id without a recorded problem", async () => {
        const projectRoot = await createConfiguredProject('[source]\nfolder = "src"\n', {
            withProblem: false,
        });
        await writeProblemFiles(projectRoot);
        await saveStash(
            projectRoot,
            createConfig({ sourceFolder: "src" }),
            { url, key },
            { force: true },
        );
        await saveStash(
            projectRoot,
            createConfig({ sourceFolder: "src" }),
            {
                url: "https://yukicoder.me/problems/no/480",
                key: { platform: "yukicoder", slug: "no480" },
            },
            { force: true },
        );

        await expect(dropProblemStash("yukicoder/no480")).resolves.toEqual({
            platform: "yukicoder",
            slug: "no480",
            name: "default",
        });
        await expect(
            listStashes(projectRoot).then((entries) => entries.map((entry) => entry.key)),
        ).resolves.toEqual([key]);
    });

    it("fails when the stash id does not exist", async () => {
        await createConfiguredProject('[source]\nfolder = "src"\n', { withProblem: false });

        await expect(dropProblemStash("atcoder/abc300_z")).rejects.toThrow(
            'No stash found for "atcoder/abc300_z".',
        );
    });

    it("saves, applies, and pops named stashes for the current problem", async () => {
        const projectRoot = await createConfiguredProject('[source]\nfolder = "src"\n');
        await writeProblemFiles(projectRoot);

        await saveCurrentProblemStash(false);
        await writeFile(join(projectRoot, "src", "main.cpp"), "dp");
        await expect(saveCurrentProblemStash(false, "dp")).resolves.toMatchObject({
            name: "dp",
        });

        await writeFile(join(projectRoot, "src", "main.cpp"), "current");
        await expect(applyCurrentProblemStash("dp")).resolves.toMatchObject({ name: "dp" });
        await expect(Bun.file(join(projectRoot, "src", "main.cpp")).text()).resolves.toBe("dp");

        const popped = await popCurrentProblemStash("dp");
        expect(popped.dropped).toBe(true);
        expect(popped.applied.name).toBe("dp");
        await expect(
            listStashes(projectRoot).then((entries) => entries.map((entry) => entry.name)),
        ).resolves.toEqual(["default"]);
    });

    it("drops a named stash by its id without touching the default stash", async () => {
        const projectRoot = await createConfiguredProject('[source]\nfolder = "src"\n');
        await writeProblemFiles(projectRoot);
        await saveCurrentProblemStash(false);
        await saveCurrentProblemStash(false, "dp");

        await expect(dropProblemStash("atcoder/abc300_a/dp")).resolves.toEqual({
            ...key,
            name: "dp",
        });
        await expect(
            listStashes(projectRoot).then((entries) => entries.map((entry) => entry.name)),
        ).resolves.toEqual(["default"]);
    });

    it("accepts a name argument on save, apply, and pop", () => {
        const commands = createStashCommand().commands;
        for (const name of ["save", "apply", "pop"]) {
            const command = commands.find((candidate) => candidate.name() === name);
            expect(command?.registeredArguments.map((argument) => argument.name())).toEqual([
                "name",
            ]);
        }
    });
});
