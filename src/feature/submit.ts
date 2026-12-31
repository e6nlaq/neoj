import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";

import { Command, InvalidArgumentError } from "@commander-js/extra-typings";
import { confirm } from "@inquirer/prompts";
import {
    AtCoderClient,
    AtCoderTurnstileError,
    buildAtCoderContestUrl,
    buildAtCoderSubmitUrl,
    parseAtCoderContestUrl,
    parseAtCoderTask,
    type AtCoderSubmitPage,
} from "@neoj/api/atcoder";
import { buildCodeforcesSubmitUrl, extractCodeforcesProblemRoute } from "@neoj/api/codeforces";
import {
    buildMofeContestUrl,
    MofeApiError,
    MofeClient,
    parseMofeContestUrl,
    parseMofeProblemRoute,
} from "@neoj/api/mofe";
import type { ProblemKey } from "@neoj/api/problem";
import {
    buildShareOjContestUrl,
    buildShareOjSubmissionUrl,
    decodeShareOjShortId,
    parseShareOjContestProblemUrl,
    parseShareOjContestUrl,
    parseShareOjProblemId,
    ShareOjApiError,
    ShareOjClient,
    type ShareOjSubmission,
} from "@neoj/api/shareoj";
import { YukicoderClient } from "@neoj/api/yukicoder";
import { consola } from "consola";

import { getAtCoderSession, loginToAtCoder } from "@/feature/login/atcoder";
import { getMofeAuth, loginToMofe, resolveMofeAuth, toMofeAuthHeaders } from "@/feature/login/mofe";
import { getShareOjAccessToken, loginToShareOj } from "@/feature/login/shareoj";
import { getYukicoderAuth, isYukicoderLoggedIn, loginToYukicoder } from "@/feature/login/yukicoder";
import { findProblemSource } from "@/feature/problem-sources";
import { watchSubmission } from "@/feature/result";
import { readAuth } from "@/lib/auth";
import { formatLanguageName } from "@/lib/cache/names";
import {
    detectLanguage,
    expandTokens,
    readLanguages,
    resolveTestSource,
    type ResolvedSource,
    type TestLanguage,
} from "@/lib/judge/test-runner";
import { isPlatformName, type PlatformName } from "@/lib/platform";
import { loadConfig, type Config, type FallbackSetting } from "@/lib/project/config";
import type { ProblemMetadata } from "@/lib/project/problem-metadata";
import { blankPlatformName, readProblemMetadata } from "@/lib/project/problem-metadata";
import { requireInitializedProject } from "@/lib/project/project";
import {
    isTrackedPlatform,
    saveSubmissionRecord,
    type SubmissionRecord,
    type TrackedPlatform,
} from "@/lib/project/submission-record";
import {
    fetchTrackedSubmission,
    type ResolvedSubmissionReference,
    type TrackedSubmission,
} from "@/lib/result/track";
import { formatSourceLimit, sourceLimitBytes } from "@/lib/source-limit";
import {
    runBridgeSubmission,
    type BridgeSubmission,
    type RunBridgeSubmissionOptions,
} from "@/lib/submit-bridge/bridge";
import { createAnsiStyles, supportsColor, type AnsiStyles } from "@/lib/util/ansi";
import { openInBrowser } from "@/lib/util/browser";
import { formatBytes } from "@/lib/util/bytes";
import { copyToClipboard } from "@/lib/util/clipboard";
import { runCommand } from "@/lib/util/command-runner";
import { hasErrorCode } from "@/lib/util/errors";
import { createOscProgress, type OscSetting } from "@/lib/util/osc";
import type { ProgressStream } from "@/lib/util/progress";
import { withSpinner } from "@/lib/util/spinner";

import { version } from "../../package.json";

export type SubmitPlatform = PlatformName;

export interface SubmitLanguageCandidate {
    id: string;
    name: string;
    group?: string;
    version?: string;
}

export interface SubmissionResult {
    /** Missing when the submission succeeded but its ID could not be read yet. */
    submissionId: string | undefined;
    submissionUrl: string;
}

export interface SubmissionTarget {
    platform: SubmitPlatform;
    displayName: string;
    /** Fetch submission metadata and return warnings such as Turnstile. */
    prepare(): Promise<string[]>;
    getLanguages(): Promise<SubmitLanguageCandidate[]>;
    submit(source: string, languageId: string): Promise<SubmissionResult>;
}

export interface CreateTargetInput {
    platform: SubmitPlatform;
    problemUrl: string;
    displayName: string;
    config: Config;
    /** The problem key recorded at download time (ShareOJ contest URLs). */
    problemKey?: ProblemKey;
    /** Warning sink, so platform warnings reach the caller's injected handler. */
    warn?: (message: string) => void;
}

export interface SubmitDependencies {
    confirm?: (options: { message: string; default: boolean }) => Promise<boolean>;
    copyToClipboard?: (text: string) => Promise<boolean>;
    openInBrowser?: (url: string) => Promise<boolean>;
    sleep?: (milliseconds: number) => Promise<void>;
    warn?: (message: string) => void;
    info?: (message: string) => void;
    createTarget?: (input: CreateTargetInput) => Promise<SubmissionTarget | undefined>;
    /** Replace the browser bridge in tests. */
    bridge?: (options: RunBridgeSubmissionOptions) => Promise<BridgeSubmission>;
}

export interface WaitBeforeSubmitOptions {
    stream?: ProgressStream;
    sleep?: (milliseconds: number) => Promise<void>;
    intervalMs?: number;
    /** `false` hides the countdown bar; the full wait still elapses. */
    progress?: boolean;
    /** Emit OSC 9;4 progress reports while counting down. */
    osc?: OscSetting;
    /** Environment used to detect supported terminals for `osc = "auto"`. */
    env?: NodeJS.ProcessEnv;
}

export interface PrepareSubmissionOptions {
    projectRoot: string;
    source: ResolvedSource;
    language: TestLanguage;
    timeoutSeconds: number;
    /** Cap for the command's stdout and stderr; defaults to 8 MiB. */
    outputLimitBytes?: number;
    platform: string;
    problemUrl: string;
    /** Where the presubmit spinner draws; defaults to standard error. */
    stderr?: ProgressStream;
    /** `false` disables the presubmit spinner and their OSC reports. */
    progress?: boolean;
    /** Emit OSC 9;4 progress reports while the presubmit command runs. */
    osc?: OscSetting;
}

/** The contest page a problem belongs to, when it can be derived reliably. */
function submissionContestUrl(input: {
    platform: TrackedPlatform;
    problemUrl: string;
    metadata?: ProblemMetadata;
}): string | undefined {
    const metadataContestUrl = input.metadata?.contestUrl;
    switch (input.platform) {
        case "atcoder": {
            if (metadataContestUrl !== undefined) {
                try {
                    return parseAtCoderContestUrl(metadataContestUrl).url;
                } catch {
                    // Fall back to the contest ID encoded in the problem URL.
                }
            }
            return buildAtCoderContestUrl(input.problemUrl).href;
        }
        case "mofe": {
            if (metadataContestUrl !== undefined) {
                try {
                    return parseMofeContestUrl(metadataContestUrl).url;
                } catch {
                    // Fall back to the contest slug encoded in the problem URL.
                }
            }
            return buildMofeContestUrl(parseMofeProblemRoute(input.problemUrl).contestSlug).href;
        }
        case "shareoj": {
            try {
                return buildShareOjContestUrl(
                    parseShareOjContestProblemUrl(input.problemUrl).contestShortId,
                ).href;
            } catch {
                // A direct problem URL has no contest.
            }
            if (metadataContestUrl !== undefined) {
                try {
                    return parseShareOjContestUrl(metadataContestUrl).url;
                } catch {
                    return undefined;
                }
            }
            return undefined;
        }
        case "yukicoder":
            return metadataContestUrl;
    }
}

