import { Command, InvalidArgumentError } from "@commander-js/extra-typings";
import { consola } from "consola";

import { problemNameKey, readProblemTitles } from "@/lib/cache/names";
import { displayWidth } from "@/lib/judge/judge";
import { loadConfig, type Config } from "@/lib/project/config";
import { readProblemMetadata } from "@/lib/project/problem-metadata";
import { requireInitializedProject } from "@/lib/project/project";
import { readSubmissionRecords } from "@/lib/project/submission-record";
import { lookupLanguageLabel, resolveLanguageLabels } from "@/lib/result/names";
import {
    fetchLatestSubmissions,
    fetchTrackedSubmission,
    isAcceptedVerdict,
    isSubmissionPending,
    resolveSubmissionReference,
    trackedPlatformNames,
    type LatestSubmissions,
    type TrackedSubmission,
} from "@/lib/result/track";
import { createAnsiStyles, supportsColor, type AnsiStyles } from "@/lib/util/ansi";
import { maxValue } from "@/lib/util/numbers";
import { createOscProgress, type OscSetting } from "@/lib/util/osc";
import type { ProgressStream } from "@/lib/util/progress";
import { createSpinner, type Spinner } from "@/lib/util/spinner";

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

function dashText(value: string | number | undefined): string {
    return value === undefined || value === "" ? "-" : String(value);
}

function padTwoDigits(value: number): string {
    return String(value).padStart(2, "0");
}

function formatSubmittedAt(value: string | undefined): string {
    if (value === undefined || value === "") {
        return "-";
    }
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
        return value;
    }
    return `${date.getFullYear()}-${padTwoDigits(date.getMonth() + 1)}-${padTwoDigits(date.getDate())} ${padTwoDigits(date.getHours())}:${padTwoDigits(date.getMinutes())}:${padTwoDigits(date.getSeconds())}`;
}

function padEndDisplay(text: string, width: number): string {
    return `${text}${" ".repeat(Math.max(0, width - displayWidth(text)))}`;
}

function styleVerdict(outcome: TrackedSubmission, styles: AnsiStyles): string {
    const verdict = dashText(outcome.submission.verdict);
    if (verdict === "-") {
        return styles.dim(verdict);
    }
    if (outcome.pending) {
        return styles.yellow(verdict);
    }
    return isAcceptedVerdict(verdict) ? styles.green(verdict) : styles.red(verdict);
}

function problemNameFromOptions(
    outcome: TrackedSubmission,
    problemName: string | undefined,
): string {
    const trimmed = problemName?.trim();
    if (trimmed !== undefined && trimmed !== "") {
        return trimmed;
    }
    return problemFallbackLabel(outcome);
}

async function resolveOutcomeProblemName(
    outcome: TrackedSubmission,
    options: {
        recordedUrl?: string;
        recordedTitle?: string;
        cacheDirectory?: string;
    } = {},
): Promise<string | undefined> {
    const url = outcome.problemUrl;
    if (url === undefined || url === "") {
        return undefined;
    }
    const titles = await readProblemTitles(
        outcome.platform,
        options.cacheDirectory === undefined ? {} : { cacheDirectory: options.cacheDirectory },
    );
    const cached = titles[problemNameKey(url)]?.trim();
    if (cached !== undefined && cached !== "") {
        return cached;
    }
    if (
        options.recordedUrl !== undefined &&
        options.recordedTitle !== undefined &&
        problemNameKey(options.recordedUrl) === problemNameKey(url)
    ) {
        const recorded = options.recordedTitle.trim();
        if (recorded !== "") {
            return recorded;
        }
    }
    return undefined;
}

