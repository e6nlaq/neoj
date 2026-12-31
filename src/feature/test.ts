import { basename, dirname, resolve } from "node:path";

import { Command, InvalidArgumentError } from "@commander-js/extra-typings";
import { consola } from "consola";

import { runSubmit, type SubmitResult } from "@/feature/submit";
import { errorExponentBounds, resolveErrorExponent } from "@/lib/judge/judge";
import { runTests, type RunTestsOptions } from "@/lib/judge/test-runner";
import {
    getGlobalConfigPath,
    loadConfig,
    showStderrModes,
    type Config,
    type ShowStderrMode,
} from "@/lib/project/config";
import { findProjectConfig, requireInitializedProject } from "@/lib/project/project";
import { resolveProjectDirectory } from "@/lib/project/project-path";
import { resolveTestcaseDirectory } from "@/lib/project/testcase";
import { isAcceptedVerdict } from "@/lib/result/track";
import { watchTargets, type WatchFactory, type WatchTarget } from "@/lib/util/file-watch";
import type { ProgressStream } from "@/lib/util/progress";

export function parsePositiveInteger(value: string): number {
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 1) {
        throw new InvalidArgumentError(`Expected a positive integer, got "${value}".`);
    }

    return parsed;
}

/** Decimal or scientific notation, such as 9 or 1e-9. */
const errorValuePattern = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/u;

/**
 * Parse the `--error` value as either an exponent (9 means 10^-9) or the
 * tolerance itself (1e-9, which is the same setting written out).
 */
export function parseErrorExponent(value: string): number {
    const { min, max } = errorExponentBounds;
    const invalid = () =>
        new InvalidArgumentError(
            `Expected an exponent from ${min} to ${max} or a tolerance such as 1e-9, got "${value}". If that is a source file, put it before the option: neoj test <source> -e 9.`,
        );

    if (!errorValuePattern.test(value)) {
        throw invalid();
    }
    const exponent = resolveErrorExponent(Number(value));
    if (exponent === undefined) {
        throw invalid();
    }

    return exponent;
}

function parsePositiveSeconds(value: string): number {
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new InvalidArgumentError(`Expected a positive number of seconds, got "${value}".`);
    }

    return parsed;
}

function parseShowStderr(value: string): ShowStderrMode {
    if ((showStderrModes as readonly string[]).includes(value)) {
        return value as ShowStderrMode;
    }

    throw new InvalidArgumentError(
        `Expected one of ${showStderrModes.join(", ")}, got "${value}".`,
    );
}

/**
 * Tell the user that `--error` has no effect on an interactive run.
 *
 * Returns whether a warning was printed. The injectable `warn` keeps this
 * testable without capturing the console.
 */
export function warnIfErrorIgnored(
    options: { interactive?: boolean; judge?: boolean; error?: number | true },
    warn: (message: string) => void = (message) => consola.warn(message),
): boolean {
    if (options.error === undefined) {
        return false;
    }
    if (options.interactive === true) {
        warn(
            "The --error option is ignored in interactive mode; the interactor decides the verdict.",
        );
        return true;
    }
    if (options.judge === true) {
        warn("The --error option is ignored in judge mode; the judge decides the verdict.");
        return true;
    }

    return false;
}

export interface SubmitAfterTestInvocation {
    projectRoot: string;
    config: Config;
    /** Base directory for the `source` argument. */
    cwd: string;
    source?: string;
    language?: string;
    /** `false` disables progress and OSC 9;4 for the submission. */
    progress?: boolean;
    /** Aborts a submission watch, for example when a hot run is interrupted. */
    signal?: AbortSignal;
}

export type SubmitAfterTestFunction = (
    invocation: SubmitAfterTestInvocation,
) => Promise<SubmitResult>;

/**
 * Submit the tested source when `--submit` is requested.
 *
 * A failed run skips the submission and reports it through `info`. A passing run
 * submits with the default `neoj submit` behavior (or copies the source in a
 * blank workspace), so the confirmation prompt, the presubmit command, and
 * `submit.*` settings all still apply. Submission errors propagate to the
 * caller.
 */