/** The record saved in `.neoj/submissions.json` after a successful submission. */
export function buildSubmissionRecord(input: {
    platform: TrackedPlatform;
    submissionId: string;
    submissionUrl: string;
    problemUrl: string;
    metadata?: ProblemMetadata;
    language?: string;
    submittedAt?: Temporal.Instant;
}): SubmissionRecord {
    let contestUrl: string | undefined;
    try {
        contestUrl = submissionContestUrl(input);
    } catch {
        // A malformed platform URL must not prevent recording the submission.
        contestUrl = undefined;
    }
    return {
        platform: input.platform,
        id: input.submissionId,
        url: input.submissionUrl,
        problemUrl: input.problemUrl,
        ...(contestUrl === undefined ? {} : { contestUrl }),
        ...(input.language === undefined ? {} : { language: input.language }),
        ...(input.submittedAt === undefined ? {} : { submittedAt: input.submittedAt.toString() }),
    };
}

function trackingUnavailableError(): Error {
    return new Error(
        'Cannot track this submission because no automatic submission was created. "neoj submit --watch" needs a submission ID returned by the platform; submit from the browser, then run "neoj result <url>".',
    );
}

const defaultPresubmitOutputLimitBytes = 8 * 1024 * 1024;

/** Split submitted text into lines without inventing a line for a final newline. */
export function splitSourceLines(text: string): string[] {
    const normalized = text.replace(/\r\n/gu, "\n").replace(/\r/gu, "\n");
    if (normalized === "") {
        return [];
    }

    const lines = normalized.split("\n");
    if (lines[lines.length - 1] === "") {
        lines.pop();
    }

    return lines;
}

function numberLines(
    lines: readonly string[],
    firstLineNumber: number,
    totalLines: number,
    styles: AnsiStyles,
): string[] {
    const width = String(totalLines).length;
    return lines.map(
        (line, index) =>
            `${styles.dim(String(firstLineNumber + index).padStart(width))} ${styles.dim("│")} ${line}`,
    );
}

/** Render the head and tail of a submission, with real line numbers. */
export function formatSubmitPreview(
    text: string,
    previewLines: number,
    styles: AnsiStyles = createAnsiStyles(false),
): string[] {
    const lines = splitSourceLines(text);
    const limit = Math.max(1, Math.floor(previewLines));
    const total = lines.length;
    if (total === 0) {
        return ["(empty)"];
    }
    if (total <= limit * 2) {
        return numberLines(lines, 1, total, styles);
    }

    return [
        ...numberLines(lines.slice(0, limit), 1, total, styles),
        "...",
        ...numberLines(lines.slice(-limit), total - limit + 1, total, styles),
    ];
}

/** A one-line description of the submitted text's size. */
export function describeSubmissionSize(text: string): string {
    const lines = splitSourceLines(text).length;
    return `${lines} line(s), ${formatBytes(Buffer.byteLength(text, "utf8"))}`;
}

function formatSeconds(seconds: number): string {
    return Number.isInteger(seconds) ? String(seconds) : seconds.toFixed(1);
}

function renderWaitBar(remainingMs: number, totalMs: number): string {
    const width = 20;
    const ratio = totalMs === 0 ? 1 : 1 - remainingMs / totalMs;
    const filled = Math.min(width, Math.max(0, Math.round(ratio * width)));
    const bar = `${"█".repeat(filled)}${"░".repeat(width - filled)}`;
    return `\rSubmitting in ${(remainingMs / 1000).toFixed(1)}s [${bar}]`;
}

/**
 * Wait before submitting. A terminal shows a live bar on standard error; a
 * pipe gets one plain line so captured output stays readable.
 */
export async function waitBeforeSubmit(
    seconds: number,
    options: WaitBeforeSubmitOptions = {},
): Promise<void> {
    if (!(seconds > 0)) {
        return;
    }

    const stream = options.stream ?? process.stderr;
    const sleep =
        options.sleep ??
        ((milliseconds: number) =>
            new Promise<void>((resolve) => {
                setTimeout(resolve, milliseconds);
            }));
    if (stream.isTTY !== true) {
        stream.write(`Waiting ${formatSeconds(seconds)} seconds before submitting...\n`);
        // The wait protects the account even when stderr is captured, so a
        // pipe still waits the full time instead of only printing the notice.
        await sleep(seconds * 1000);
        return;
    }
    if (options.progress === false) {
        await sleep(seconds * 1000);
        return;
    }
    const intervalMs = options.intervalMs ?? 100;
    const totalMs = seconds * 1000;
    let remainingMs = totalMs;
    const osc = createOscProgress({
        setting: options.osc ?? false,
        stream,
        ...(options.env === undefined ? {} : { env: options.env }),
    });

    try {
        while (remainingMs > 0) {
            stream.write(renderWaitBar(remainingMs, totalMs));
            osc.percent(((totalMs - remainingMs) / totalMs) * 100);
            const delay = Math.min(intervalMs, remainingMs);
            await sleep(delay);
            remainingMs -= delay;
        }
    } finally {
        stream.write("\r\u001B[K");
        osc.clear();
    }
}

/** List platform languages in a form suitable for a configuration error. */
function languageCandidateLabel(language: SubmitLanguageCandidate): string {
    const detail = (language.version ?? language.group)?.trim();
    return formatLanguageName({
        name: language.name,
        ...(detail === undefined || detail === "" ? {} : { detail }),
    });
}

export function formatLanguageCandidates(languages: readonly SubmitLanguageCandidate[]): string {
    if (languages.length === 0) {
        return "  (the platform returned no languages)";
    }

    return languages
        .map((language) => {
            const extra = [language.group, language.version].filter(
                (value): value is string => value !== undefined && value !== "",
            );
            const detail = extra.length === 0 ? "" : ` (${extra.join(", ")})`;
            return `  - ${language.id}: ${language.name}${detail}`;
        })
        .join("\n");
}

/**
 * Pick the platform language ID.
 *
 * `--platform-language` wins, then `[languages.<key>.submit]`. When neither is
 * set, the available languages are listed instead of prompting, so scripts can
 * rely on a deterministic failure.
 */
export async function resolveSubmitLanguage(
    language: Pick<TestLanguage, "key" | "submit">,
    platform: string,
    platformLanguage: string | undefined,
    getLanguages: () => Promise<readonly SubmitLanguageCandidate[]>,
): Promise<string> {
    const explicit = platformLanguage?.trim();
    if (explicit !== undefined && explicit !== "") {
        return explicit;
    }

    const configured = language.submit[platform]?.trim();
    if (configured !== undefined && configured !== "") {
        return configured;
    }

    const languages = await getLanguages();
    throw new Error(
        `languages.${language.key}.submit.${platform} is not set. Set it to one of:\n${formatLanguageCandidates(languages)}`,
    );
}

function describeExit(result: { exitCode: number | null; signal: string | null }): string {
    if (result.signal !== null) {
        return `killed by ${result.signal}`;
    }

    return `exit code ${result.exitCode ?? "unknown"}`;
}