/** Human-readable representation of one submission outcome. */
export function formatOutcome(
    outcome: TrackedSubmission,
    options: { styles?: AnsiStyles; languageLabel?: string; problemName?: string } = {},
): string {
    const styles = options.styles ?? createAnsiStyles(false);
    const { submission } = outcome;
    const problemName = problemNameFromOptions(outcome, options.problemName);
    const rows: Array<{ label: string; value: string; style?: (text: string) => string }> = [
        { label: "Platform", value: trackedPlatformNames[outcome.platform] },
        { label: "ID", value: submission.id },
        { label: "URL", value: submission.url, style: (text) => styles.cyan(text) },
        {
            label: "Verdict",
            value: dashText(submission.verdict),
            style: () => styleVerdict(outcome, styles),
        },
        { label: "Language", value: dashText(options.languageLabel ?? submission.language) },
        {
            label: "Submitted",
            value: formatSubmittedAt(submission.submittedAt),
            style: (text) => styles.dim(text),
        },
        {
            label: "Time",
            value: submission.timeMs === undefined ? "-" : `${submission.timeMs} ms`,
        },
        {
            label: "Memory",
            value: submission.memoryKb === undefined ? "-" : `${submission.memoryKb} KB`,
        },
        {
            label: "Problem",
            value: dashText(problemName),
            style: (text) => (text === "-" ? styles.dim(text) : text),
        },
        {
            label: "Problem URL",
            value: dashText(outcome.problemUrl),
            style: (text) => (text === "-" ? styles.dim(text) : styles.cyan(text)),
        },
        {
            label: "Contest",
            value: dashText(outcome.contestUrl),
            style: (text) => (text === "-" ? styles.dim(text) : styles.cyan(text)),
        },
    ];
    const labelWidth = maxValue(
        rows.map((row) => displayWidth(row.label)),
        0,
    );
    const bar = styles.dim("│");
    return rows
        .map((row) => {
            const label = styles.bold(padEndDisplay(row.label, labelWidth));
            const value = row.style === undefined ? row.value : row.style(row.value);
            return `${label} ${bar} ${value}`;
        })
        .join("\n");
}

function problemFallbackLabel(outcome: TrackedSubmission): string {
    const problemUrl = outcome.problemUrl;
    if (problemUrl === undefined || problemUrl === "") {
        return "-";
    }
    try {
        const url = new URL(problemUrl);
        if (outcome.platform === "yukicoder") {
            const match = /^\/problems\/(?:no\/)?(\d+)\/?$/u.exec(url.pathname);
            if (match?.[1] !== undefined) {
                return `No. ${match[1]}`;
            }
        }
        const segments = url.pathname.split("/").filter((segment) => segment.length > 0);
        const last = segments.at(-1);
        if (last !== undefined) {
            try {
                return decodeURIComponent(last);
            } catch {
                return last;
            }
        }
    } catch {
        // Fall through to the raw URL.
    }
    return problemUrl;
}

function problemCell(outcome: TrackedSubmission, titles: Readonly<Record<string, string>>): string {
    const url = outcome.problemUrl;
    if (url !== undefined && url !== "") {
        const title = titles[problemNameKey(url)];
        if (title !== undefined && title !== "") {
            return title;
        }
    }
    return problemFallbackLabel(outcome);
}

function languageCell(
    outcome: TrackedSubmission,
    labels: Readonly<Record<string, string>> | undefined,
): string {
    const raw = outcome.submission.language;
    if (raw === undefined || raw === "") {
        return "-";
    }
    return lookupLanguageLabel(labels, outcome.platform, raw) ?? raw;
}

