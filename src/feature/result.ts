import { Command, InvalidArgumentError } from "@commander-js/extra-typings";
import { consola } from "consola";

import { loadConfig, type Config } from "@/lib/project/config";
import { readProblemMetadata } from "@/lib/project/problem-metadata";
import { requireInitializedProject } from "@/lib/project/project";
import { readSubmissionRecords } from "@/lib/project/submission-record";
import {
    fetchLatestSubmissions,
    fetchTrackedSubmission,
    isAcceptedVerdict,
    isSubmissionPending,
    resolveSubmissionReference,
    trackedPlatformNames,
    type TrackedSubmission,
} from "@/lib/result/track";
import { createOscProgress, type OscSetting } from "@/lib/util/osc";
import type { ProgressStream } from "@/lib/util/progress";

function parsePositiveSeconds(value: string): number {
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new InvalidArgumentError(`Expected a positive number of seconds, got "${value}".`);
    }
    return parsed;
}

/** JSON representation of one submission outcome. */
export function outcomeToJson(outcome: TrackedSubmission): Record<string, unknown> {
    return {
        platform: outcome.platform,
        problemUrl: outcome.problemUrl ?? null,
        contestUrl: outcome.contestUrl ?? null,
        submission: {
            id: outcome.submission.id,
            url: outcome.submission.url,
            verdict: outcome.submission.verdict,
            language: outcome.submission.language ?? null,
            submittedAt: outcome.submission.submittedAt ?? null,
            timeMs: outcome.submission.timeMs ?? null,
            memoryKb: outcome.submission.memoryKb ?? null,
        },
    };
}

/** Human-readable representation of one submission outcome. */
export function formatOutcome(outcome: TrackedSubmission): string {
    const { submission } = outcome;
    const dash = (value: string | number | undefined): string =>
        value === undefined || value === "" ? "-" : String(value);
    return [
        `Platform: ${trackedPlatformNames[outcome.platform]}`,
        `ID: ${submission.id}`,
        `URL: ${submission.url}`,
        `Verdict: ${dash(submission.verdict)}`,
        `Language: ${dash(submission.language)}`,
        `Submitted: ${dash(submission.submittedAt)}`,
        `Time: ${submission.timeMs === undefined ? "-" : `${submission.timeMs} ms`}`,
        `Memory: ${submission.memoryKb === undefined ? "-" : `${submission.memoryKb} KB`}`,
        `Problem: ${dash(outcome.problemUrl)}`,
        `Contest: ${dash(outcome.contestUrl)}`,
    ].join("\n");
}

/** Aligned table of the latest submissions for the current problem or contest. */
export function formatOutcomeList(outcomes: readonly TrackedSubmission[]): string {
    if (outcomes.length === 0) {
        return "No submissions found.";
    }
    const dash = (value: string | undefined): string =>
        value === undefined || value === "" ? "-" : value;
    const rows = outcomes.map((outcome) => ({
        id: dash(outcome.submission.id),
        verdict: dash(outcome.submission.verdict),
        language: dash(outcome.submission.language),
        submittedAt: dash(outcome.submission.submittedAt),
        url: dash(outcome.submission.url),
    }));
    const headers = {
        id: "ID",
        verdict: "VERDICT",
        language: "LANGUAGE",
        submittedAt: "SUBMITTED",
        url: "URL",
    };
    const widths = {
        id: Math.max(headers.id.length, ...rows.map((row) => row.id.length)),
        verdict: Math.max(headers.verdict.length, ...rows.map((row) => row.verdict.length)),
        language: Math.max(headers.language.length, ...rows.map((row) => row.language.length)),
        submittedAt: Math.max(
            headers.submittedAt.length,
            ...rows.map((row) => row.submittedAt.length),
        ),
    };
    const formatRow = (row: typeof headers): string =>
        `${row.id.padEnd(widths.id)}  ${row.verdict.padEnd(widths.verdict)}  ${row.language.padEnd(widths.language)}  ${row.submittedAt.padEnd(widths.submittedAt)}  ${row.url}`;
    return [formatRow(headers), ...rows.map((row) => formatRow(row))].join("\n");
}

/** Write a single outcome as JSON or human-readable text. */
export function writeOutcome(
    outcome: TrackedSubmission,
    options: { json: boolean; stdout: ProgressStream },
): void {
    const text = options.json
        ? JSON.stringify(outcomeToJson(outcome), null, 2)
        : formatOutcome(outcome);
    options.stdout.write(`${text}\n`);
}