export async function maybeSubmitAfterTests(
    result: { exitCode: number },
    submitRequested: boolean | undefined,
    invocation: SubmitAfterTestInvocation,
    submit: SubmitAfterTestFunction = (options) =>
        runSubmit({
            ...options,
            stdout: process.stdout,
            stderr: process.stderr,
        }),
    info: (message: string) => void = (message) => consola.info(message),
): Promise<SubmitResult | undefined> {
    if (submitRequested !== true) {
        return undefined;
    }
    if (result.exitCode !== 0) {
        info("Tests failed; not submitting.");
        return undefined;
    }

    return await submit(invocation);
}

/** Whether a watched submission settled as Accepted. */
export function isAcceptedSubmissionResult(result: SubmitResult | undefined): boolean {
    return result?.verdict !== undefined && isAcceptedVerdict(result.verdict.submission.verdict);
}

export interface ResolveTestWatchTargetsOptions {
    projectRoot: string;
    config: Config;
    /** Base directory used to find the nearest project config. */
    cwd?: string;
    interactive?: boolean;
    judge?: boolean;
}

/**
 * Directories and files that `neoj test --hot` monitors.
 *
 * The solution sources, test cases, and configuration are watched. The
 * interactor or checker source is added only when that mode is requested, and
 * `.neoj` is never included.
 */
export async function resolveTestWatchTargets(
    options: ResolveTestWatchTargetsOptions,
): Promise<WatchTarget[]> {
    const targets: WatchTarget[] = [];
    const seen = new Set<string>();
    const add = (target: WatchTarget): void => {
        const key = `${target.directory}\u0000${target.recursive === true ? "1" : "0"}\u0000${target.file ?? ""}`;
        if (seen.has(key)) {
            return;
        }
        seen.add(key);
        targets.push(target);
    };

    if (options.config.source.folder !== undefined) {
        add({
            directory: await resolveProjectDirectory(
                options.projectRoot,
                options.config.source.folder,
                "source.folder",
            ),
            recursive: true,
        });
    }
    add({
        directory: await resolveTestcaseDirectory(
            options.projectRoot,
            options.config.testcase.folder,
            options.config.source.folder,
        ),
        recursive: true,
    });

    const projectConfigPath = await findProjectConfig(options.cwd ?? options.projectRoot);
    if (projectConfigPath !== undefined) {
        add({
            directory: dirname(projectConfigPath),
            recursive: false,
            file: basename(projectConfigPath),
        });
    }
    const globalConfigPath = getGlobalConfigPath();
    add({
        directory: dirname(globalConfigPath),
        recursive: false,
        file: basename(globalConfigPath),
    });

    const auxiliarySettings =
        options.interactive === true
            ? options.config.test.interactor
            : options.judge === true
              ? options.config.test.judge
              : undefined;
    if (auxiliarySettings?.source !== undefined) {
        const absolutePath = resolve(options.projectRoot, auxiliarySettings.source);
        add({
            directory: dirname(absolutePath),
            recursive: false,
            file: basename(absolutePath),
        });
    }

    return targets;
}

export interface RunWatchedTestsOptions {
    /** Runs one test iteration; gets a signal aborted on Ctrl-C. */
    run: (signal: AbortSignal) => Promise<unknown>;
    targets: readonly WatchTarget[];
    /** Clear the screen before each run when stdout is a terminal. */
    clearOnRun?: boolean;
    /** Stop the watcher cleanly with exit code 0 when a run returns true. */
    shouldStop?: (result: unknown) => boolean;
    stdout?: ProgressStream & { isTTY?: boolean };
    stderr?: ProgressStream;
    /** Quiet period after a file event before rerunning; defaults to 200 ms. */
    debounceMs?: number;
    watch?: WatchFactory;
    /** Register a process SIGINT handler; defaults to true. */
    handleSignals?: boolean;
    /** Aborts the watch as if Ctrl-C was pressed. */
    signal?: AbortSignal;
    /** Reports an error from one iteration; defaults to consola.error. */
    onError?: (error: unknown) => void;
}

export interface RunWatchedTestsResult {
    exitCode: 0 | 130;
    interrupted?: boolean;
}

