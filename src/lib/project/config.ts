import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

import * as v from "valibot";

import { diffBackgroundModes, errorExponentBounds, resolveErrorExponent } from "@/lib/judge/judge";
import { platformNames } from "@/lib/platform";
import { findProjectConfig } from "@/lib/project/project";
import { isWithin } from "@/lib/project/project-path";

function createFilenamePatternSchema(description: string) {
    return v.pipe(
        v.string(),
        v.metadata({
            pattern: '^[^<>:"/\\\\|?*{}]*\\{\\}[^<>:"/\\\\|?*{}]*$',
            description,
        }),
        v.check((pattern) => {
            const invalidFileNameCharacters = '<>:"/\\|?*';
            return (
                pattern.split("{}").length === 2 &&
                !Array.from(pattern).some(
                    (character) =>
                        invalidFileNameCharacters.includes(character) ||
                        character.charCodeAt(0) < 32,
                )
            );
        }, "Filename must contain exactly one {} and be a file name."),
    );
}

const testcaseFilenameSchema = createFilenamePatternSchema(
    "Base name for each sample file. Must contain exactly one {} that is replaced by the sample number.",
);

/** How much of the program's standard error `neoj test` prints. */
export const showStderrModes = ["always", "failure", "never"] as const;

export type ShowStderrMode = (typeof showStderrModes)[number];

/**
 * How `neoj submit` handles a platform that blocks automated submission.
 *
 * `"clip"` copies the source for a manual browser submission, `"userscript"`
 * hands it to the neoj userscript in the browser, and `"userscript-clip"` tries
 * the userscript but copies the source when the bridge is unavailable or fails.
 */
export const fallbackModes = ["clip", "userscript", "userscript-clip"] as const;

export type FallbackMode = (typeof fallbackModes)[number];

/** A stored `submit.fallback` value; `false` attempts the submission anyway. */
export type FallbackSetting = FallbackMode | false;

const aliasNameSchema = v.pipe(
    v.string(),
    v.metadata({
        pattern: "^(?!\\.{1,2}$)[^/\\\\]+$",
        description: 'Alias name. Must not be ".", "..", or contain a path separator.',
    }),
    v.minLength(1),
    v.check(
        (name) => name !== "." && name !== ".." && !name.includes("/") && !name.includes("\\"),
        'Alias names must not be ".", "..", or contain a path separator.',
    ),
);

const globListSchema = v.union([
    v.pipe(v.string(), v.minLength(1)),
    v.pipe(v.array(v.pipe(v.string(), v.minLength(1))), v.minLength(1)),
]);

/** Globs that `stash.include` saves when the project does not set it. */
export const defaultStashInclude = ["src/**/*", "judge/**/*", "test/**/*"];

const languageSchema = v.pipe(
    v.strictObject({
        source: v.pipe(
            globListSchema,
            v.description(
                "Glob (or globs) that select the files written in this language, relative to the project root.",
            ),
        ),
        compile: v.optional(
            v.pipe(
                v.array(v.pipe(v.string(), v.minLength(1))),
                v.description(
                    "Command and arguments that build {source} into {outfile} or {outdir}. Omit it for interpreted languages.",
                ),
            ),
        ),
        run: v.pipe(
            v.array(v.pipe(v.string(), v.minLength(1))),
            v.minLength(1),
            v.description("Command and arguments that run the program."),
        ),
        timeout: v.optional(
            v.pipe(
                v.number(),
                v.minValue(0.001),
                v.description("Time limit for this language in seconds."),
            ),
        ),
        memory: v.optional(
            v.pipe(
                v.number(),
                v.integer(),
                v.minValue(1),
                v.description("Memory limit for this language in MiB."),
            ),
        ),
        cache_files: v.optional(
            v.pipe(
                globListSchema,
                v.description(
                    "Extra files whose contents belong in the compile cache key, such as shared headers.",
                ),
            ),
        ),
        presubmit: v.optional(
            v.pipe(
                v.array(v.pipe(v.string(), v.minLength(1))),
                v.description(
                    "Command and arguments that turn {source} into the text submitted for this language. Write the result to {outfile}, or let it print to standard output. Omit it to submit the source file as-is.",
                ),
            ),
        ),
        submit: v.optional(
            v.pipe(
                v.record(v.picklist(platformNames), v.pipe(v.string(), v.minLength(1))),
                v.description(
                    `Platform language ID used by neoj submit, keyed by platform name (${platformNames.join(", ")}).`,
                ),
            ),
        ),
    }),
    v.description("How to build and run one language."),
);