function isEmptyOutput(text: string): boolean {
    return text.trim().length === 0;
}

/**
 * Run the language's presubmit command and return the text to submit.
 *
 * Without a presubmit command the source file is submitted unchanged. The
 * original file is never modified: `{outfile}` points into a temporary
 * directory that is removed even when the command fails.
 */
export async function prepareSubmissionSource(options: PrepareSubmissionOptions): Promise<string> {
    const presubmit = options.language.presubmit;
    if (presubmit === undefined) {
        return await readFile(options.source.absolutePath, "utf8");
    }

    const temporaryDirectory = await mkdtemp(join(tmpdir(), "neoj-submit-"));
    const usesOutfile = presubmit.some((token) => token.includes("{outfile}"));
    try {
        const outfile = join(
            temporaryDirectory,
            `submission${extname(options.source.absolutePath)}`,
        );
        const argv = expandTokens(
            presubmit,
            {
                source: options.source.absolutePath,
                outfile,
                outdir: temporaryDirectory,
                dir: options.projectRoot,
                testdir: "",
            },
            `languages.${options.language.key}.presubmit`,
        );
        const result = await withSpinner(
            {
                text: "Running the presubmit command…",
                stream: options.stderr ?? process.stderr,
                enabled: options.progress !== false,
                osc: options.osc ?? false,
            },
            () =>
                runCommand({
                    argv,
                    cwd: options.projectRoot,
                    timeoutMs: options.timeoutSeconds * 1000,
                    outputLimitBytes: options.outputLimitBytes ?? defaultPresubmitOutputLimitBytes,
                    env: {
                        ...process.env,
                        NEOJ_PLATFORM: options.platform,
                        NEOJ_PROBLEM_URL: options.problemUrl,
                        NEOJ_LANGUAGE: options.language.key,
                    },
                }),
        );

        if (result.outputLimitExceeded) {
            throw new Error("The presubmit command produced too much output.");
        }
        if (result.timedOut) {
            throw new Error(
                `The presubmit command timed out after ${formatSeconds(options.timeoutSeconds)} seconds.`,
            );
        }
        if (result.exitCode !== 0) {
            const stderr = result.stderr.trim();
            throw new Error(
                `The presubmit command failed (${describeExit(result)}).${stderr === "" ? "" : `\n${stderr}`}`,
            );
        }

        if (!usesOutfile) {
            if (isEmptyOutput(result.stdout)) {
                throw new Error("The presubmit command produced no output.");
            }
            return result.stdout;
        }

        let outputStat;
        try {
            outputStat = await stat(outfile);
        } catch (error) {
            if (hasErrorCode(error, "ENOENT")) {
                throw new Error(
                    `The presubmit command did not create the output file "${outfile}".`,
                );
            }
            throw error;
        }
        if (!outputStat.isFile()) {
            throw new Error(`The presubmit output "${outfile}" is not a regular file.`);
        }
        if (outputStat.size === 0) {
            throw new Error("The presubmit command produced no output.");
        }

        return await readFile(outfile, "utf8");
    } finally {
        await rm(temporaryDirectory, { recursive: true, force: true });
    }
}

function toSubmitPlatform(name: string): SubmitPlatform {
    if (isPlatformName(name)) {
        return name;
    }

    throw new TypeError(`Submissions are not supported for "${name}".`);
}

/** Warnings that do not need the network. */
export function getOfflineSubmitWarnings(context: {
    platform: SubmitPlatform;
    problemUrl: string;
    metadata: ProblemMetadata;
    now?: Temporal.Instant;
}): string[] {
    if (context.platform !== "atcoder") {
        return [];
    }

    const warnings: string[] = [];
    const { contestId } = parseAtCoderTask(context.problemUrl);
    if (contestId.startsWith("adt_")) {
        warnings.push(
            "This is an AtCoder Daily Training contest, where Turnstile may block automatic submission. If the request is rejected, submit from the browser.",
        );
    }

    const range = context.metadata.contestrange;
    if (range !== undefined) {
        try {
            const now = context.now ?? Temporal.Now.instant();
            const start = Temporal.Instant.from(range.start);
            const end = Temporal.Instant.from(range.end);
            if (
                Temporal.Instant.compare(now, start) < 0 ||
                Temporal.Instant.compare(now, end) > 0
            ) {
                warnings.push(
                    `The contest window is ${range.start} to ${range.end}. Automatic submission outside it may be blocked by Turnstile; if the request is rejected, submit from the browser.`,
                );
            }
        } catch {
            // Malformed metadata should not prevent a submission attempt.
        }
    }

    return warnings;
}

/** Why `neoj submit` refuses to post to AtCoder before sending a request. */
export type AtCoderFallbackReason =
    | { kind: "ended"; endTime: string }
    | { kind: "permanent" }
    | { kind: "not-started"; startTime: string }
    | { kind: "daily-training" };

/**
 * AtCoder marks its permanent contests with a year-3000 end date. At or after
 * this instant, the contest never closes, so the submit form sits behind
 * Cloudflare and an automated POST is almost certainly rejected.
 */
const permanentContestInstant = Temporal.Instant.from("3000-01-01T00:00:00Z");

/**
 * Why automatic AtCoder submission should be skipped without a request.
 *
 * Everything is decided offline from the problem URL and the contest window
 * recorded by `neoj download`; a malformed window is ignored so it cannot stop
 * a submission attempt.
 */
export function getAtCoderFallbackReason(context: {
    problemUrl: string;
    metadata: ProblemMetadata;
    now?: Temporal.Instant;
}): AtCoderFallbackReason | undefined {
    const range = context.metadata.contestrange;
    if (range !== undefined) {
        try {
            const now = context.now ?? Temporal.Now.instant();
            const end = Temporal.Instant.from(range.end);
            if (Temporal.Instant.compare(end, now) < 0) {
                return { kind: "ended", endTime: range.end };
            }
            if (Temporal.Instant.compare(end, permanentContestInstant) >= 0) {
                return { kind: "permanent" };
            }
            const start = Temporal.Instant.from(range.start);
            if (Temporal.Instant.compare(start, now) > 0) {
                return { kind: "not-started", startTime: range.start };
            }
        } catch {
            // Malformed metadata should not prevent a submission attempt.
        }
    }

    if (parseAtCoderTask(context.problemUrl).contestId.startsWith("adt_")) {
        return { kind: "daily-training" };
    }

    return undefined;
}

/** The one-line reason the automated AtCoder submission is skipped. */
export function describeAtCoderFallback(reason: AtCoderFallbackReason): string {
    switch (reason.kind) {
        case "ended":
            return `The AtCoder contest ended at ${reason.endTime}, so automatic submission is likely blocked by Cloudflare. Submit from the browser.`;
        case "permanent":
            return "This is a permanent AtCoder contest (it ends in 3000), so automatic submission is likely blocked by Cloudflare. Submit from the browser.";
        case "not-started":
            return `The AtCoder contest has not started yet (it starts at ${reason.startTime}), so automatic submission cannot work. Submit from the browser after it starts.`;
        case "daily-training":
            return "This is an AtCoder Daily Training contest, where automatic submission is likely blocked by Turnstile/Cloudflare. Submit from the browser.";
    }
}

/** What `neoj submit` does when the platform blocks automated submission. */
export type FallbackPlan = "attempt" | "clip" | "userscript" | "userscript-clip";