/**
 * Run tests immediately, then rerun whenever watched files change.
 *
 * A failed test run or an exception from `run` leaves the watcher active.
 * Ctrl-C aborts the in-flight run, closes the watchers, and returns exit code
 * 130. File events are coalesced for the debounce window.
 */
export async function runWatchedTests(
    options: RunWatchedTestsOptions,
): Promise<RunWatchedTestsResult> {
    const stdout = options.stdout ?? process.stdout;
    const debounceMs = options.debounceMs ?? 200;
    const reportError =
        options.onError ??
        ((error: unknown) => {
            consola.error(error instanceof Error ? error.message : String(error));
        });
    const clearOnRun = options.clearOnRun === true;

    let stopped = false;
    let completed = false;
    let ready = false;
    let running = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let wake: (() => void) | undefined;
    let current: AbortController | undefined;

    const notify = (): void => {
        const resolveWait = wake;
        wake = undefined;
        resolveWait?.();
    };

    const onFileChange = (): void => {
        if (stopped || (!running && ready)) {
            return;
        }
        if (timer !== undefined) {
            clearTimeout(timer);
        }
        timer = setTimeout(() => {
            timer = undefined;
            ready = true;
            notify();
        }, debounceMs);
    };

    const interrupt = (): void => {
        if (stopped) {
            return;
        }
        stopped = true;
        current?.abort();
        if (timer !== undefined) {
            clearTimeout(timer);
            timer = undefined;
        }
        notify();
    };
    const onSignal = (): void => {
        interrupt();
    };

    const watcher = watchTargets({
        targets: options.targets,
        onChange: onFileChange,
        ...(options.watch === undefined ? {} : { watch: options.watch }),
    });
    if (options.signal !== undefined) {
        if (options.signal.aborted) {
            interrupt();
        } else {
            options.signal.addEventListener("abort", onSignal);
        }
    } else if (options.handleSignals !== false) {
        process.on("SIGINT", onSignal);
    }

    try {
        while (!stopped && !completed) {
            if (clearOnRun && stdout.isTTY === true) {
                // Clear the screen and home the cursor without clearing scrollback.
                stdout.write("\u001B[2J\u001B[H");
            }
            ready = false;
            running = true;
            const controller = new AbortController();
            current = controller;
            try {
                const result = await options.run(controller.signal);
                if (!stopped && options.shouldStop?.(result) === true) {
                    completed = true;
                }
            } catch (error) {
                if (!stopped && !controller.signal.aborted) {
                    reportError(error);
                }
            } finally {
                running = false;
                if (current === controller) {
                    current = undefined;
                }
            }

            if (stopped || completed) {
                break;
            }
            while (!stopped && !ready) {
                await new Promise<void>((resolveWait) => {
                    wake = resolveWait;
                });
            }
        }
        return stopped ? { exitCode: 130, interrupted: true } : { exitCode: 0 };
    } finally {
        stopped = true;
        watcher.close();
        if (timer !== undefined) {
            clearTimeout(timer);
            timer = undefined;
        }
        notify();
        if (options.signal !== undefined) {
            options.signal.removeEventListener("abort", onSignal);
        } else if (options.handleSignals !== false) {
            process.off("SIGINT", onSignal);
        }
    }
}