/** Aligned table of the latest submissions for the current problem or contest. */
export function formatOutcomeList(
    result: LatestSubmissions,
    options: { styles?: AnsiStyles } = {},
): string {
    const styles = options.styles ?? createAnsiStyles(false);
    const scopeTitle = result.scope === "contest" ? "Contest submissions" : "Problem submissions";
    const scopeName =
        result.scopeName !== undefined && result.scopeName !== ""
            ? result.scopeName
            : result.scopeLabel;
    const scopeSuffix = scopeName === undefined || scopeName === "" ? "" : ` (${scopeName})`;
    const title = styles.bold(
        `${trackedPlatformNames[result.platform]} · ${scopeTitle}${scopeSuffix}`,
    );

    if (result.submissions.length === 0) {
        return `${title}\nNo submissions found.`;
    }

    const problemTitles = result.problemTitles ?? {};
    const contestScope = result.scope === "contest";
    const rows = result.submissions.map((outcome) => ({
        id: dashText(outcome.submission.id),
        problem: contestScope ? problemCell(outcome, problemTitles) : "",
        verdict: dashText(outcome.submission.verdict),
        language: languageCell(outcome, result.languageLabels),
        submittedAt: formatSubmittedAt(outcome.submission.submittedAt),
        url: dashText(outcome.submission.url),
        outcome,
    }));
    const columns: Array<{
        key: "id" | "problem" | "verdict" | "language" | "submittedAt" | "url";
        header: string;
    }> = [
        ...(contestScope
            ? [{ key: "problem" as const, header: "PROBLEM" }]
            : [{ key: "id" as const, header: "ID" }]),
        { key: "verdict", header: "VERDICT" },
        { key: "language", header: "LANGUAGE" },
        { key: "submittedAt", header: "SUBMITTED" },
        { key: "url", header: "URL" },
    ];
    const widths = columns.map((column) =>
        maxValue(
            rows.map((row) => displayWidth(row[column.key])),
            displayWidth(column.header),
        ),
    );
    const bar = ` ${styles.dim("│")} `;
    const headerLine = columns
        .map((column, index) => styles.bold(padEndDisplay(column.header, widths[index] ?? 0)))
        .join(bar);
    const separator = styles.dim(widths.map((width) => "─".repeat(width)).join("─┼─"));
    const rowLines = rows.map((row) => {
        const cells: string[] = [];
        let widthIndex = 0;
        if (contestScope) {
            cells.push(padEndDisplay(row.problem, widths[widthIndex++] ?? 0));
        } else {
            cells.push(padEndDisplay(row.id, widths[widthIndex++] ?? 0));
        }
        const verdict = styleVerdict(row.outcome, styles);
        cells.push(
            `${verdict}${" ".repeat(Math.max(0, (widths[widthIndex++] ?? 0) - displayWidth(row.verdict)))}`,
        );
        cells.push(padEndDisplay(row.language, widths[widthIndex++] ?? 0));
        cells.push(styles.dim(padEndDisplay(row.submittedAt, widths[widthIndex++] ?? 0)));
        cells.push(styles.cyan(row.url));
        return cells.join(bar);
    });

    return [title, headerLine, separator, ...rowLines].join("\n");
}