/**
 * Resolve the configured fallback and the `--browser` / `--no-browser` flags.
 *
 * `false` attempts the normal submission, `"clip"` copies the text for a manual
 * submission, `"userscript"` hands the text to the browser userscript, and
 * `"userscript-clip"` does the same but copies the text when the bridge fails.
 */
export function resolveFallbackPlan(
    setting: FallbackSetting,
    browser: boolean | undefined,
): FallbackPlan {
    if (browser === true) {
        return "userscript";
    }
    if (browser === false) {
        return setting === false ? "attempt" : "clip";
    }

    return setting === false ? "attempt" : setting;
}

/**
 * Resolve the language ID the userscript must select in the submission form.
 *
 * The bridge does not contact the platform from the CLI, so it cannot list the
 * available languages; the userscript validates the ID against the form and
 * reports the options when it is wrong.
 */
export function resolveBridgeLanguageId(
    language: Pick<TestLanguage, "key" | "submit">,
    platform: "atcoder" | "codeforces",
    platformLanguage: string | undefined,
): string {
    const explicit = platformLanguage?.trim();
    if (explicit !== undefined && explicit !== "") {
        return explicit;
    }

    const configured = language.submit[platform]?.trim();
    if (configured !== undefined && configured !== "") {
        return configured;
    }

    const submitPage = platform === "atcoder" ? "AtCoder" : "Codeforces";
    throw new Error(
        `languages.${language.key}.submit.${platform} is not set. Set it to the ${submitPage} language ID shown on the submission page, or pass --platform-language.`,
    );
}

/** Copy the text to submit to the clipboard for a manual browser submission. */
async function copyForBrowserSubmission(
    content: string,
    warn: (message: string) => void,
    dependencies: SubmitDependencies,
): Promise<void> {
    const copied = await (dependencies.copyToClipboard ?? copyToClipboard)(content);
    if (copied) {
        warn("Copied the source to the clipboard so you can submit it in the browser.");
    } else {
        warn("Could not copy the source to the clipboard.");
    }
}

async function createDefaultTarget(
    input: CreateTargetInput,
): Promise<SubmissionTarget | undefined> {
    if (input.platform === "atcoder") {
        return await createAtCoderTarget(input);
    }
    if (input.platform === "codeforces") {
        throw new Error(describeCodeforcesSubmitUnavailable(input.problemUrl));
    }
    if (input.platform === "mofe") {
        return await createMofeTarget(input);
    }
    if (input.platform === "shareoj") {
        return await createShareOjTarget(input);
    }

    return await createYukicoderTarget(input);
}

/**
 * Why `neoj submit` cannot post to Codeforces on its own.
 *
 * Codeforces answers every automated POST with a redirect to `/`: the form is
 * gated by Cloudflare, which also rejects a browser `User-Agent` from clients
 * it does not trust. The userscript in the browser can post the form instead.
 */
export function describeCodeforcesSubmitUnavailable(problemUrl: string): string {
    const submitUrl = buildCodeforcesSubmitUrl(extractCodeforcesProblemRoute(problemUrl)).href;
    return `Codeforces rejects automated submissions, so "neoj submit" cannot post to it directly. Open ${submitUrl} in your browser and submit from there, or set submit.fallback = "userscript" to submit through the neoj userscript.`;
}

async function createAtCoderTarget(
    input: CreateTargetInput,
): Promise<SubmissionTarget | undefined> {
    const client = new AtCoderClient();
    const auth = await readAuth();
    const savedSession = getAtCoderSession(auth.atcoder);
    let loggedIn = savedSession === undefined ? false : await client.login(savedSession);

    if (!loggedIn) {
        if (!input.config.login.auto_login) {
            throw new Error(
                'Not logged in to AtCoder. Run "neoj login atcoder" or set login.auto_login = true.',
            );
        }

        const accepted = await loginToAtCoder();
        if (!accepted) {
            return undefined;
        }

        const newSession = getAtCoderSession((await readAuth()).atcoder);
        if (newSession === undefined || !(await client.login(newSession))) {
            throw new Error(
                'AtCoder login did not produce a valid session. Run "neoj login atcoder" and try again.',
            );
        }
    }

    let page: AtCoderSubmitPage | undefined;
    return {
        platform: "atcoder",
        displayName: input.displayName,
        async prepare() {
            page = await client.getSubmitPage(input.problemUrl);
            return page.hasTurnstile
                ? [
                      "AtCoder returned a Turnstile challenge on the submit page. Automatic submission may be rejected; if that happens, submit from the browser.",
                  ]
                : [];
        },
        async getLanguages() {
            return (await client.getLanguages(input.problemUrl)).map((language) => ({
                id: language.id,
                name: language.name,
                group: language.group,
            }));
        },
        async submit(source, languageId) {
            return await client.submit(input.problemUrl, languageId, source, page);
        },
    };
}

async function createShareOjTarget(
    input: CreateTargetInput,
): Promise<SubmissionTarget | undefined> {
    const client = new ShareOjClient();
    const auth = await readAuth();
    let token = await getShareOjAccessToken(auth.shareoj, client);

    if (token === undefined) {
        if (!input.config.login.auto_login) {
            throw new Error(
                'Not logged in to ShareOJ. Run "neoj login shareoj" or set login.auto_login = true.',
            );
        }

        const accepted = await loginToShareOj();
        if (!accepted) {
            return undefined;
        }

        token = await getShareOjAccessToken((await readAuth()).shareoj, client);
        if (token === undefined) {
            throw new Error(
                'ShareOJ login did not save a credential. Run "neoj login shareoj" and try again.',
            );
        }
    }
    const accessToken = token;

    // The problem ID is the UUID the API accepted at download time. A direct
    // problem URL can be decoded offline; a contest URL relies on the stored key.
    let problemId: string;
    try {
        problemId =
            input.problemKey !== undefined
                ? decodeShareOjShortId(input.problemKey.slug)
                : parseShareOjProblemId(input.problemUrl);
    } catch {
        throw new Error(
            `Could not determine the ShareOJ problem ID from "${input.problemUrl}". Run "neoj download ${input.problemUrl}" again to record it.`,
        );
    }

    let contestShortId: string | undefined;
    try {
        contestShortId = parseShareOjContestProblemUrl(input.problemUrl).contestShortId;
    } catch {
        contestShortId = undefined;
    }
    const contestId =
        contestShortId === undefined ? undefined : decodeShareOjShortId(contestShortId);

    return {
        platform: "shareoj",
        displayName: input.displayName,
        async prepare() {
            return [];
        },
        async getLanguages() {
            const status = await client.getRuntimeStatus();
            if (status.runtimes.length === 0 && status.maintenance) {
                throw new Error(
                    "ShareOJ is running judge maintenance. No runtimes are available for submissions.",
                );
            }
            if (status.maintenance) {
                (input.warn ?? ((message: string) => consola.warn(message)))(
                    "ShareOJ is running judge maintenance; submissions may be rejected.",
                );
            }

            return status.runtimes.map((runtime) => ({
                id: runtime.id,
                name: runtime.label,
            }));
        },
        async submit(source, languageId) {
            const post = (credential: string) =>
                client.submit(credential, {
                    problemId,
                    contestId,
                    runtime: languageId,
                    source,
                });
            const describe = (error: unknown): Error =>
                describeShareOjSubmissionError(error, input.problemUrl);

            let submission: ShareOjSubmission;
            try {
                submission = await post(accessToken);
            } catch (error) {
                // The access token may have expired since it was read.
                if (!(error instanceof ShareOjApiError) || error.status !== 401) {
                    throw describe(error);
                }
                const renewed = await getShareOjAccessToken((await readAuth()).shareoj, client, {
                    forceRefresh: true,
                });
                if (renewed === undefined) {
                    throw new Error(
                        'The ShareOJ session has expired. Run "neoj login shareoj" and try again.',
                        { cause: error },
                    );
                }
                try {
                    submission = await post(renewed);
                } catch (retryError) {
                    throw describe(retryError);
                }
            }

            return {
                submissionId: submission.id,
                submissionUrl: buildShareOjSubmissionUrl(submission.id, contestShortId),
            };
        },
    };
}