export function createTestCommand(): Command<[string | undefined]> {
    return new Command("test")
        .alias("t")
        .description("Build the solution and run it against the sample tests")
        .argument("[source]", "Source file to test (defaults to source.default)")
        .option("-l, --language <key>", "Language definition to use")
        .option("-J, --jobs <count>", "Number of test cases to run at once", parsePositiveInteger)
        .option("--no-parallel", "Run the test cases one at a time")
        .option("-t, --timeout <seconds>", "Time limit per test case", parsePositiveSeconds)
        .option("-m, --memory <MiB>", "Memory limit per test case", parsePositiveInteger)
        .option("-F, --filter <name...>", "Only run the named test cases")
        .option("-f, --only-fail", "Only show the cases that did not pass")
        .option("-i, --interactive", "Judge with the interactor in [test.interactor]")
        .option("-j, --judge", "Judge with the checker in [test.judge]")
        .option(
            "-e, --error [value]",
            "Accept errors up to 10^-exponent; 9 and 1e-9 both mean 10^-9 (default: test.error)",
            parseErrorExponent,
        )
        .option("--cache", "Keep compiled binaries in .neoj/build and reuse them")
        .option("--no-cache", "Delete the build directory after the run")
        .option("-S, --ignore-trailing-space", "Ignore whitespace at the end of each output line")
        .option("--no-ignore-trailing-space", "Compare trailing whitespace strictly")
        .option("-N, --ignore-trailing-newline", "Ignore newlines at the end of the output")
        .option("--no-ignore-trailing-newline", "Compare trailing newlines strictly")
        .option(
            "--show-stderr <mode>",
            "Print the program's standard error: always, failure, or never",
            parseShowStderr,
        )
        .option("--progress", "Draw the progress bar")
        .option("--no-progress", "Do not draw the progress bar")
        .option("--show-line-numbers", "Number the lines of the input and output tables")
        .option("--no-show-line-numbers", "Do not number the lines")
        .option("-v, --verbose", "Print input and output for passing cases too")
        .option("-s, --submit", "Submit the solution when every test case passes")
        .option("--hot", "Re-run tests when sources, test cases, or configuration change")
        .option("--no-clear", "Do not clear the screen between --hot runs")
        .action(async (source, options) => {
            try {
                const projectRoot = await requireInitializedProject(process.cwd());
                const config = await loadConfig();
                warnIfErrorIgnored(options);

                const execute = async (currentConfig: Config, signal: AbortSignal | undefined) => {
                    const runOptions: RunTestsOptions = {
                        projectRoot,
                        config: currentConfig,
                        cwd: process.cwd(),
                        source,
                        language: options.language,
                        jobs: options.jobs,
                        parallel: options.parallel,
                        timeoutSeconds: options.timeout,
                        memoryMiB: options.memory,
                        filters: options.filter,
                        onlyFail: options.onlyFail,
                        cache: options.cache,
                        errorExponent:
                            options.error === true ? currentConfig.test.error : options.error,
                        interactive: options.interactive,
                        judge: options.judge,
                        ignoreTrailingSpace: options.ignoreTrailingSpace,
                        ignoreTrailingNewline: options.ignoreTrailingNewline,
                        showStderr: options.showStderr,
                        progress: options.progress,
                        osc: options.progress === false ? false : currentConfig.progress.osc,
                        lineNumbers: options.showLineNumbers,
                        verbose: options.verbose,
                        stdout: process.stdout,
                        stderr: process.stderr,
                        ...(signal === undefined ? {} : { signal }),
                    };
                    return await runTests(runOptions);
                };

                if (options.hot !== true) {
                    const result = await execute(config, undefined);
                    process.exitCode = result.exitCode;
                    const submitted = await maybeSubmitAfterTests(result, options.submit, {
                        projectRoot,
                        config,
                        cwd: process.cwd(),
                        source,
                        language: options.language,
                        progress: options.progress,
                    });
                    if (submitted?.exitCode !== undefined) {
                        process.exitCode = submitted.exitCode;
                    }
                    return;
                }

                const targets = await resolveTestWatchTargets({
                    projectRoot,
                    config,
                    cwd: process.cwd(),
                    interactive: options.interactive,
                    judge: options.judge,
                });
                const watched = await runWatchedTests({
                    targets,
                    clearOnRun: options.clear !== false,
                    stdout: process.stdout,
                    stderr: process.stderr,
                    handleSignals: true,
                    shouldStop: (accepted) => accepted === true,
                    run: async (signal) => {
                        const currentConfig = await loadConfig();
                        const result = await execute(currentConfig, signal);
                        const submitted = await maybeSubmitAfterTests(result, options.submit, {
                            projectRoot,
                            config: currentConfig,
                            cwd: process.cwd(),
                            source,
                            language: options.language,
                            progress: options.progress,
                            signal,
                        });
                        return isAcceptedSubmissionResult(submitted);
                    },
                });
                process.exitCode = watched.exitCode;
            } catch (error) {
                consola.error(error instanceof Error ? error.message : String(error));
                process.exitCode = 1;
            }
        });
}
