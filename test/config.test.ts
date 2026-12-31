import { afterEach, describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { dirname, join } from "node:path";

import { loadConfig, mergeConfig } from "@/lib/project/config";

const originalCwd = process.cwd();
const originalUserProfile = process.env.USERPROFILE;
const originalHome = process.env.HOME;
let testRoot: string | undefined;

afterEach(async () => {
    process.chdir(originalCwd);
    if (originalUserProfile === undefined) {
        delete process.env.USERPROFILE;
    } else {
        process.env.USERPROFILE = originalUserProfile;
    }
    if (originalHome === undefined) {
        delete process.env.HOME;
    } else {
        process.env.HOME = originalHome;
    }

    if (testRoot !== undefined) {
        await rm(testRoot, { recursive: true, force: true });
        testRoot = undefined;
    }
});

async function setTemporaryPaths(): Promise<{ home: string; project: string; root: string }> {
    testRoot = await mkdtemp(join(dirname(originalCwd), "neoj-config-test-"));
    const home = join(testRoot, "home");
    const project = join(testRoot, "project");
    const cwd = join(project, "nested");
    await mkdir(cwd, { recursive: true });
    await mkdir(home, { recursive: true });
    process.env.USERPROFILE = home;
    process.env.HOME = home;
    process.chdir(cwd);
    return { home, project, root: testRoot };
}

describe("mergeConfig", () => {
    it("deep-merges objects, replaces arrays, and prefers override values", () => {
        const merged = mergeConfig(
            {
                nested: { retained: true, replaced: "global" },
                list: ["global"],
                scalar: "global",
            },
            {
                nested: { replaced: "project", added: true },
                list: ["project"],
                scalar: "project",
            },
        );

        expect(merged).toEqual({
            nested: { retained: true, replaced: "project", added: true },
            list: ["project"],
            scalar: "project",
        });
    });

    it("preserves Temporal TOML values as leaf values", () => {
        const instant = Temporal.Instant.from("2026-10-30T00:00:00Z");

        expect(mergeConfig({ date: instant }, {})).toEqual({ date: instant });
    });
});

describe("loadConfig", () => {
    it("returns the default testcase config when both files are missing", async () => {
        await setTemporaryPaths();

        await expect(loadConfig()).resolves.toEqual({
            source: {},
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
            testcase: { folder: "test", filename: "sample-{}" },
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
                include: ["src/**/*", "judge/**/*", "test/**/*"],
            },
            progress: { osc: "auto" },
            template: { enable: false, exclude: [], mode: "overlay" },
        });
    });

    it("requires source.folder and template.folder when template is enabled", async () => {
        const { project } = await setTemporaryPaths();
        await Bun.write(join(project, "neoj.toml"), "[template]\nenable = true\n");

        await expect(loadConfig()).rejects.toThrow(
            "requires source.folder and template.folder when template.enable is true",
        );
    });

    it("requires source.folder when source.default is set", async () => {
        const { project } = await setTemporaryPaths();
        await Bun.write(join(project, "neoj.toml"), '[source]\ndefault = "src/main.cpp"\n');

        await expect(loadConfig()).rejects.toThrow("source.default requires source.folder.");
    });

    it("requires source.default to be inside source.folder", async () => {
        const { project } = await setTemporaryPaths();
        await Bun.write(
            join(project, "neoj.toml"),
            '[source]\nfolder = "src"\ndefault = "main.cpp"\n',
        );

        await expect(loadConfig()).rejects.toThrow(
            'source.default "main.cpp" must be inside source.folder "src".',
        );
    });

    it("rejects source.default that is source.folder itself", async () => {
        const { project } = await setTemporaryPaths();
        await Bun.write(join(project, "neoj.toml"), '[source]\nfolder = "src"\ndefault = "src"\n');

        await expect(loadConfig()).rejects.toThrow(
            'source.default "src" must be inside source.folder "src".',
        );
    });

    it("allows source settings only in the project config", async () => {
        const { home } = await setTemporaryPaths();
        await Bun.write(join(home, ".neoj.toml"), '[source]\nfolder = "src"\n');

        await expect(loadConfig()).rejects.toThrow("may only be set in a project neoj.toml");
    });

    it("rejects the old src and test.source keys as unknown", async () => {
        const { project } = await setTemporaryPaths();
        await Bun.write(join(project, "neoj.toml"), 'src = "src"\n[test]\nsource = "main.cpp"\n');

        const message = await loadConfig().catch((error: unknown) =>
            error instanceof Error ? error.message : String(error),
        );
        expect(message).toContain("src: Unknown configuration key.");
        expect(message).toContain("test.source: Unknown configuration key.");
    });

    it("rejects template.path as an unknown key", async () => {
        const { project } = await setTemporaryPaths();
        await Bun.write(join(project, "neoj.toml"), '[template]\npath = "template"');

        await expect(loadConfig()).rejects.toThrow("template.path: Unknown configuration key.");
    });

    it("allows template settings only in the project config", async () => {
        const { home } = await setTemporaryPaths();
        await Bun.write(join(home, ".neoj.toml"), "[template]\nenable = true\n");

        await expect(loadConfig()).rejects.toThrow("may only be set in a project neoj.toml");
    });

    it("reports invalid TOML in the nearest project config", async () => {
        const { home, project, root } = await setTemporaryPaths();
        await Bun.write(join(home, ".neoj.toml"), "");
        await Bun.write(join(root, "neoj.toml"), "valid = true");
        const nearestConfig = join(project, "neoj.toml");
        await Bun.write(nearestConfig, "invalid = [");

        await expect(loadConfig()).rejects.toThrow(
            `Failed to parse config file "${nearestConfig}".`,
        );
    });

    it("reports all invalid keys, types, and config sources without showing values", async () => {
        const { home, project } = await setTemporaryPaths();
        const globalConfigPath = join(home, ".neoj.toml");
        const projectConfigPath = join(project, "neoj.toml");
        await Bun.write(globalConfigPath, '[testcase]\nfilename = "PRIVATE/value-{}"');
        await Bun.write(
            projectConfigPath,
            '[testcase]\nfolder = 3\n[unknown]\nkey = "do not show"',
        );

        let errorMessage = "";
        try {
            await loadConfig();
        } catch (error) {
            errorMessage = error instanceof Error ? error.message : String(error);
        }

        expect(errorMessage).toContain(globalConfigPath);
        expect(errorMessage).toContain(projectConfigPath);
        expect(errorMessage).toContain("unknown");
        expect(errorMessage).toContain("unknown: Unknown configuration key. (actual type: object)");
        expect(errorMessage).toContain("testcase.folder");
        expect(errorMessage).toContain("actual type: number");
        expect(errorMessage).not.toContain("PRIVATE");
        expect(errorMessage).not.toContain("do not show");
    });

    it("rejects invalid alias names with a specific message", async () => {
        const { project } = await setTemporaryPaths();
        await Bun.write(join(project, "neoj.toml"), '[alias]\n"a/b" = "src/main.cpp"');

        await expect(loadConfig()).rejects.toThrow(
            'alias.a/b: Must not be ".", "..", or contain a path separator. (actual type: string)',
        );
    });

    it("rejects unsupported languages.submit keys", async () => {
        const { project } = await setTemporaryPaths();
        await Bun.write(
            join(project, "neoj.toml"),
            '[languages.cpp]\nsource = "*.cpp"\nrun = ["{outfile}"]\n\n[languages.cpp.submit]\naoj = "1"',
        );

        await expect(loadConfig()).rejects.toThrow(
            'languages.cpp.submit.aoj: Expected ("atcoder" | "codeforces" | "mofe" | "shareoj" | "yukicoder"). (actual type: string)',
        );
    });

    it("merges global and project testcase settings", async () => {
        const { home, project } = await setTemporaryPaths();
        await Bun.write(
            join(home, ".neoj.toml"),
            '[testcase]\nfolder = "cases"\nfilename = "case-{}"\n\n[download]\nshow_sample = true',
        );
        await Bun.write(
            join(project, "neoj.toml"),
            '[testcase]\nfolder = "tests"\n\n[download]\nshow_sample = false',
        );

        await expect(loadConfig()).resolves.toEqual({
            source: {},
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
            testcase: { folder: "tests", filename: "case-{}" },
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
                include: ["src/**/*", "judge/**/*", "test/**/*"],
            },
            progress: { osc: "auto" },
            template: { enable: false, exclude: [], mode: "overlay" },
        });
    });

    it("reads the browser fallback settings", async () => {
        const { project } = await setTemporaryPaths();
        await Bun.write(
            join(project, "neoj.toml"),
            '[submit]\nfallback = "userscript"\nbrowser_timeout = 45',
        );

        await expect(loadConfig()).resolves.toMatchObject({
            submit: { fallback: "userscript", browser_timeout: 45 },
        });
    });

    it("rejects an unknown fallback mode", async () => {
        const { project } = await setTemporaryPaths();
        await Bun.write(join(project, "neoj.toml"), '[submit]\nfallback = "browser"');

        await expect(loadConfig()).rejects.toThrow("submit.fallback");
    });

    it("reads the default submission watching setting", async () => {
        const { project } = await setTemporaryPaths();
        await Bun.write(join(project, "neoj.toml"), "[submit]\nwatch = true");

        await expect(loadConfig()).resolves.toMatchObject({ submit: { watch: true } });
    });

    it("merges stash settings from the global and project files", async () => {
        const { home, project } = await setTemporaryPaths();
        await Bun.write(join(home, ".neoj.toml"), "[stash]\nauto_stash = true");
        await Bun.write(join(project, "neoj.toml"), "[stash]\nauto_apply = true");

        await expect(loadConfig()).resolves.toMatchObject({
            stash: { auto_stash: true, auto_apply: true, force: true, expire_days: 0 },
        });
    });

    it("lets the project file override run.silent from the global file", async () => {
        const { home, project } = await setTemporaryPaths();
        await Bun.write(join(home, ".neoj.toml"), "[run]\nsilent = true");
        await Bun.write(join(project, "neoj.toml"), "[run]\nsilent = false");

        await expect(loadConfig()).resolves.toMatchObject({ run: { silent: false } });
    });

    it("rejects invalid testcase filename patterns", async () => {
        const { project } = await setTemporaryPaths();
        await Bun.write(join(project, "neoj.toml"), '[testcase]\nfilename = "../case-{}"');

        await expect(loadConfig()).rejects.toThrow(
            `testcase.filename: Must contain exactly one {} and be a file name. (actual type: string)`,
        );
    });

    it("requires exactly one filename placeholder", async () => {
        const { project } = await setTemporaryPaths();
        await Bun.write(join(project, "neoj.toml"), '[testcase]\nfilename = "sample-{}-{}"');

        await expect(loadConfig()).rejects.toThrow(
            `testcase.filename: Must contain exactly one {} and be a file name. (actual type: string)`,
        );
    });

    it("merges handmade filename patterns from the global and project files", async () => {
        const { home, project } = await setTemporaryPaths();
        await Bun.write(join(home, ".neoj.toml"), '[handmade]\nfilename = "hand-{}"');
        await Bun.write(join(project, "neoj.toml"), '[handmade]\nfilename = "case-{}"');

        await expect(loadConfig()).resolves.toMatchObject({
            handmade: { filename: "case-{}" },
        });
    });

    it("rejects invalid handmade filename patterns", async () => {
        const { project } = await setTemporaryPaths();
        await Bun.write(join(project, "neoj.toml"), '[handmade]\nfilename = "handmade"');

        await expect(loadConfig()).rejects.toThrow(
            `handmade.filename: Must contain exactly one {} and be a file name. (actual type: string)`,
        );
    });

    it("merges generate settings from the global and project files", async () => {
        const { home, project } = await setTemporaryPaths();
        await Bun.write(join(home, ".neoj.toml"), '[generate]\ngen = "judge/gen.cpp"\ncount = 5');
        await Bun.write(join(project, "neoj.toml"), '[generate]\nnaive = "judge/naive.cpp"');

        await expect(loadConfig()).resolves.toMatchObject({
            generate: {
                gen: "judge/gen.cpp",
                naive: "judge/naive.cpp",
                filename: "random-{}",
                count: 5,
                timeout: 10,
                parallel: true,
            },
        });
    });

    it("rejects invalid generate filename patterns", async () => {
        const { project } = await setTemporaryPaths();
        await Bun.write(join(project, "neoj.toml"), '[generate]\nfilename = "../random-{}"');

        await expect(loadConfig()).rejects.toThrow(
            `generate.filename: Must contain exactly one {} and be a file name. (actual type: string)`,
        );
    });

    it("rejects non-positive and fractional generate counts", async () => {
        const { project } = await setTemporaryPaths();
        await Bun.write(join(project, "neoj.toml"), "[generate]\ncount = 0");

        await expect(loadConfig()).rejects.toThrow(
            `generate.count: Does not satisfy the field validation rule. (actual type: number)`,
        );
    });
});