/**
 * Turn a rejected ShareOJ submission into an actionable error. The API returns
 * `{"error": "..."}` for known states, and a rate limit also carries
 * `Retry-After`.
 */
export function describeShareOjSubmissionError(error: unknown, problemUrl: string): Error {
    if (!(error instanceof ShareOjApiError)) {
        return error instanceof Error ? error : new Error(String(error));
    }

    if (error.status === 401) {
        return new Error(
            'The ShareOJ session has expired. Run "neoj login shareoj" and try again.',
            {
                cause: error,
            },
        );
    }
    if (error.status === 409) {
        if (error.code === "contest_participation_required") {
            return new Error(
                `Join the ShareOJ contest on the website before submitting: ${problemUrl}`,
                { cause: error },
            );
        }
        if (error.code === "tests_not_ready") {
            return new Error(
                "ShareOJ has not finished preparing this problem's tests. Try again later.",
                { cause: error },
            );
        }
    }
    if (error.status === 403 && error.code === "profile_required") {
        return new Error(
            "Create a ShareOJ profile at https://www.share-oj.net/my/settings before submitting.",
            { cause: error },
        );
    }
    if (error.status === 429 && error.code === "submission_rate_limited") {
        const wait =
            error.retryAfterSeconds === undefined
                ? "Wait about a minute and try again."
                : `Wait ${error.retryAfterSeconds} seconds and try again.`;

        return new Error(`ShareOJ accepts two submissions per minute. ${wait}`, {
            cause: error,
        });
    }
    if (error.status === 503) {
        if (error.code === "judge_maintenance") {
            return new Error("ShareOJ is running judge maintenance. Try again later.", {
                cause: error,
            });
        }
        if (error.code === "judging_unavailable") {
            return new Error("ShareOJ judging is unavailable right now. Try again later.", {
                cause: error,
            });
        }
    }

    return error;
}

/**
 * Turn a rejected MOFE submission into an actionable error. MOFE reports a
 * rate limit as 425 with `Retry-After`; 401 means the validated session was
 * rejected, while 403 and 422 must not trigger registration automatically.
 */
export function describeMofeSubmissionError(error: unknown, problemUrl: string): Error {
    if (!(error instanceof MofeApiError)) {
        return error instanceof Error ? error : new Error(String(error));
    }

    if (error.status === 401) {
        return new Error('The MOFE session has expired. Run "neoj login mofe" and try again.', {
            cause: error,
        });
    }
    if (error.status === 403) {
        const detail = error.detail === undefined ? "" : `: ${error.detail}`;
        return new Error(
            `MOFE rejected the submission (403${detail}). Make sure the contest has started and your account is registered for it on the MOFE website, then try again: ${problemUrl}`,
            { cause: error },
        );
    }
    if (error.status === 422) {
        const detail = error.detail === undefined ? "" : `: ${error.detail}`;
        return new Error(
            `MOFE rejected the submission as invalid (422${detail}). Check that the language is active and that the source fits the ${formatSourceLimit("mofe")} limit, then try again.`,
            { cause: error },
        );
    }
    if (error.status === 425 || error.status === 429) {
        const wait =
            error.retryAfterSeconds === undefined
                ? "Wait a moment and try again."
                : error.retryAfterSeconds <= 0
                  ? "Try again now."
                  : `Wait ${error.retryAfterSeconds} seconds and try again.`;
        return new Error(`MOFE is limiting submissions. ${wait}`, { cause: error });
    }
    if (error.status === 413) {
        return new Error(
            `MOFE rejected the source because it is too large. The limit is ${formatSourceLimit("mofe")}; shorten the source before submitting.`,
            { cause: error },
        );
    }

    return error;
}

async function createMofeTarget(input: CreateTargetInput): Promise<SubmissionTarget | undefined> {
    const client = new MofeClient();
    let savedAuth = await resolveMofeAuth((await readAuth()).mofe, client);

    if (savedAuth === undefined) {
        if (!input.config.login.auto_login) {
            throw new Error(
                'Not logged in to MOFE. Run "neoj login mofe" or set login.auto_login = true.',
            );
        }

        const accepted = await loginToMofe();
        if (!accepted) {
            return undefined;
        }

        savedAuth = getMofeAuth((await readAuth()).mofe);
        if (
            savedAuth === undefined ||
            !(await client.validateToken(toMofeAuthHeaders(savedAuth)))
        ) {
            throw new Error(
                'MOFE login did not produce a valid session. Run "neoj login mofe" and try again.',
            );
        }
    }
    const authHeaders = toMofeAuthHeaders(savedAuth);

    return {
        platform: "mofe",
        displayName: input.displayName,
        async prepare() {
            return [];
        },
        async getLanguages() {
            const languages = await client.getLanguages();
            return languages
                .filter((language) => language.active)
                .map((language) => ({
                    id: language.key,
                    name: language.name,
                    ...(language.legacy ? { group: "legacy" } : {}),
                }));
        },
        async submit(source, languageId) {
            try {
                const result = await client.submit(
                    input.problemUrl,
                    authHeaders,
                    languageId,
                    source,
                );
                return {
                    submissionId: result.submissionId,
                    submissionUrl: result.submissionUrl,
                };
            } catch (error) {
                throw describeMofeSubmissionError(error, input.problemUrl);
            }
        },
    };
}

async function createYukicoderTarget(
    input: CreateTargetInput,
): Promise<SubmissionTarget | undefined> {
    const client = new YukicoderClient();
    const auth = await readAuth();
    let savedAuth = getYukicoderAuth(auth.yukicoder);
    let loggedIn = savedAuth !== undefined && (await isYukicoderLoggedIn(savedAuth));

    if (!loggedIn) {
        if (!input.config.login.auto_login) {
            throw new Error(
                'Not logged in to yukicoder. Run "neoj login yukicoder" or set login.auto_login = true.',
            );
        }

        const accepted = await loginToYukicoder();
        if (!accepted) {
            return undefined;
        }

        savedAuth = getYukicoderAuth((await readAuth()).yukicoder);
        if (savedAuth === undefined) {
            throw new Error(
                'yukicoder login did not save a credential. Run "neoj login yukicoder" and try again.',
            );
        }
    }

    const credential =
        savedAuth === undefined
            ? undefined
            : savedAuth.method === "token"
              ? savedAuth.token
              : savedAuth.apiKey;
    if (credential === undefined) {
        throw new Error(
            'yukicoder login did not save a credential. Run "neoj login yukicoder" and try again.',
        );
    }
    return {
        platform: "yukicoder",
        displayName: input.displayName,
        async prepare() {
            return [];
        },
        async getLanguages() {
            return (await client.getLanguages()).map((language) => ({
                id: language.id,
                name: language.name,
                version: language.version,
            }));
        },
        async submit(source, languageId) {
            return await client.submit(input.problemUrl, credential, languageId, source);
        },
    };
}

