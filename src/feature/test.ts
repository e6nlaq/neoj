import { Command, InvalidArgumentError } from "@commander-js/extra-typings";
import { consola } from "consola";

import { runSubmit, type SubmitResult } from "@/feature/submit";
import { errorExponentBounds, resolveErrorExponent } from "@/lib/judge/judge";
import { runTests } from "@/lib/judge/test-runner";
import {
    loadConfig,
    showStderrModes,
    type Config,
    type ShowStderrMode,
} from "@/lib/project/config";
import { requireInitializedProject } from "@/lib/project/project";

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
        .action(async (source, options) => {
            try {
                const projectRoot = await requireInitializedProject(process.cwd());
                const config = await loadConfig();
                warnIfErrorIgnored(options);
                const result = await runTests({
                    projectRoot,
                    config,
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
                    errorExponent: options.error === true ? config.test.error : options.error,
                    interactive: options.interactive,
                    judge: options.judge,
                    ignoreTrailingSpace: options.ignoreTrailingSpace,
                    ignoreTrailingNewline: options.ignoreTrailingNewline,
                    showStderr: options.showStderr,
                    progress: options.progress,
                    lineNumbers: options.showLineNumbers,
                    verbose: options.verbose,
                    stdout: process.stdout,
                    stderr: process.stderr,
                });
                process.exitCode = result.exitCode;
                await maybeSubmitAfterTests(result, options.submit, {
                    projectRoot,
                    config,
                    cwd: process.cwd(),
                    source,
                    language: options.language,
                });
            } catch (error) {
                consola.error(error instanceof Error ? error.message : String(error));
                process.exitCode = 1;
            }
        });
}