export interface WatchSubmissionOptions {
    fetch: () => Promise<TrackedSubmission>;
    timeoutSeconds?: number;
    json?: boolean;
    stdout?: ProgressStream;
    stderr?: ProgressStream;
    /** `false` disables both the OSC progress and status output. */
    progress?: boolean;
    osc?: OscSetting;
    /** Injectable for tests; defaults to wall-clock timers. */
    sleep?: (milliseconds: number) => Promise<void>;
    now?: () => number;
    /** Aborts the watch as if Ctrl-C was pressed. */
    signal?: AbortSignal;
    /** Register a process SIGINT handler; defaults to true. */
    handleSignals?: boolean;
}

export interface WatchSubmissionResult {
    exitCode: 0 | 2 | 130;
    outcome?: TrackedSubmission;
    interrupted?: boolean;
}

const initialPollDelayMs = 2_000;
const maximumPollDelayMs = 10_000;

async function interruptibleSleepExternal(
    wait: (milliseconds: number) => Promise<void>,
    milliseconds: number,
    done: () => void,
): Promise<void> {
    try {
        await wait(milliseconds);
    } catch {
        // The wake signal ends the wait even when an injected sleep rejects.
    } finally {
        done();
    }
}

/**
 * Wait for a submission's verdict to settle.
 *
 * Polls with a 2-second delay that backs off to at most 10 seconds. Returns
 * exit code 0 for Accepted, 2 for a settled non-Accepted verdict, and 130 on
 * interrupt; fetch errors and timeouts propagate to the caller.
 */
export async function watchSubmission(
    options: WatchSubmissionOptions,
): Promise<WatchSubmissionResult> {
    const stdout = options.stdout ?? process.stdout;
    const stderr = options.stderr ?? process.stderr;
    const sleep =
        options.sleep ??
        ((milliseconds: number) =>
            new Promise<void>((resolve) => {
                setTimeout(resolve, milliseconds);
            }));
    const now = options.now ?? (() => Date.now());
    const osc = createOscProgress({
        setting: options.progress === false ? false : (options.osc ?? "auto"),
        stream: stderr,
    });

    let interrupted = false;
    let wake: (() => void) | undefined;
    const interrupt = (): void => {
        interrupted = true;
        wake?.();
    };

    const abortListener = (): void => interrupt();
    if (options.signal !== undefined) {
        if (options.signal.aborted) {
            interrupted = true;
        } else {
            options.signal.addEventListener("abort", abortListener);
        }
    } else if (options.handleSignals !== false) {
        process.once("SIGINT", interrupt);
    }

    const interruptibleSleep = async (milliseconds: number): Promise<void> => {
        if (interrupted) {
            return;
        }
        await new Promise<void>((resolve) => {
            let settled = false;
            let timer: ReturnType<typeof setTimeout> | undefined;
            const done = (): void => {
                if (settled) {
                    return;
                }
                settled = true;
                if (timer !== undefined) {
                    clearTimeout(timer);
                }
                wake = undefined;
                resolve();
            };
            wake = done;
            if (options.sleep !== undefined) {
                void interruptibleSleepExternal(sleep, milliseconds, done);
            } else {
                timer = setTimeout(done, milliseconds);
            }
        });
    };

    const startedAt = now();
    const timeoutMs =
        options.timeoutSeconds === undefined ? undefined : options.timeoutSeconds * 1000;
    let delayMs = initialPollDelayMs;
    let lastReportedVerdict: string | undefined;
    let lastSubmissionId: string | undefined;
    const timeoutError = (): Error =>
        new Error(
            `Timed out after ${options.timeoutSeconds} second(s) waiting for submission ${lastSubmissionId ?? "(unknown)"} to finish judging.`,
        );

    try {
        while (true) {
            if (interrupted) {
                return { exitCode: 130, interrupted: true };
            }
            const outcome = await options.fetch();
            if (interrupted) {
                return { exitCode: 130, interrupted: true };
            }
            if (!isSubmissionPending(outcome)) {
                osc.clear();
                writeOutcome(outcome, { json: options.json === true, stdout });
                return {
                    exitCode: isAcceptedVerdict(outcome.submission.verdict) ? 0 : 2,
                    outcome,
                };
            }

            lastSubmissionId = outcome.submission.id;
            osc.indeterminate();
            if (outcome.submission.verdict !== lastReportedVerdict) {
                lastReportedVerdict = outcome.submission.verdict;
                if (options.progress !== false) {
                    stderr.write(
                        `Waiting for submission ${outcome.submission.id}... (${outcome.submission.verdict})\n`,
                    );
                }
            }

            if (timeoutMs !== undefined) {
                const remaining = timeoutMs - (now() - startedAt);
                if (remaining <= 0) {
                    throw timeoutError();
                }
                await interruptibleSleep(Math.min(delayMs, remaining));
            } else {
                await interruptibleSleep(delayMs);
            }
            if (interrupted) {
                return { exitCode: 130, interrupted: true };
            }
            if (timeoutMs !== undefined && now() - startedAt >= timeoutMs) {
                throw timeoutError();
            }
            delayMs = Math.min(maximumPollDelayMs, delayMs * 2);
        }
    } finally {
        osc.clear();
        if (options.signal !== undefined) {
            options.signal.removeEventListener("abort", abortListener);
        } else if (options.handleSignals !== false) {
            process.off("SIGINT", interrupt);
        }
    }
}