export const configSchema = v.pipe(
    v.strictObject({
        source: v.optional(
            v.pipe(
                v.strictObject({
                    folder: v.optional(
                        v.pipe(
                            v.string(),
                            v.minLength(1),
                            v.description(
                                "Directory that holds the solution source files, relative to the project root. Required when template.enable is true.",
                            ),
                        ),
                    ),
                    default: v.optional(
                        v.pipe(
                            v.string(),
                            v.minLength(1),
                            v.description(
                                "Source file that neoj test, neoj run, neoj submit, and neoj generate --stress use when no source is passed, relative to the project root. Must be inside source.folder.",
                            ),
                        ),
                    ),
                }),
                v.description("Where solution sources live and which one is the default."),
            ),
            {},
        ),
        alias: v.optional(
            v.pipe(
                v.record(
                    aliasNameSchema,
                    v.pipe(
                        v.string(),
                        v.minLength(1),
                        v.description(
                            "Path of the source file this alias expands to, relative to the project root.",
                        ),
                    ),
                ),
                v.description(
                    "Extra names for source files, accepted by neoj test in place of a path.",
                ),
            ),
            {},
        ),
        login: v.optional(
            v.pipe(
                v.strictObject({
                    open_browser: v.optional(
                        v.pipe(
                            v.boolean(),
                            v.description(
                                "Open the browser automatically during the yukicoder device flow.",
                            ),
                        ),
                        true,
                    ),
                    auto_login: v.optional(
                        v.pipe(
                            v.boolean(),
                            v.description(
                                "Start the login flow automatically when neoj submit needs an account.",
                            ),
                        ),
                        true,
                    ),
                }),
                v.description("How neoj behaves during login."),
            ),
            { open_browser: true, auto_login: true },
        ),
        testcase: v.optional(
            v.pipe(
                v.strictObject({
                    folder: v.optional(
                        v.pipe(
                            v.string(),
                            v.minLength(1),
                            v.description(
                                "Directory that receives downloaded samples and handmade test cases, relative to the project root.",
                            ),
                        ),
                        "test",
                    ),
                    filename: v.optional(testcaseFilenameSchema, "sample-{}"),
                }),
                v.description("Where and how sample tests are written."),
            ),
            { folder: "test", filename: "sample-{}" },
        ),
        handmade: v.optional(
            v.pipe(
                v.strictObject({
                    filename: v.optional(
                        createFilenamePatternSchema(
                            "Base name for each handmade test case. Must contain exactly one {} that is replaced by the case number.",
                        ),
                        "handmade-{}",
                    ),
                }),
                v.description("How neoj writes test cases created by hand."),
            ),
            { filename: "handmade-{}" },
        ),
        generate: v.optional(
            v.pipe(
                v.strictObject({
                    gen: v.optional(
                        v.pipe(
                            v.string(),
                            v.minLength(1),
                            v.description(
                                "Generator source that prints a random test case, relative to the project root. It receives the case number as its first argument.",
                            ),
                        ),
                    ),
                    naive: v.optional(
                        v.pipe(
                            v.string(),
                            v.minLength(1),
                            v.description(
                                "Naive solution source that turns an input into the expected output, relative to the project root. Used by neoj generate and neoj handmade --naive; required for generate unless it is run with --input.",
                            ),
                        ),
                    ),
                    filename: v.optional(
                        createFilenamePatternSchema(
                            "Base name for each generated test case. Must contain exactly one {} that is replaced by the case number.",
                        ),
                        "random-{}",
                    ),
                    count: v.optional(
                        v.pipe(
                            v.number(),
                            v.integer(),
                            v.minValue(1),
                            v.description(
                                "Default number of test cases generated per run. --count overrides it.",
                            ),
                        ),
                        1,
                    ),
                    timeout: v.optional(
                        v.pipe(
                            v.number(),
                            v.minValue(0.001),
                            v.description(
                                "Time limit in seconds for each run of the generator and the naive solution, including neoj handmade --naive.",
                            ),
                        ),
                        10,
                    ),
                    stress_timeout: v.optional(
                        v.pipe(
                            v.number(),
                            v.minValue(0.001),
                            v.description(
                                "Seconds allowed to pass after the last kept case while neoj generate --stress searches for a differing case; the run stops when no new case appears in time.",
                            ),
                        ),
                        10,
                    ),
                    output_limit: v.optional(
                        v.pipe(
                            v.number(),
                            v.integer(),
                            v.minValue(1),
                            v.description(
                                "Cap in MiB for the generator's and the naive solution's standard output and standard error, including neoj handmade --naive; exceeding it stops the run.",
                            ),
                        ),
                        64,
                    ),
                    parallel: v.optional(
                        v.pipe(v.boolean(), v.description("Generate test cases in parallel.")),
                        true,
                    ),
                }),
                v.description("How neoj generate creates random test cases."),
            ),
            {
                filename: "random-{}",
                count: 1,
                timeout: 10,
                stress_timeout: 10,
                output_limit: 64,
                parallel: true,
            },
        ),
        test: v.optional(
            v.pipe(
                v.strictObject({
                    interactor: v.optional(
                        v.pipe(
                            v.strictObject({
                                source: v.pipe(
                                    v.string(),
                                    v.minLength(1),
                                    v.description(
                                        "Interactor file that judges an interactive solution, relative to the project root.",
                                    ),
                                ),
                                compile: v.optional(
                                    v.pipe(
                                        v.array(v.pipe(v.string(), v.minLength(1))),
                                        v.description(
                                            "Command and arguments that build the interactor into {outfile} or {outdir}. Defaults to the matching [languages.<key>].compile.",
                                        ),
                                    ),
                                ),
                                run: v.optional(
                                    v.pipe(
                                        v.array(v.pipe(v.string(), v.minLength(1))),
                                        v.description(
                                            "Command and arguments that run the interactor. Defaults to the matching [languages.<key>].run. Add {infile} to receive the test case path.",
                                        ),
                                    ),
                                ),
                                timeout: v.optional(
                                    v.pipe(
                                        v.number(),
                                        v.minValue(0.001),
                                        v.description(
                                            "Wall-clock limit for the whole interactive session in seconds.",
                                        ),
                                    ),
                                    15,
                                ),
                            }),
                            v.description(
                                "Interactor used by neoj test --interactive. It reads the solution's output on standard input and writes the next prompt to standard output.",
                            ),
                        ),
                    ),
                    judge: v.optional(
                        v.pipe(
                            v.strictObject({
                                source: v.pipe(
                                    v.string(),
                                    v.minLength(1),
                                    v.description(
                                        "Checker file that judges a multi-answer solution, relative to the project root.",
                                    ),
                                ),
                                compile: v.optional(
                                    v.pipe(
                                        v.array(v.pipe(v.string(), v.minLength(1))),
                                        v.description(
                                            "Command and arguments that build the checker into {outfile} or {outdir}. Defaults to the matching [languages.<key>].compile.",
                                        ),
                                    ),
                                ),
                                run: v.optional(
                                    v.pipe(
                                        v.array(v.pipe(v.string(), v.minLength(1))),
                                        v.description(
                                            "Command and arguments that run the checker. Defaults to the matching [languages.<key>].run. Add {infile} to receive the test case path.",
                                        ),
                                    ),
                                ),
                                timeout: v.optional(
                                    v.pipe(
                                        v.number(),
                                        v.minValue(0.001),
                                        v.description(
                                            "Wall-clock limit for the checker in seconds.",
                                        ),
                                    ),
                                    10,
                                ),
                            }),
                            v.description(
                                "Checker used by neoj test --judge. It reads the solution's output on standard input and exits 0 to accept it.",
                            ),
                        ),
                    ),
                    timeout: v.optional(
                        v.pipe(
                            v.number(),
                            v.check(
                                (value) => value === 0 || value >= 0.001,
                                "Time limit must be 0 or at least 0.001 seconds.",
                            ),
                            v.description(
                                "Default time limit per test case in seconds. Set to 0 to use the limit recorded by neoj download (falls back to 10 when unavailable).",
                            ),
                        ),
                        0,
                    ),
                    memory: v.optional(
                        v.pipe(
                            v.number(),
                            v.integer(),
                            v.check(
                                (value) => value === 0 || value >= 1,
                                "Memory limit must be 0 or at least 1 MiB.",
                            ),
                            v.description(
                                "Default memory limit per test case in MiB. Set to 0 to use the limit recorded by neoj download (falls back to 1024 when unavailable).",
                            ),
                        ),
                        0,
                    ),
                    output_limit: v.optional(
                        v.pipe(
                            v.number(),
                            v.integer(),
                            v.minValue(1),
                            v.description(
                                "Cap in MiB for the solution's, interactor's, and checker's standard output and standard error. A case whose expected output is larger raises the cap to fit it.",
                            ),
                        ),
                        64,
                    ),
                    parallel: v.optional(
                        v.pipe(v.boolean(), v.description("Run test cases in parallel.")),
                        true,
                    ),
                    cache: v.optional(
                        v.pipe(
                            v.boolean(),
                            v.description(
                                "Keep compiled binaries in .neoj/build and skip compiling unchanged sources.",
                            ),
                        ),
                        false,
                    ),
                    error: v.optional(
                        v.pipe(
                            v.number(),
                            v.check(
                                (value) => resolveErrorExponent(value) !== undefined,
                                `Expected an exponent from ${errorExponentBounds.min} to ${errorExponentBounds.max} or a tolerance such as 1e-9.`,
                            ),
                            // The check above already rejected an unresolved value.
                            v.transform((value) => resolveErrorExponent(value) ?? 0),
                            v.description(
                                "Floating-point tolerance used by neoj test --error, written as the exponent (9 means 10^-9) or as the tolerance itself (1e-9). The option turns the tolerance on; this value is used when it has no argument.",
                            ),
                        ),
                        6,
                    ),
                    ignore_trailing_space: v.optional(
                        v.pipe(
                            v.boolean(),
                            v.description(
                                "Ignore whitespace at the end of each output line when comparing.",
                            ),
                        ),
                        false,
                    ),
                    ignore_trailing_newline: v.optional(
                        v.pipe(
                            v.boolean(),
                            v.description(
                                "Ignore missing or extra newlines at the end of the output when comparing.",
                            ),
                        ),
                        false,
                    ),
                    show_stderr: v.optional(
                        v.pipe(
                            v.picklist(showStderrModes),
                            v.description(
                                'Print the program\'s standard error in the report: "always", "failure" (only when a case did not pass), or "never".',
                            ),
                        ),
                        "always",
                    ),
                    display_lines: v.optional(
                        v.pipe(
                            v.number(),
                            v.integer(),
                            v.minValue(1),
                            v.description(
                                "Lines shown per block in the report before the rest is summarised, such as the input or the program's output.",
                            ),
                        ),
                        30,
                    ),
                    show_line_numbers: v.optional(
                        v.pipe(
                            v.boolean(),
                            v.description(
                                "Prefix each line of the report's input and output tables with its line number.",
                            ),
                        ),
                        true,
                    ),
                    diff_background: v.optional(
                        v.pipe(
                            v.picklist(diffBackgroundModes),
                            v.description(
                                'Tint rows in the comparison table that differ: "dark" and "light" match a dark or light terminal background, "none" disables the tint.',
                            ),
                        ),
                        "none",
                    ),
                }),
                v.description("How neoj builds and runs test cases."),
            ),
            {
                timeout: 0,
                memory: 0,
                output_limit: 64,
                parallel: true,
                cache: false,
                ignore_trailing_space: false,
                ignore_trailing_newline: false,
                show_stderr: "always",
                display_lines: 30,
                show_line_numbers: true,
                diff_background: "none",
            },
        ),
        run: v.optional(
            v.pipe(
                v.strictObject({
                    silent: v.optional(
                        v.pipe(
                            v.boolean(),
                            v.description(
                                "Hide informational logs, such as the compile result, when neoj run executes a solution.",
                            ),
                        ),
                        false,
                    ),
                }),
                v.description("How neoj builds and runs a solution directly."),
            ),
            { silent: false },
        ),
        submit: v.optional(
            v.pipe(
                v.strictObject({
                    confirm: v.optional(
                        v.pipe(
                            v.boolean(),
                            v.description(
                                "Ask for confirmation before submitting. --yes skips the prompt.",
                            ),
                        ),
                        true,
                    ),
                    wait: v.optional(
                        v.pipe(
                            v.number(),
                            v.minValue(0),
                            v.description(
                                "Seconds to wait before submitting, so a last check is still possible. --wait and --no-wait override it.",
                            ),
                        ),
                        3,
                    ),
                    open: v.optional(
                        v.pipe(
                            v.boolean(),
                            v.description(
                                "Open the submission page in the browser after a successful submit.",
                            ),
                        ),
                        true,
                    ),
                    watch: v.optional(
                        v.pipe(
                            v.boolean(),
                            v.description(
                                "Wait until the submission verdict settles after neoj submit or neoj test --submit. neoj submit --watch and --no-watch override it.",
                            ),
                        ),
                        false,
                    ),
                    fallback: v.optional(
                        v.pipe(
                            v.union([v.literal(false), v.picklist(fallbackModes)]),
                            v.metadata({
                                evenBetterToml: {
                                    docs: {
                                        enumValues: [
                                            "Copy the source for a manual browser submission.",
                                            "Submit through the neoj userscript installed in your browser.",
                                            "Try the userscript first, then copy the source when it cannot submit.",
                                        ],
                                    },
                                },
                            }),
                            v.description(
                                'How neoj handles platforms that block automated submission (AtCoder outside a contest window or behind Turnstile, and Codeforces): "clip" copies the source for a manual browser submission, "userscript" submits through the neoj userscript in your browser, "userscript-clip" tries the userscript and copies the source when it cannot submit, and false attempts the normal submission anyway.',
                            ),
                        ),
                        "clip",
                    ),
                    preview_lines: v.optional(
                        v.pipe(
                            v.number(),
                            v.integer(),
                            v.minValue(1),
                            v.description(
                                "Number of lines shown at the start and end of the submission preview.",
                            ),
                        ),
                        5,
                    ),
                    presubmit_timeout: v.optional(
                        v.pipe(
                            v.number(),
                            v.minValue(0.001),
                            v.description("Wall-clock limit for the presubmit command in seconds."),
                        ),
                        30,
                    ),
                    presubmit_output_limit: v.optional(
                        v.pipe(
                            v.number(),
                            v.integer(),
                            v.minValue(1),
                            v.description(
                                "Cap in MiB for the presubmit command's standard output and standard error.",
                            ),
                        ),
                        8,
                    ),
                    check_limit: v.optional(
                        v.pipe(
                            v.boolean(),
                            v.description(
                                "Refuse to submit a source that exceeds the platform's documented size limit. Set it to false when a platform changes its limit before neoj updates it; --ignore-limit does the same for one run.",
                            ),
                        ),
                        true,
                    ),
                    browser_timeout: v.optional(
                        v.pipe(
                            v.number(),
                            v.integer(),
                            v.minValue(1),
                            v.description(
                                "Seconds the browser bridge waits for the neoj userscript to fill and submit the form before giving up.",
                            ),
                        ),
                        120,
                    ),
                }),
                v.description("How neoj submits a solution."),
            ),
            {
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
        ),
        update: v.optional(
            v.pipe(
                v.strictObject({
                    enabled: v.optional(
                        v.pipe(
                            v.boolean(),
                            v.description(
                                "Show an update notification at the end of each command when a newer version is available.",
                            ),
                        ),
                        true,
                    ),
                    interval: v.optional(
                        v.pipe(
                            v.number(),
                            v.minValue(0),
                            v.description(
                                "Minimum seconds between update checks against the npm registry. The cached result is reused in between. 0 checks on every command.",
                            ),
                        ),
                        259200,
                    ),
                }),
                v.description("How neoj checks for and reports its own updates."),
            ),
            { enabled: true, interval: 259200 },
        ),
        progress: v.optional(
            v.pipe(
                v.strictObject({
                    osc: v.optional(
                        v.pipe(
                            v.union([v.literal("auto"), v.boolean()]),
                            v.description(
                                'Emit terminal progress reports with OSC 9;4: "auto" only on known supported terminals, true on any terminal, and false disables OSC while keeping the on-screen progress bar. --no-progress disables both.',
                            ),
                        ),
                        "auto",
                    ),
                }),
                v.description("How neoj reports progress to the terminal."),
            ),
            { osc: "auto" },
        ),
        languages: v.optional(
            v.pipe(
                v.record(v.pipe(v.string(), v.minLength(1)), languageSchema),
                v.description(
                    "Build and run commands per language, keyed by a name you choose such as cpp.",
                ),
            ),
            {},
        ),
        download: v.optional(
            v.pipe(
                v.strictObject({
                    show_sample: v.optional(
                        v.pipe(
                            v.boolean(),
                            v.description(
                                "Print every downloaded sample's input and output after writing the files.",
                            ),
                        ),
                        false,
                    ),
                }),
                v.description("How neoj reports downloaded samples."),
            ),
            { show_sample: false },
        ),
        stash: v.optional(
            v.pipe(
                v.strictObject({
                    auto_stash: v.optional(
                        v.pipe(
                            v.boolean(),
                            v.description(
                                "Save the current problem's work as its default stash before download replaces it.",
                            ),
                        ),
                        false,
                    ),
                    auto_apply: v.optional(
                        v.pipe(
                            v.boolean(),
                            v.description(
                                "Restore the downloaded problem's default stash when one exists.",
                            ),
                        ),
                        false,
                    ),
                    force: v.optional(
                        v.pipe(
                            v.boolean(),
                            v.description(
                                "Allow neoj stash save to replace an existing stash with the same name without --force.",
                            ),
                        ),
                        true,
                    ),
                    expire_days: v.optional(
                        v.pipe(
                            v.number(),
                            v.integer(),
                            v.minValue(0),
                            v.description(
                                "Treat stashes saved more than this many days ago as expired: skip and delete them. 0 disables expiration.",
                            ),
                        ),
                        0,
                    ),
                    include: v.optional(
                        v.pipe(
                            v.array(v.pipe(v.string(), v.minLength(1))),
                            v.minLength(1),
                            v.description(
                                "Globs for the files a stash saves, relative to the project root. Only regular files are saved; symbolic links are rejected.",
                            ),
                        ),
                        () => [...defaultStashInclude],
                    ),
                }),
                v.description("How neoj keeps per-problem work in sync with downloads."),
            ),
            {
                auto_stash: false,
                auto_apply: false,
                force: true,
                expire_days: 0,
                include: [...defaultStashInclude],
            },
        ),
        template: v.optional(
            v.pipe(
                v.strictObject({
                    enable: v.optional(
                        v.pipe(
                            v.boolean(),
                            v.description(
                                "Apply the template to source.folder after each successful download. Requires source.folder and template.folder.",
                            ),
                        ),
                        false,
                    ),
                    folder: v.optional(
                        v.pipe(
                            v.string(),
                            v.minLength(1),
                            v.description(
                                "Directory holding the template files, relative to the project root.",
                            ),
                        ),
                    ),
                    exclude: v.optional(
                        v.pipe(
                            v.array(v.pipe(v.string(), v.minLength(1))),
                            v.description(
                                "Globs for files in template.folder that must not be copied. Patterns match the path relative to template.folder and the entry name, so they also exclude matches inside subdirectories.",
                            ),
                        ),
                        [],
                    ),
                    mode: v.optional(
                        v.pipe(
                            v.picklist(["overlay", "replace"]),
                            v.metadata({
                                evenBetterToml: {
                                    docs: {
                                        enumValues: [
                                            "Copy the template over source.folder, replacing files that exist in both places.",
                                            "Remove the contents of source.folder before copying the template.",
                                        ],
                                    },
                                },
                            }),
                            v.description("How the template is applied to source.folder."),
                        ),
                        "overlay",
                    ),
                }),
                v.description("Template files applied to source.folder after a download."),
            ),
            { enable: false, exclude: [], mode: "overlay" },
        ),
    }),
    v.description("neoj configuration, read from ~/.neoj.toml and the nearest project neoj.toml."),
);

export type Config = v.InferOutput<typeof configSchema>;

function getHomeDirectory(): string {
    const home = process.platform === "win32" ? process.env.USERPROFILE : process.env.HOME;
    return home || homedir();
}

/** The global configuration file shared by every project. */
export function getGlobalConfigPath(): string {
    return join(getHomeDirectory(), ".neoj.toml");
}

function getValueType(value: unknown): string {
    if (value === null) {
        return "null";
    }
    if (Array.isArray(value)) {
        return "array";
    }

    return typeof value;
}

function getIssuePath(issue: v.BaseIssue<unknown>): string {
    const path = issue.path?.map((item) => String(item.key)).join(".");
    return path || "<root>";
}

function getIssueValue(value: unknown, issue: v.BaseIssue<unknown>): unknown {
    let currentValue = value;
    for (const item of issue.path ?? []) {
        if (
            typeof currentValue !== "object" ||
            currentValue === null ||
            !Object.hasOwn(currentValue, String(item.key))
        ) {
            return issue.input;
        }
        currentValue = Reflect.get(currentValue, String(item.key)) as unknown;
    }

    return currentValue;
}

function getIssueReason(issue: v.BaseIssue<unknown>, path: string): string {
    if (issue.kind === "schema" && issue.type === "strict_object") {
        return "Unknown configuration key.";
    }
    if (path === "progress.osc") {
        return 'Expected "auto", true, or false.';
    }
    if (issue.kind === "schema") {
        return `Expected ${issue.expected ?? "a valid value"}.`;
    }
    if (
        (path === "testcase.filename" ||
            path === "handmade.filename" ||
            path === "generate.filename") &&
        issue.type === "check"
    ) {
        return "Must contain exactly one {} and be a file name.";
    }
    if (path === "testcase.folder" && issue.type === "min_length") {
        return "Must not be empty.";
    }
    if (path === "test.error" && issue.type === "check") {
        const { min, max } = errorExponentBounds;
        return `Expected an exponent from ${min} to ${max} or a tolerance such as 1e-9.`;
    }
    if (path.startsWith("alias.")) {
        if (issue.type === "check") {
            return 'Must not be ".", "..", or contain a path separator.';
        }
        if (issue.type === "min_length") {
            return "Must not be empty.";
        }
    }

    return "Does not satisfy the field validation rule.";
}

type ConfigTable = Record<string, unknown>;

function isConfigTable(value: unknown): value is ConfigTable {
    return (
        typeof value === "object" &&
        value !== null &&
        !Array.isArray(value) &&
        Object.getPrototypeOf(value) === Object.prototype
    );
}

export function mergeConfig(base: ConfigTable, override: ConfigTable): ConfigTable {
    const result = Object.assign(Object.create(null), base) as ConfigTable;

    for (const [key, value] of Object.entries(override)) {
        const baseValue = base[key];
        result[key] =
            isConfigTable(baseValue) && isConfigTable(value)
                ? mergeConfig(baseValue, value)
                : value;
    }

    return result;
}

async function readConfigFile(path: string): Promise<ConfigTable> {
    const file = Bun.file(path);
    if (!(await file.exists())) {
        return {};
    }

    let parsed: object;
    try {
        parsed = Bun.TOML.parse(await file.text());
    } catch (error) {
        throw new Error(`Failed to parse config file "${path}".`, { cause: error });
    }

    if (!isConfigTable(parsed)) {
        throw new Error(`Config file "${path}" must contain a TOML table.`);
    }

    return parsed;
}

export async function loadConfig(cwd: string = process.cwd()): Promise<Config> {
    const globalConfigPath = getGlobalConfigPath();
    const projectConfigPath = await findProjectConfig(cwd);
    const globalConfig = await readConfigFile(globalConfigPath);
    const projectConfig = projectConfigPath ? await readConfigFile(projectConfigPath) : {};
    const projectOnlyKeys = ["source", "template"].filter((key) => key in globalConfig);
    if (projectOnlyKeys.length > 0) {
        throw new Error(
            `Configuration keys ${projectOnlyKeys.map((key) => `"${key}"`).join(", ")} may only be set in a project neoj.toml ("${globalConfigPath}").`,
        );
    }

    const mergedConfig = mergeConfig(globalConfig, projectConfig);
    const result = v.safeParse(configSchema, mergedConfig);

    if (!result.success) {
        const sourcePaths: string[] = [];
        if (await Bun.file(globalConfigPath).exists()) {
            sourcePaths.push(globalConfigPath);
        }
        if (projectConfigPath !== undefined) {
            sourcePaths.push(projectConfigPath);
        }

        const issueDetails = result.issues.map((issue) => {
            const path = getIssuePath(issue);
            const value = getIssueValue(mergedConfig, issue);
            return `  - ${path}: ${getIssueReason(issue, path)} (actual type: ${getValueType(value)})`;
        });
        const sources = sourcePaths.map((path) => `  - ${path}`).join("\n");
        const message = [
            "Configuration does not match the config schema after merging these files:",
            sources || "  - No config files found.",
            "Issues:",
            ...issueDetails,
        ].join("\n");
        throw new Error(message, { cause: result.issues });
    }

    if (result.output.source.default !== undefined) {
        if (result.output.source.folder === undefined) {
            throw new Error("source.default requires source.folder.");
        }

        const projectRoot =
            projectConfigPath === undefined ? resolve(cwd) : dirname(projectConfigPath);
        const folder = resolve(projectRoot, result.output.source.folder);
        const defaultSource = resolve(projectRoot, result.output.source.default);
        if (folder === defaultSource || !isWithin(folder, defaultSource)) {
            throw new Error(
                `source.default "${result.output.source.default}" must be inside source.folder "${result.output.source.folder}".`,
            );
        }
    }

    if (result.output.template.enable) {
        const missingKeys = [];
        if (result.output.source.folder === undefined) {
            missingKeys.push("source.folder");
        }
        if (result.output.template.folder === undefined) {
            missingKeys.push("template.folder");
        }
        if (missingKeys.length > 0) {
            throw new Error(
                `Configuration in project file "${projectConfigPath ?? "neoj.toml"}" requires ${missingKeys.join(" and ")} when template.enable is true.`,
            );
        }
    }

    return result.output;
}
