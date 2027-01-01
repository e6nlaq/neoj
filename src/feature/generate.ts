import { Command } from "@commander-js/extra-typings";
import { consola } from "consola";

import { parsePositiveInteger } from "@/feature/test";
import { loadConfig } from "@/lib/project/config";
import {
    GenerateInterruptedError,
    runGenerate,
    type GeneratedCase,
    type RunGenerateResult,
    type StressFailure,
} from "@/lib/project/generate";
import { requireInitializedProject } from "@/lib/project/project";

export interface FormatGeneratedCasesOptions {
    inputOnly: boolean;
    /** List the base names instead of only the count above this many cases. */
    listLimit?: number;
    /** Stress mode: candidates tried, including the ones that were discarded. */
    attempts?: number;
}

/** Which kept cases the stress solution failed on, and how. */
function formatStressFailures(
    cases: readonly Pick<GeneratedCase, "baseName" | "stressFailure">[],
    listLimit: number,
): string {
    const failed = cases.filter(
        (
            testCase,
        ): testCase is Pick<GeneratedCase, "baseName"> & { stressFailure: StressFailure } =>
            testCase.stressFailure !== undefined,
    );
    if (failed.length === 0) {
        return "";
    }
    if (failed.length > listLimit) {
        return ` Kept ${failed.length} case(s) where the stress solution failed.`;
    }
    const details = failed
        .map((testCase) => `${testCase.baseName} (${testCase.stressFailure})`)
        .join(", ");
    return ` Kept ${failed.length} case(s) where the stress solution failed: ${details}.`;
}

/** The success message for a finished run. */
export function formatGeneratedCases(
    cases: readonly Pick<GeneratedCase, "baseName" | "stressFailure">[],
    options: FormatGeneratedCasesOptions,
): string {
    const listLimit = options.listLimit ?? 10;
    const noun = options.inputOnly ? "input file(s)" : "test case(s)";
    const tried = options.attempts === undefined ? "" : ` Tried ${options.attempts} candidate(s).`;
    const failures = formatStressFailures(cases, listLimit);
    if (cases.length === 0) {
        return `Created no ${noun}.${tried}${failures}`;
    }
    if (cases.length <= listLimit) {
        const names = cases.map((testCase) => testCase.baseName).join(", ");
        return `Created ${cases.length} ${noun}: ${names}.${tried}${failures}`;
    }

    return `Created ${cases.length} ${noun}.${tried}${failures}`;
}

export interface FormatStressStoppedOptions {
    timeoutSeconds: number;
    listLimit?: number;
}

/** The warning shown when `--stress` stops before it saves the requested count. */
export function formatStressStopped(
    result: RunGenerateResult,
    options: FormatStressStoppedOptions,
): string {
    const listLimit = options.listLimit ?? 10;
    const count = result.cases.length;
    const kept =
        count === 0
            ? "no test case was kept"
            : count <= listLimit
              ? `kept ${count} test case(s): ${result.cases.map((testCase) => testCase.baseName).join(", ")}`
              : `kept ${count} test case(s)`;
    const tried = result.attempts ?? 0;
    const failures = formatStressFailures(result.cases, listLimit);

    return `Stopped after ${options.timeoutSeconds} s without a new differing case: ${kept}. Tried ${tried} candidate(s).${failures} Raise generate.stress_timeout to search longer.`;
}

export function createGenerateCommand(): Command {
    return new Command("generate")
        .alias("g")
        .description("Generate random test cases with a generator and a naive solution")
        .option("-i, --input", "Only create input files; do not run the naive solution")
        .option(
            "-s, --stress [source]",
            "Only keep cases whose output differs from this solution or alias (default: source.default)",
        )
        .option(
            "-c, --count <count>",
            "Number of test cases to generate (default: generate.count)",
            parsePositiveInteger,
        )
        .option("-J, --jobs <count>", "Number of cases to generate at once", parsePositiveInteger)
        .option("--no-parallel", "Generate one case at a time")
        .option("--cache", "Keep compiled binaries in .neoj/build and reuse them")
        .option("--no-cache", "Delete the build directory after the run")
        .option("--progress", "Draw the progress bar")
        .option("--no-progress", "Do not draw the progress bar")
        .action(async (options) => {
            const controller = new AbortController();
            const abort = () => controller.abort();
            process.on("SIGINT", abort);
            process.on("SIGTERM", abort);
            try {
                const projectRoot = await requireInitializedProject(process.cwd());
                const config = await loadConfig();
                const result = await runGenerate({
                    projectRoot,
                    config,
                    inputOnly: options.input,
                    stress: options.stress,
                    count: options.count,
                    jobs: options.jobs,
                    parallel: options.parallel,
                    cache: options.cache,
                    progress: options.progress,
                    osc: options.progress === false ? false : config.progress.osc,
                    signal: controller.signal,
                    stderr: process.stderr,
                });
                if (result.stressTimedOut === true) {
                    consola.warn(
                        formatStressStopped(result, {
                            timeoutSeconds: config.generate.stress_timeout,
                        }),
                    );
                } else {
                    consola.success(
                        formatGeneratedCases(result.cases, {
                            inputOnly: options.input === true,
                            attempts: result.attempts,
                        }),
                    );
                }
            } catch (error) {
                if (error instanceof GenerateInterruptedError) {
                    consola.warn(error.message);
                    process.exitCode = 130;
                } else {
                    consola.error(error instanceof Error ? error.message : String(error));
                    process.exitCode = 1;
                }
            } finally {
                process.removeListener("SIGINT", abort);
                process.removeListener("SIGTERM", abort);
            }
        });
}