export interface RunResultOptions {
    projectRoot: string;
    config: Config;
    argument?: string;
    watch?: boolean;
    timeoutSeconds?: number;
    json?: boolean;
    progress?: boolean;
    stdout?: ProgressStream;
    stderr?: ProgressStream;
    signal?: AbortSignal;
    sleep?: (milliseconds: number) => Promise<void>;
    now?: () => number;
}

export interface RunResultOutcome {
    exitCode: number;
    interrupted?: boolean;
}

/** Run `neoj result` and return the process exit code to report. */
export async function runResult(options: RunResultOptions): Promise<RunResultOutcome> {
    const stdout = options.stdout ?? process.stdout;
    const stderr = options.stderr ?? process.stderr;
    if (options.timeoutSeconds !== undefined && options.watch !== true) {
        throw new Error("--timeout requires --watch.");
    }
    if (options.watch === true && options.argument === undefined) {
        throw new Error(
            "--watch requires a submission ID or URL. Run without arguments to list recent submissions instead.",
        );
    }

    const oscSetting: OscSetting = options.config.progress.osc;
    if (options.argument === undefined) {
        const metadata = await readProblemMetadata(options.projectRoot);
        const records = await readSubmissionRecords(options.projectRoot);
        const outcomes = await fetchLatestSubmissions({ metadata, records });
        if (options.json === true) {
            stdout.write(`${JSON.stringify(outcomes.map(outcomeToJson), null, 2)}\n`);
        } else {
            stdout.write(`${formatOutcomeList(outcomes)}\n`);
        }
        return { exitCode: 0 };
    }

    const metadata = await readProblemMetadata(options.projectRoot);
    const records = await readSubmissionRecords(options.projectRoot);
    const reference = resolveSubmissionReference(options.argument, { metadata, records });

    if (options.watch === true) {
        const watched = await watchSubmission({
            fetch: () => fetchTrackedSubmission(reference),
            timeoutSeconds: options.timeoutSeconds,
            json: options.json === true,
            stdout,
            stderr,
            progress: options.progress !== false,
            osc: options.progress === false ? false : oscSetting,
            sleep: options.sleep,
            now: options.now,
            signal: options.signal,
            handleSignals: options.signal === undefined,
        });
        return { exitCode: watched.exitCode, interrupted: watched.interrupted };
    }

    const outcome = await fetchTrackedSubmission(reference);
    writeOutcome(outcome, { json: options.json === true, stdout });
    return { exitCode: 0 };
}

export function createResultCommand(): Command<[string | undefined]> {
    return new Command("result")
        .alias("res")
        .description("Show recent submissions or track a submission's judge result")
        .argument("[id|url]", "Submission ID or URL (omit to list your latest five)")
        .option("--watch", "Wait until the submission verdict settles")
        .option("--timeout <seconds>", "Seconds to wait with --watch", parsePositiveSeconds)
        .option("--json", "Print machine-readable JSON")
        .option("--progress", "Show progress status and emit OSC 9;4 progress reports")
        .option("--no-progress", "Do not show progress status or emit OSC 9;4 reports")
        .action(async (argument, options) => {
            try {
                const projectRoot = await requireInitializedProject(process.cwd());
                const config = await loadConfig();
                const controller = new AbortController();
                const abort = (): void => controller.abort();
                if (options.watch === true) {
                    process.once("SIGINT", abort);
                }
                try {
                    const result = await runResult({
                        projectRoot,
                        config,
                        argument,
                        watch: options.watch,
                        timeoutSeconds: options.timeout,
                        json: options.json,
                        progress: options.progress,
                        stdout: process.stdout,
                        stderr: process.stderr,
                        signal: options.watch === true ? controller.signal : undefined,
                    });
                    if (result.exitCode !== 0) {
                        process.exitCode = result.exitCode;
                    }
                } finally {
                    process.off("SIGINT", abort);
                }
            } catch (error) {
                consola.error(error instanceof Error ? error.message : String(error));
                process.exitCode = 1;
            }
        });
}