export interface RunSubmitOptions {
    projectRoot: string;
    config: Config;
    cwd: string;
    source?: string;
    language?: string;
    platformLanguage?: string;
    yes?: boolean;
    /** `0` submits immediately; undefined uses `submit.wait`. */
    waitSeconds?: number;
    /** `false` skips the presubmit command. */
    presubmit?: boolean;
    dryRun?: boolean;
    /** Submit even when the source is over the platform's documented limit. */
    ignoreLimit?: boolean;
    /** undefined uses `submit.open`. */
    open?: boolean;
    /** undefined uses `submit.fallback`; true forces the browser userscript. */
    browser?: boolean;
    /** Wait until the submission verdict settles after submitting. */
    watch?: boolean;
    /** Seconds to wait with `--watch`; omitted waits indefinitely. */
    timeoutSeconds?: number;
    /** `false` disables both the progress bar and OSC 9;4 reports. */
    progress?: boolean;
    stdout?: ProgressStream;
    stderr?: ProgressStream;
    dependencies?: SubmitDependencies;
    now?: Temporal.Instant;
    /** Aborts `--watch` as if Ctrl-C was pressed. */
    signal?: AbortSignal;
}

export interface SubmitResult {
    status: "submitted" | "cancelled" | "dry-run" | "copied";
    submissionId?: string;
    submissionUrl?: string;
    /** The settled outcome when `--watch` finished. */
    verdict?: TrackedSubmission;
    /** The watch exit code: 0 Accepted, 2 non-Accepted, 130 interrupted. */
    exitCode?: number;
}