/** Write a single outcome as JSON or human-readable text. */
export function writeOutcome(
    outcome: TrackedSubmission,
    options: {
        json: boolean;
        stdout: ProgressStream;
        languageLabel?: string;
        problemName?: string;
    },
): void {
    const text = options.json
        ? JSON.stringify(outcomeToJson(outcome), null, 2)
        : formatOutcome(outcome, {
              styles: createAnsiStyles(supportsColor(options.stdout)),
              ...(options.languageLabel === undefined
                  ? {}
                  : { languageLabel: options.languageLabel }),
              ...(options.problemName === undefined ? {} : { problemName: options.problemName }),
          });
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
    /** Overrides the global name cache location, mainly for tests. */
    cacheDirectory?: string;
    /** Recorded problem URL/title that may name the watched submission's problem. */
    problemUrl?: string;
    problemName?: string;
    /** Known language display labels keyed by the raw platform value. */
    languageLabels?: Readonly<Record<string, string>>;
    /** Print a blank line before the settled result table. */
    blankLineBeforeOutcome?: boolean;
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
    const progressEnabled = options.progress !== false;
    let waitingSpinner: Spinner | undefined;
    const stopWaiting = (): void => {
        waitingSpinner?.stop();
        waitingSpinner = undefined;
    };
    const showWaiting = (outcome: TrackedSubmission): void => {
        if (!progressEnabled) {
            return;
        }
        const message = `Waiting for submission ${outcome.submission.id}... (${outcome.submission.verdict})`;
        waitingSpinner ??= createSpinner({ text: message, stream: stderr, enabled: true });
        if (waitingSpinner.enabled) {
            waitingSpinner.setText(message);
        } else {
            stderr.write(`${message}\n`);
        }
    };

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
                stopWaiting();
                osc.clear();
                let languageLabel = lookupLanguageLabel(
                    options.languageLabels,
                    outcome.platform,
                    outcome.submission.language,
                );
                if (
                    options.json !== true &&
                    languageLabel === undefined &&
                    outcome.submission.language !== undefined
                ) {
                    const labels = await resolveLanguageLabels(
                        outcome.platform,
                        [outcome.submission.language],
                        options.cacheDirectory === undefined
                            ? {}
                            : { cacheDirectory: options.cacheDirectory },
                    );
                    languageLabel = lookupLanguageLabel(
                        labels,
                        outcome.platform,
                        outcome.submission.language,
                    );
                }
                const problemName =
                    options.json === true
                        ? undefined
                        : await resolveOutcomeProblemName(outcome, {
                              ...(options.problemUrl === undefined
                                  ? {}
                                  : { recordedUrl: options.problemUrl }),
                              ...(options.problemName === undefined
                                  ? {}
                                  : { recordedTitle: options.problemName }),
                              ...(options.cacheDirectory === undefined
                                  ? {}
                                  : { cacheDirectory: options.cacheDirectory }),
                          });
                if (options.json !== true && options.blankLineBeforeOutcome === true) {
                    stdout.write("\n");
                }
                writeOutcome(outcome, {
                    json: options.json === true,
                    stdout,
                    ...(languageLabel === undefined ? {} : { languageLabel }),
                    ...(problemName === undefined ? {} : { problemName }),
                });
                return {
                    exitCode: isAcceptedVerdict(outcome.submission.verdict) ? 0 : 2,
                    outcome,
                };
            }

            lastSubmissionId = outcome.submission.id;
            osc.indeterminate();
            if (outcome.submission.verdict !== lastReportedVerdict) {
                lastReportedVerdict = outcome.submission.verdict;
                showWaiting(outcome);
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
        stopWaiting();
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
    problemOnly?: boolean;
    stdout?: ProgressStream;
    stderr?: ProgressStream;
    signal?: AbortSignal;
    sleep?: (milliseconds: number) => Promise<void>;
    now?: () => number;
    /** Overrides the global name cache location, mainly for tests. */
    cacheDirectory?: string;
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
        const latest = await fetchLatestSubmissions(
            { metadata, records },
            {
                problemOnly: options.problemOnly === true,
                ...(options.cacheDirectory === undefined
                    ? {}
                    : { cacheDirectory: options.cacheDirectory }),
            },
        );
        if (options.json === true) {
            stdout.write(`${JSON.stringify(latest.submissions.map(outcomeToJson), null, 2)}\n`);
        } else {
            stdout.write(
                `${formatOutcomeList(latest, { styles: createAnsiStyles(supportsColor(stdout)) })}\n`,
            );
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
            ...(metadata?.url === undefined ? {} : { problemUrl: metadata.url }),
            ...(metadata?.title === undefined ? {} : { problemName: metadata.title }),
            ...(options.cacheDirectory === undefined
                ? {}
                : { cacheDirectory: options.cacheDirectory }),
        });
        return { exitCode: watched.exitCode, interrupted: watched.interrupted };
    }

    const outcome = await fetchTrackedSubmission(reference);
    let languageLabel: string | undefined;
    if (options.json !== true && outcome.submission.language !== undefined) {
        const labels = await resolveLanguageLabels(
            outcome.platform,
            [outcome.submission.language],
            options.cacheDirectory === undefined ? {} : { cacheDirectory: options.cacheDirectory },
        );
        languageLabel = lookupLanguageLabel(labels, outcome.platform, outcome.submission.language);
    }
    const problemName =
        options.json === true
            ? undefined
            : await resolveOutcomeProblemName(outcome, {
                  ...(metadata?.url === undefined ? {} : { recordedUrl: metadata.url }),
                  ...(metadata?.title === undefined ? {} : { recordedTitle: metadata.title }),
                  ...(options.cacheDirectory === undefined
                      ? {}
                      : { cacheDirectory: options.cacheDirectory }),
              });
    writeOutcome(outcome, {
        json: options.json === true,
        stdout,
        ...(languageLabel === undefined ? {} : { languageLabel }),
        ...(problemName === undefined ? {} : { problemName }),
    });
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
        .option("--problem", "List only the current problem's submissions instead of the contest")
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
                        problemOnly: options.problem,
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