export async function runSubmit(options: RunSubmitOptions): Promise<SubmitResult> {
    const platformLanguage = options.platformLanguage?.trim();
    const watch =
        options.dryRun === true ? false : (options.watch ?? options.config.submit.watch === true);
    if (options.dryRun === true && platformLanguage !== undefined && platformLanguage !== "") {
        throw new Error("--dry-run cannot be combined with --platform-language.");
    }
    if (options.timeoutSeconds !== undefined && watch !== true) {
        throw new Error("--timeout requires --watch or submit.watch = true.");
    }
    if (options.watch === true && options.dryRun === true) {
        throw new Error("--watch cannot be combined with --dry-run.");
    }

    const stdout = options.stdout ?? process.stdout;
    const stderr = options.stderr ?? process.stderr;
    const styles = createAnsiStyles(supportsColor(stdout));
    const dependencies = options.dependencies ?? {};
    const warn = dependencies.warn ?? ((message: string) => consola.warn(message));
    const info = dependencies.info ?? ((message: string) => consola.info(message));
    const oscSetting: OscSetting = options.progress === false ? false : options.config.progress.osc;

    const metadata = await readProblemMetadata(options.projectRoot);
    const problemUrl = metadata?.url;
    const problemSource = problemUrl === undefined ? undefined : findProblemSource(problemUrl);
    const platform = problemSource === undefined ? undefined : toSubmitPlatform(problemSource.name);

    // A blank workspace has no platform, so there is no platform language to
    // map the ID to. Fail before reading or copying the source.
    if (platform === undefined && platformLanguage !== undefined && platformLanguage !== "") {
        throw new Error(
            "--platform-language cannot be used in a blank workspace because there is no platform to map the language ID to.",
        );
    }

    if (options.browser === true && platform !== "atcoder" && platform !== "codeforces") {
        throw new Error("--browser is only available for AtCoder and Codeforces submissions.");
    }

    if (
        watch === true &&
        (platform === undefined ||
            problemUrl === undefined ||
            metadata === undefined ||
            problemSource === undefined)
    ) {
        throw trackingUnavailableError();
    }
    if (watch === true && !isTrackedPlatform(platform!)) {
        throw new Error(
            `Submission results are not supported for ${problemSource!.displayName}. Supported platforms are AtCoder, MOFE, ShareOJ, and yukicoder.`,
        );
    }

    const fallbackPlan =
        platform === "atcoder" || platform === "codeforces"
            ? resolveFallbackPlan(options.config.submit.fallback, options.browser)
            : "attempt";

    const languages = readLanguages(options.config);
    if (languages.size === 0) {
        throw new Error(
            'No [languages.<key>] section is defined. Add one with "source" and "run".',
        );
    }

    const spec = options.source ?? options.config.source.default;
    if (spec === undefined || spec.trim() === "") {
        throw new Error(
            'No source file to submit. Set source.default in neoj.toml or run "neoj submit <source>".',
        );
    }

    const resolved = await resolveTestSource(
        options.projectRoot,
        { source: options.source, cwd: options.cwd, config: options.config },
        spec,
    );
    const language = detectLanguage(languages, resolved.relativePath, options.language);

    const content =
        options.presubmit === false || language.presubmit === undefined
            ? await readFile(resolved.absolutePath, "utf8")
            : await prepareSubmissionSource({
                  projectRoot: options.projectRoot,
                  source: resolved,
                  language,
                  timeoutSeconds: options.config.submit.presubmit_timeout,
                  outputLimitBytes: options.config.submit.presubmit_output_limit * 1024 * 1024,
                  platform: platform ?? blankPlatformName,
                  problemUrl: problemUrl ?? "",
                  stderr,
                  progress: options.progress !== false,
                  osc: oscSetting,
              });
    if (isEmptyOutput(content)) {
        throw new Error(`"${resolved.relativePath}" is empty, so there is nothing to submit.`);
    }

    // Without a problem URL there is nothing to submit to, so copy the text for
    // a manual submission instead. `submit.fallback` does not apply: copying is
    // the whole operation, and a failed copy is an error rather than a warning.
    if (
        problemUrl === undefined ||
        metadata === undefined ||
        problemSource === undefined ||
        platform === undefined
    ) {
        const label =
            metadata?.key === undefined
                ? "blank workspace"
                : `blank workspace "${metadata.key.platform}/${metadata.key.slug}"`;
        stdout.write(`Copying ${resolved.relativePath} (languages.${language.key}, ${label})\n`);
        stdout.write(`${describeSubmissionSize(content)}\n\n`);
        for (const line of formatSubmitPreview(
            content,
            options.config.submit.preview_lines,
            styles,
        )) {
            stdout.write(`${line}\n`);
        }
        stdout.write("\n");

        if (options.dryRun === true) {
            return { status: "dry-run" };
        }

        const copied = await (dependencies.copyToClipboard ?? copyToClipboard)(content);
        if (!copied) {
            throw new Error("Could not copy the source to the clipboard.");
        }
        info("Copied the source to the clipboard for manual submission.");
        return { status: "copied" };
    }

    const submitLanguageLabels: Record<string, string> = {};
    const collectLanguageLabels = (languages: readonly SubmitLanguageCandidate[]): void => {
        for (const candidate of languages) {
            submitLanguageLabels[candidate.id] = languageCandidateLabel(candidate);
        }
    };

    /**
     * Record a successful submission and, with `--watch`, wait for its verdict.
     *
     * A submission without an ID cannot be recorded or tracked. The caller has
     * already checked the platform and problem URL.
     */
    const finishTrackedSubmission = async (input: {
        platform: TrackedPlatform;
        submissionId: string | undefined;
        submissionUrl: string;
        languageId: string;
    }): Promise<{ verdict?: TrackedSubmission; exitCode?: number }> => {
        if (input.submissionId === undefined) {
            if (watch === true) {
                throw trackingUnavailableError();
            }
            return {};
        }

        const record = buildSubmissionRecord({
            platform: input.platform,
            submissionId: input.submissionId,
            submissionUrl: input.submissionUrl,
            problemUrl: problemUrl!,
            metadata,
            language: input.languageId,
            submittedAt: options.now ?? Temporal.Now.instant(),
        });
        try {
            await saveSubmissionRecord(options.projectRoot, record);
        } catch (error) {
            warn(
                `Could not save the submission record: ${error instanceof Error ? error.message : String(error)}`,
            );
        }

        if (watch !== true) {
            return {};
        }

        const reference: ResolvedSubmissionReference = {
            platform: record.platform,
            id: record.id,
            url: record.url,
            ...(record.problemUrl === undefined ? {} : { problemUrl: record.problemUrl }),
            ...(record.contestUrl === undefined ? {} : { contestUrl: record.contestUrl }),
        };
        const watched = await watchSubmission({
            fetch: () => fetchTrackedSubmission(reference),
            timeoutSeconds: options.timeoutSeconds,
            json: false,
            stdout,
            stderr,
            progress: options.progress !== false,
            osc: oscSetting,
            signal: options.signal,
            handleSignals: options.signal === undefined,
            problemUrl: problemUrl!,
            ...(metadata?.title === undefined ? {} : { problemName: metadata.title }),
            languageLabels: submitLanguageLabels,
            blankLineBeforeOutcome: true,
            ...(dependencies.sleep === undefined ? {} : { sleep: dependencies.sleep }),
        });
        return {
            exitCode: watched.exitCode,
            ...(watched.outcome === undefined ? {} : { verdict: watched.outcome }),
        };
    };

    /**
     * Hand the prepared source to the userscript in the browser.
     *
     * For AtCoder, the CLI session is only used to verify the submission
     * afterwards, so an expired cookie cannot stop the bridge: the browser's own
     * session submits. `userscript-clip` copies the source when the bridge fails.
     */
    const submitThroughBridge = async (
        targetPlatform: "atcoder" | "codeforces",
    ): Promise<SubmitResult> => {
        const languageId = resolveBridgeLanguageId(language, targetPlatform, platformLanguage);
        const open = dependencies.openInBrowser ?? openInBrowser;

        let submission: BridgeSubmission;
        try {
            if (targetPlatform === "atcoder") {
                const { contestId, taskId } = parseAtCoderTask(problemUrl);
                let session: string | undefined;
                try {
                    session = getAtCoderSession((await readAuth()).atcoder);
                } catch {
                    session = undefined;
                }

                submission = await (dependencies.bridge ?? runBridgeSubmission)({
                    platform: "atcoder",
                    source: content,
                    problemUrl,
                    submitUrl: buildAtCoderSubmitUrl(problemUrl).href,
                    contestId,
                    taskScreenName: taskId,
                    languageId,
                    timeoutSeconds: options.config.submit.browser_timeout,
                    session,
                    version,
                    warn,
                    info,
                    openInBrowser: open,
                });
            } else {
                const route = extractCodeforcesProblemRoute(problemUrl);
                submission = await (dependencies.bridge ?? runBridgeSubmission)({
                    platform: "codeforces",
                    source: content,
                    problemUrl,
                    submitUrl: buildCodeforcesSubmitUrl(route).href,
                    contestId: route.contestId,
                    problemIndex: route.index,
                    languageId,
                    timeoutSeconds: options.config.submit.browser_timeout,
                    version,
                    warn,
                    info,
                    openInBrowser: open,
                });
            }
        } catch (error) {
            if (fallbackPlan === "userscript-clip") {
                await copyForBrowserSubmission(content, warn, dependencies);
            }
            throw error;
        }

        info(
            submission.submissionId === undefined
                ? `Submitted to ${problemSource.displayName}.`
                : `Submitted to ${problemSource.displayName} (ID: ${submission.submissionId}).`,
        );
        stdout.write(`${submission.submissionUrl}\n`);
        const tracked =
            targetPlatform === "atcoder"
                ? await finishTrackedSubmission({
                      platform: "atcoder",
                      submissionId: submission.submissionId,
                      submissionUrl: submission.submissionUrl,
                      languageId,
                  })
                : {};
        return {
            status: "submitted",
            submissionId: submission.submissionId,
            submissionUrl: submission.submissionUrl,
            ...tracked,
        };
    };

    // The limit applies to the text that is sent, after the presubmit command.
    const sourceBytes = Buffer.byteLength(content, "utf8");
    const sourceLimit = sourceLimitBytes[platform];
    if (sourceBytes > sourceLimit) {
        const limitLabel = formatSourceLimit(platform);
        if (options.ignoreLimit === true) {
            info(
                `Skipped the source size check (--ignore-limit): ${formatBytes(sourceBytes)} for a ${limitLabel} limit.`,
            );
        } else if (options.config.submit.check_limit === false) {
            info(
                `Skipped the source size check (submit.check_limit = false): ${formatBytes(sourceBytes)} for a ${limitLabel} limit.`,
            );
        } else {
            throw new Error(
                `The source is ${formatBytes(sourceBytes)} (${sourceBytes.toLocaleString("en-US")} bytes), over the ${problemSource.displayName} limit of ${limitLabel} (${sourceLimit.toLocaleString("en-US")} bytes). Shorten it by at least ${formatBytes(sourceBytes - sourceLimit)}, or pass --ignore-limit to submit anyway.`,
            );
        }
    }

    stdout.write(
        `Submitting ${resolved.relativePath} (languages.${language.key}, ${problemSource.displayName})\n`,
    );
    stdout.write(`${describeSubmissionSize(content)}\n\n`);
    for (const line of formatSubmitPreview(content, options.config.submit.preview_lines, styles)) {
        stdout.write(`${line}\n`);
    }
    stdout.write("\n");

    for (const warning of getOfflineSubmitWarnings({
        platform,
        problemUrl,
        metadata,
        now: options.now,
    })) {
        warn(warning);
    }

    if (options.dryRun === true) {
        return { status: "dry-run" };
    }

    const wait = async (): Promise<void> => {
        await waitBeforeSubmit(options.waitSeconds ?? options.config.submit.wait, {
            stream: stderr,
            sleep: dependencies.sleep,
            progress: options.progress !== false,
            osc: oscSetting,
        });
    };

    const confirmSubmission = async (): Promise<SubmitResult | undefined> => {
        if (options.yes !== true && options.config.submit.confirm) {
            const accepted = await (dependencies.confirm ?? confirm)({
                message: `Submit ${resolved.relativePath} to ${problemSource.displayName}?`,
                default: false,
            });
            if (!accepted) {
                info("Submission cancelled.");
                return { status: "cancelled" };
            }
        }
        return undefined;
    };

    // Fail before the confirmation prompt and the login: these platforms keep
    // the submit form behind Cloudflare, so the POST would be rejected. The
    // preview above stays visible, and `submit.fallback` decides whether the
    // text is copied or handed to the browser userscript after the usual wait.
    const runFallback = async (
        targetPlatform: "atcoder" | "codeforces",
        message: string,
    ): Promise<SubmitResult> => {
        if (fallbackPlan === "userscript" || fallbackPlan === "userscript-clip") {
            // The browser userscript also submits to the platform, so ask for
            // the same confirmation as a direct submission.
            const cancelled = await confirmSubmission();
            if (cancelled !== undefined) {
                return cancelled;
            }
            // Honor submit.wait with the same countdown bar as a direct submission.
            await wait();
            return await submitThroughBridge(targetPlatform);
        }

        if (watch === true) {
            throw trackingUnavailableError();
        }
        await wait();
        await copyForBrowserSubmission(content, warn, dependencies);
        throw new Error(message);
    };

    if (platform === "atcoder" && fallbackPlan !== "attempt") {
        const reason = getAtCoderFallbackReason({
            problemUrl,
            metadata,
            now: options.now,
        });
        if (reason !== undefined) {
            return await runFallback("atcoder", describeAtCoderFallback(reason));
        }
    }

    // Codeforces cannot be submitted to from the CLI at all.
    if (platform === "codeforces") {
        const message = describeCodeforcesSubmitUnavailable(problemUrl);
        if (fallbackPlan === "attempt") {
            throw new Error(message);
        }

        return await runFallback("codeforces", message);
    }

    const cancelled = await confirmSubmission();
    if (cancelled !== undefined) {
        return cancelled;
    }

    await wait();

    const target = await (dependencies.createTarget ?? createDefaultTarget)({
        platform,
        problemUrl,
        displayName: problemSource.displayName,
        config: options.config,
        problemKey: metadata.key,
        warn,
    });
    if (target === undefined) {
        info("Login cancelled.");
        return { status: "cancelled" };
    }

    const prepared = await withSpinner(
        {
            text: `Preparing the submission to ${target.displayName}…`,
            stream: stderr,
            enabled: options.progress !== false,
            osc: oscSetting,
        },
        () => target.prepare(),
    );
    for (const warning of prepared) {
        warn(warning);
    }

    try {
        let submittedLanguageId: string | undefined;
        const result = await withSpinner(
            {
                text: `Submitting to ${target.displayName}…`,
                stream: stderr,
                enabled: options.progress !== false,
                osc: oscSetting,
            },
            async () => {
                const languageId = await resolveSubmitLanguage(
                    language,
                    target.platform,
                    platformLanguage,
                    async () => {
                        const candidates = await target.getLanguages();
                        collectLanguageLabels(candidates);
                        return candidates;
                    },
                );
                submittedLanguageId = languageId;

                return await target.submit(content, languageId);
            },
        );

        info(
            result.submissionId === undefined
                ? `Submitted to ${target.displayName}.`
                : `Submitted to ${target.displayName} (ID: ${result.submissionId}).`,
        );
        stdout.write(`${result.submissionUrl}\n`);

        const shouldOpen = options.open ?? options.config.submit.open;
        if (shouldOpen) {
            const opened = await (dependencies.openInBrowser ?? openInBrowser)(
                result.submissionUrl,
            );
            if (!opened) {
                warn(
                    `Could not open the browser automatically. Open this URL manually: ${result.submissionUrl}`,
                );
            }
        }

        let tracked: { verdict?: TrackedSubmission; exitCode?: number } = {};
        if (isTrackedPlatform(target.platform)) {
            if (watch === true && target.platform !== "atcoder") {
                try {
                    collectLanguageLabels(await target.getLanguages());
                } catch {
                    // Fall back to the cached or fetched labels used by the watcher.
                }
            }
            tracked = await finishTrackedSubmission({
                platform: target.platform,
                submissionId: result.submissionId,
                submissionUrl: result.submissionUrl,
                languageId: submittedLanguageId ?? language.key,
            });
        } else if (watch === true) {
            throw new Error(
                `Submission results are not supported for ${target.displayName}. Supported platforms are AtCoder, MOFE, ShareOJ, and yukicoder.`,
            );
        }

        return {
            status: "submitted",
            submissionId: result.submissionId,
            submissionUrl: result.submissionUrl,
            ...tracked,
        };
    } catch (error) {
        // A Turnstile rejection means no submission was created, so the same
        // source can be handed to the browser without risking a double submit.
        if (error instanceof AtCoderTurnstileError && platform === "atcoder") {
            if (fallbackPlan === "userscript" || fallbackPlan === "userscript-clip") {
                info("AtCoder asked for Turnstile; switching to the browser userscript.");
                return await submitThroughBridge("atcoder");
            }
            if (fallbackPlan === "clip") {
                await copyForBrowserSubmission(content, warn, dependencies);
            }
        }

        throw error;
    }
}

function parseWaitSeconds(value: string): number {
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed < 0) {
        throw new InvalidArgumentError(
            `Expected a non-negative number of seconds, got "${value}".`,
        );
    }

    return parsed;
}

function parsePositiveSeconds(value: string): number {
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new InvalidArgumentError(`Expected a positive number of seconds, got "${value}".`);
    }

    return parsed;
}

export function createSubmitCommand(): Command<[string | undefined]> {
    return new Command("submit")
        .alias("s")
        .alias("submits")
        .description("Submit the solution for the current problem")
        .argument("[source]", "Source file to submit (defaults to source.default)")
        .option("-l, --language <key>", "Language definition to use")
        .option("-p, --platform-language <id>", "Platform language ID to submit as")
        .option("--yes", "Skip the confirmation prompt")
        .option("--wait <seconds>", "Seconds to wait before submitting", parseWaitSeconds)
        .option("--no-wait", "Submit immediately")
        .option("--no-presubmit", "Submit the source file without running presubmit")
        .option("--dry-run", "Show the preview without contacting the platform")
        .option("--ignore-limit", "Submit even when the source is over the platform's limit")
        .option("--open", "Open the submission page after submitting")
        .option("--no-open", "Do not open the submission page")
        .option(
            "--browser",
            "Submit through the neoj userscript when the platform blocks automated submission",
        )
        .option("--no-browser", "Copy the source instead of using the browser userscript")
        .option("--watch", "Wait until the submission verdict settles (overrides submit.watch)")
        .option("--no-watch", "Do not wait for the submission verdict (overrides submit.watch)")
        .option(
            "--timeout <seconds>",
            "Seconds to wait with submission watching",
            parsePositiveSeconds,
        )
        .option("--progress", "Draw progress and emit OSC 9;4 progress reports")
        .option("--no-progress", "Do not draw progress or emit OSC 9;4 progress reports")
        .action(async (source, options) => {
            try {
                const projectRoot = await requireInitializedProject(process.cwd());
                const config = await loadConfig();
                const result = await runSubmit({
                    projectRoot,
                    config,
                    cwd: process.cwd(),
                    source,
                    language: options.language,
                    platformLanguage: options.platformLanguage,
                    yes: options.yes,
                    waitSeconds: options.wait === false ? 0 : options.wait,
                    presubmit: options.presubmit,
                    dryRun: options.dryRun,
                    ignoreLimit: options.ignoreLimit,
                    open: options.open,
                    browser: options.browser,
                    watch: options.watch,
                    timeoutSeconds: options.timeout,
                    progress: options.progress,
                    stdout: process.stdout,
                    stderr: process.stderr,
                });
                if (result.status === "cancelled") {
                    return;
                }
                if (result.exitCode !== undefined) {
                    process.exitCode = result.exitCode;
                }
            } catch (error) {
                consola.error(error instanceof Error ? error.message : String(error));
                process.exitCode = 1;
            }
        });
}
