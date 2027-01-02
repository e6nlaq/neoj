import { parse } from "node-html-parser";
import * as v from "valibot";

import type { ContestInfo, ContestProblem } from "./contest.js";
import { isTimeoutError } from "./errors.js";
import type { Problem, ProblemSample } from "./problem.js";
import { USER_AGENT } from "./user-agent.js";

const YUKICODER_ORIGIN = "https://yukicoder.me";
const API_ORIGIN = `${YUKICODER_ORIGIN}/api`;
const REQUEST_TIMEOUT_MS = 15_000;
const PROBLEM_PATH_PATTERN = /^\/problems\/(?:no\/\d+|\d+)\/?$/;
const INVALID_CREDENTIAL_PATTERN = /[\s\p{Cc}]/u;
const BEARER_PREFIX_PATTERN = /^Bearer\s+/i;

const verificationUrlSchema = v.pipe(
    v.string(),
    v.url(),
    v.check(
        (value) => new URL(value).origin === YUKICODER_ORIGIN,
        "Expected a yukicoder verification URL.",
    ),
);

const deviceCodeSchema = v.object({
    device_code: v.pipe(v.string(), v.nonEmpty()),
    user_code: v.pipe(v.string(), v.nonEmpty()),
    verification_uri: verificationUrlSchema,
    verification_uri_complete: v.optional(verificationUrlSchema),
    expires_in: v.pipe(v.number(), v.integer(), v.minValue(1)),
    interval: v.pipe(v.number(), v.integer(), v.minValue(1)),
});

const deviceTokenSchema = v.object({
    access_token: v.pipe(v.string(), v.nonEmpty()),
    token_type: v.optional(v.string()),
    expires_in: v.pipe(v.number(), v.integer(), v.minValue(1)),
    scope: v.optional(v.string()),
});

const deviceErrorSchema = v.object({
    error: v.pipe(v.string(), v.nonEmpty()),
    error_description: v.optional(v.string()),
});

const languageSchema = v.object({
    Id: v.union([v.pipe(v.number(), v.integer()), v.pipe(v.string(), v.nonEmpty())]),
    Name: v.pipe(v.string(), v.nonEmpty()),
    Ver: v.optional(v.nullable(v.string())),
});

const languagesSchema = v.array(languageSchema);

const submissionSchema = v.object({
    SubmissionId: v.union([v.pipe(v.number(), v.integer()), v.pipe(v.string(), v.nonEmpty())]),
});

const statusSchema = v.object({
    id: v.pipe(v.string(), v.nonEmpty()),
    category: v.pipe(v.string(), v.nonEmpty()),
    description: v.optional(v.nullable(v.string())),
});

const statusesSchema = v.array(statusSchema);

const submissionInfoSchema = v.object({
    submissionId: v.optional(
        v.union([v.pipe(v.number(), v.integer()), v.pipe(v.string(), v.nonEmpty())]),
    ),
    problemId: v.optional(
        v.union([v.pipe(v.number(), v.integer()), v.pipe(v.string(), v.nonEmpty())]),
    ),
    submitterId: v.optional(v.number()),
    langId: v.optional(
        v.union([v.pipe(v.number(), v.integer()), v.pipe(v.string(), v.nonEmpty())]),
    ),
    status: v.pipe(v.string(), v.nonEmpty()),
    firstStatus: v.optional(v.nullable(v.string())),
    runTimeMs: v.optional(v.nullable(v.number())),
    score: v.optional(v.nullable(v.number())),
    date: v.optional(v.nullable(v.string())),
});

// `/v1/authUser` adds `langId` to the user object; only the account fields are
// used here. Both are optional so a malformed 200 body cannot be mistaken for a
// rejected credential.
const authUserSchema = v.object({
    Id: v.optional(v.pipe(v.number(), v.integer())),
    Name: v.optional(v.pipe(v.string(), v.nonEmpty())),
});

/** A yukicoder problem with its samples. */
export type YukicoderProblem = Problem;

/** The device authorization returned by `/v1/device/code`. */
export interface YukicoderDeviceCode {
    /** The secret polled against `/v1/device/token`. */
    deviceCode: string;
    /** The short code the user enters on the verification page. */
    userCode: string;
    /** The page where the user enters `userCode`. */
    verificationUri: string;
    /** The verification URL with the code prefilled, when the server sends one. */
    verificationUriComplete: string;
    /** Lifetime of the device code, in seconds. */
    expiresIn: number;
    /** The minimum polling interval, in seconds. */
    interval: number;
}

/** An access token obtained through the device flow. */
export interface YukicoderDeviceToken {
    /** The bearer token for the submission API. */
    accessToken: string;
    /** The computed expiry instant. */
    expiresAt: Temporal.Instant;
}

/** The account behind a credential, as reported by `/v1/authUser`. */
export interface YukicoderAuthUser {
    /** The stable numeric user ID. */
    id: number | undefined;
    /** The display name; not unique across accounts and may change. */
    name: string | undefined;
}

/**
 * Read the account fields from an `/v1/authUser` body.
 *
 * Fields that are missing or malformed are dropped instead of failing, because
 * the HTTP status already proves whether the credential was accepted.
 */
export function parseYukicoderAuthUser(value: unknown): YukicoderAuthUser {
    const parsed = v.safeParse(authUserSchema, value);
    return parsed.success
        ? { id: parsed.output.Id, name: parsed.output.Name }
        : { id: undefined, name: undefined };
}

/** A language accepted by the yukicoder submission API. */
export interface YukicoderLanguage {
    /** The value submitted as `lang`. */
    id: string;
    /** The display name. */
    name: string;
    /** The version string, when the API reports one. */
    version: string | undefined;
}

/** The submission created by {@link YukicoderClient.submit}. */
export interface YukicoderSubmissionResult {
    /** The numeric submission ID as a string. */
    submissionId: string;
    /** The submission page. */
    submissionUrl: string;
}

/** One judge status from `/v1/statuses`. */
export interface YukicoderStatus {
    /** The status ID reported in submissions, such as `AC` or `WJ`. */
    id: string;
    /** The classification, such as `judging`, `success`, or `wrong`. */
    category: string;
    /** The human-readable description, when reported. */
    description?: string;
}

/** The submission record returned by `/v1/submissions/{id}`. */
export interface YukicoderSubmissionInfo {
    /** The numeric submission ID as a string. */
    id: string;
    /** The problem ID reported by the API, when present. */
    problemId?: string;
    /** The API problem page URL derived from `problemId`, when present. */
    problemUrl?: string;
    /** The language ID reported by the API, when present. */
    languageId?: string;
    /** The current judge status ID, such as `AC` or `WJ`. */
    verdict: string;
    /** The first judge status reported by the API, when present. */
    firstStatus?: string;
    /** Execution time in milliseconds, when reported. */
    timeMs?: number;
    /** The score awarded, when reported. */
    score?: number;
    /** The submission time as an ISO instant, when parseable. */
    submittedAt?: string;
}

/** A non-2xx response from the yukicoder submission API. */
export class YukicoderSubmissionRequestError extends Error {
    constructor(
        /** The HTTP status code. */
        readonly status: number,
    ) {
        super(`yukicoder submission request failed (${status}).`);
        this.name = "YukicoderSubmissionRequestError";
    }
}

/** Whether a status ID belongs to the `judging` category. */
export function isYukicoderJudgingStatus(
    statuses: readonly YukicoderStatus[],
    status: string,
): boolean {
    const normalized = status.trim().toLowerCase();
    const match = statuses.find((entry) => entry.id.trim().toLowerCase() === normalized);
    return match?.category.trim().toLowerCase() === "judging";
}

function parseYukicoderSubmissionInstant(value: string | undefined): string | undefined {
    const trimmed = value?.trim();
    if (trimmed === undefined || trimmed === "") {
        return undefined;
    }
    let normalized = trimmed.replace(" ", "T");
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/u.test(normalized)) {
        normalized = `${normalized}+09:00`;
    }
    normalized = normalized.replace(/([+-]\d{2})(\d{2})$/u, "$1:$2");
    try {
        return Temporal.Instant.from(normalized).toString();
    } catch {
        return undefined;
    }
}

/** Hooks that make {@link YukicoderClient.pollDeviceToken} testable. */
export interface PollDeviceTokenOptions {
    /** Replaces the default `setTimeout`-based delay. */
    sleep?: (milliseconds: number) => Promise<void>;
    /** Replaces the clock used for the expiry deadline. */
    now?: () => number;
}

/** A non-2xx response from the yukicoder problem API. */
export class YukicoderProblemRequestError extends Error {
    constructor(
        readonly status: number,
        message = `yukicoder problem request failed (${status}).`,
    ) {
        super(message);
        this.name = "YukicoderProblemRequestError";
    }
}

/** Parse a `/problems/no/<n>` or `/problems/<id>` URL on yukicoder. */
export function parseYukicoderProblemUrl(value: string): URL {
    let problemUrl: URL;
    try {
        problemUrl = new URL(value);
    } catch {
        throw new TypeError("Expected a yukicoder problem URL.");
    }
    if (
        problemUrl.origin !== YUKICODER_ORIGIN ||
        problemUrl.username ||
        problemUrl.password ||
        !PROBLEM_PATH_PATTERN.test(problemUrl.pathname)
    ) {
        throw new TypeError("Expected a yukicoder problem URL.");
    }

    return problemUrl;
}

/**
 * Strip an optional `Bearer ` prefix and reject values that cannot be sent as
 * an `Authorization` header.
 */
export function normalizeYukicoderCredential(value: string): string {
    const credential = value.trim().replace(BEARER_PREFIX_PATTERN, "").trim();
    if (credential.length === 0) {
        throw new Error("yukicoder credential cannot be empty.");
    }
    if (INVALID_CREDENTIAL_PATTERN.test(credential)) {
        throw new Error("yukicoder credential contains invalid characters.");
    }

    return credential;
}

function parseRetryAfterSeconds(response: Response): number | undefined {
    const header = response.headers.get("Retry-After")?.trim();
    if (header === undefined || !/^\d+$/u.test(header)) {
        return undefined;
    }
    const seconds = Number(header);

    return Number.isSafeInteger(seconds) ? seconds : undefined;
}

async function request(url: string, init: RequestInit): Promise<Response> {
    try {
        return await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch (error) {
        if (isTimeoutError(error)) {
            throw new Error(
                `yukicoder request timed out after ${REQUEST_TIMEOUT_MS / 1000} seconds. Check your connection and try again.`,
                { cause: error },
            );
        }
        throw new Error("Failed to connect to yukicoder.", { cause: error });
    }
}

async function readJson(response: Response, context: string): Promise<unknown> {
    try {
        return (await response.json()) as unknown;
    } catch (error) {
        throw new Error(`yukicoder ${context} response was not valid JSON.`, { cause: error });
    }
}

function parseJsonWithSchema<TSchema extends v.GenericSchema>(
    value: unknown,
    schema: TSchema,
    context: string,
): v.InferOutput<TSchema> {
    const result = v.safeParse(schema, value);
    if (!result.success) {
        throw new Error(`yukicoder ${context} response was invalid.`, { cause: result.issues });
    }

    return result.output;
}

const problemNumberSchema = v.pipe(v.number(), v.safeInteger(), v.minValue(1));
const problemSummarySchema = v.object({
    No: v.nullable(problemNumberSchema),
    Title: v.optional(v.nullable(v.string())),
    ContestId: v.optional(v.nullable(problemNumberSchema)),
});
const problemSamplesSchema = v.object({
    samples: v.array(
        v.object({
            input: v.string(),
            output: v.string(),
        }),
    ),
});

/** A problem's public API summary, without reading the problem page. */
export interface YukicoderProblemSummary {
    /** The problem number, when the problem is published. */
    number?: number;
    /** The problem title, when the API reports one. */
    title?: string;
    /** The contest that owns the problem, when reported. */
    contestId?: number;
}

/** The kind and number parsed from a yukicoder problem URL. */
export interface YukicoderProblemRoute {
    /** `no` for /problems/no/<No>, `id` for /problems/<ProblemId>. */
    kind: "no" | "id";
    /** The problem number (the `No` field). */
    number: number;
}

/** Distinguish the problem number (`no`) URL from the internal ID URL. */
export function parseYukicoderProblemRoute(value: string): YukicoderProblemRoute {
    const problemUrl = parseYukicoderProblemUrl(value);
    const match = /^\/problems\/(no\/)?(\d+)\/?$/u.exec(problemUrl.pathname);
    if (match?.[2] === undefined) {
        throw new TypeError(`Expected a yukicoder problem URL with a problem number: "${value}".`);
    }
    const number = Number(match[2]);
    if (!Number.isSafeInteger(number) || number < 1) {
        throw new TypeError(
            `Expected a yukicoder problem URL with a valid problem number: "${value}".`,
        );
    }

    return { kind: match[1] === undefined ? "id" : "no", number };
}

function problemApiPath(route: YukicoderProblemRoute): string {
    return route.kind === "no" ? `no/${route.number}` : String(route.number);
}

function problemRequestHeaders(credential: string | undefined): Record<string, string> {
    const headers: Record<string, string> = { "User-Agent": USER_AGENT };
    if (credential !== undefined) {
        headers.Authorization = `Bearer ${normalizeYukicoderCredential(credential)}`;
    }
    return headers;
}

function problemRequestError(
    status: number,
    credential: string | undefined,
): YukicoderProblemRequestError {
    if (credential === undefined) {
        if (status === 403 || status === 404) {
            return new YukicoderProblemRequestError(
                status,
                `yukicoder problem request failed (${status}). If this is an unpublished problem, run "neoj login yukicoder --method api-key" and try again.`,
            );
        }
    } else if (status === 401 || status === 403) {
        return new YukicoderProblemRequestError(
            status,
            `yukicoder rejected the problem request (${status}). Run "neoj login yukicoder --method api-key" and try again.`,
        );
    } else if (status === 404) {
        return new YukicoderProblemRequestError(
            status,
            "yukicoder problem request failed (404). The problem was not found or is not available to this account.",
        );
    }
    return new YukicoderProblemRequestError(status);
}

async function fetchProblemSummary(route: YukicoderProblemRoute, credential?: string) {
    const response = await request(`${API_ORIGIN}/v1/problems/${problemApiPath(route)}`, {
        headers: problemRequestHeaders(credential),
    });
    if (!response.ok) {
        throw problemRequestError(response.status, credential);
    }

    const body = await readJson(response, "problem");
    if (Array.isArray(body)) {
        // yukicoder returns all public problems for an unknown `/no/<n>` number.
        throw problemRequestError(404, credential);
    }

    return parseJsonWithSchema(body, problemSummarySchema, "problem");
}

function normalizeSample(value: string): string {
    return value.trim().replaceAll("\r\n", "\n");
}

/** Read the time and memory limits written in a yukicoder problem page header. */
export function parseYukicoderProblemLimits(
    html: string,
): Pick<Problem, "timeLimitSeconds" | "memoryLimitMiB"> {
    const document = parse(html);
    const text = (document.querySelector(".problem-header-main")?.textContent ?? "").replace(
        /\s+/gu,
        " ",
    );
    const timeMatch = /実行時間制限\s*:\s*(?:\d+ケース\s*)?([\d.]+)\s*秒/u.exec(text);
    const memoryMatch = /メモリ制限\s*:\s*([\d.]+)\s*MB/u.exec(text);

    const timeLimitSeconds = timeMatch === null ? undefined : Number(timeMatch[1]);
    const memoryLimitMiB = memoryMatch === null ? undefined : Number(memoryMatch[1]);
    return {
        ...(timeLimitSeconds !== undefined &&
        Number.isFinite(timeLimitSeconds) &&
        timeLimitSeconds > 0
            ? { timeLimitSeconds }
            : {}),
        ...(memoryLimitMiB !== undefined && Number.isFinite(memoryLimitMiB) && memoryLimitMiB > 0
            ? { memoryLimitMiB }
            : {}),
    };
}

async function fetchYukicoderProblemLimits(
    problemUrl: string,
): Promise<Pick<Problem, "timeLimitSeconds" | "memoryLimitMiB">> {
    try {
        const response = await request(problemUrl, {
            headers: { "User-Agent": USER_AGENT },
        });
        if (!response.ok) {
            return {};
        }
        return parseYukicoderProblemLimits(await response.text());
    } catch {
        return {};
    }
}

async function fetchProblemSamples(
    route: YukicoderProblemRoute,
    credential?: string,
): Promise<ProblemSample[]> {
    const response = await request(`${API_ORIGIN}/v1/problems/${problemApiPath(route)}/samples`, {
        headers: problemRequestHeaders(credential),
    });
    if (!response.ok) {
        throw problemRequestError(response.status, credential);
    }

    const parsed = parseJsonWithSchema(
        await readJson(response, "problem samples"),
        problemSamplesSchema,
        "problem samples",
    );
    return parsed.samples.map((sample) => ({
        input: normalizeSample(sample.input),
        output: normalizeSample(sample.output),
    }));
}

/** Resolve either URL form to the problem No. used by the submission API. */
async function resolveProblemNumber(value: string, credential?: string): Promise<number> {
    const route = parseYukicoderProblemRoute(value);
    if (route.kind === "no") {
        return route.number;
    }

    const number = (await fetchProblemSummary(route, credential)).No;
    if (number === null) {
        throw new Error(
            "This yukicoder problem is not published yet and has no problem number for submission.",
        );
    }
    return number;
}

/** Your own submissions for a problem URL. */
export function buildYukicoderSubmissionsUrl(value: string): URL {
    const route = parseYukicoderProblemRoute(value);
    const path =
        route.kind === "no"
            ? `/problems/no/${route.number}/submissions`
            : `/problems/${route.number}/submissions`;
    const submissionsUrl = new URL(path, YUKICODER_ORIGIN);
    submissionsUrl.searchParams.set("my_submission", "enabled");
    return submissionsUrl;
}

/** Parse a yukicoder contest page URL, including its subpages. */
export function parseYukicoderContestUrl(value: string): { id: string; url: string } {
    let contestUrl: URL;
    try {
        contestUrl = new URL(value);
    } catch {
        throw new TypeError(`Expected a yukicoder contest URL: "${value}".`);
    }
    if (contestUrl.origin !== YUKICODER_ORIGIN || contestUrl.username || contestUrl.password) {
        throw new TypeError(`Expected a yukicoder contest URL: "${value}".`);
    }

    const match = /^\/contests\/(\d+)(?:\/.*)?\/?$/u.exec(contestUrl.pathname);
    if (match?.[1] === undefined) {
        throw new TypeError(`Expected a yukicoder contest URL: "${value}".`);
    }

    return {
        id: match[1],
        url: new URL(`/contests/${match[1]}`, YUKICODER_ORIGIN).href,
    };
}

function parseYukicoderContestName(document: ReturnType<typeof parse>): string | undefined {
    const title = document.querySelector("title")?.textContent.trim();
    if (title === undefined || title === "") {
        return undefined;
    }

    const name = title.replace(/\s*-\s*yukicoder$/iu, "").trim();
    return name === "" ? undefined : name;
}

/** Parse the problem table from a yukicoder contest page. */
export function parseYukicoderContestPage(html: string, contestId: string): ContestInfo {
    const document = parse(html);
    const table = document.querySelector("table.contest-problems-table");
    if (table === null) {
        throw new Error(
            "yukicoder contest problem table was not found. The contest may not have started yet, or its problems may not be visible.",
        );
    }

    const problems: ContestProblem[] = [];
    const seen = new Set<string>();
    for (const row of table.querySelectorAll("tr")) {
        const label = row.querySelector(".col-index")?.textContent.trim() ?? "";
        // The cell reads "No.5008"; only the number is used when the title has
        // no link to copy.
        const numberText = row.querySelector(".col-no")?.textContent.trim() ?? "";
        const numberMatch = /(\d+)/u.exec(numberText);
        const parsedNumber = numberMatch ? Number(numberMatch[1]) : Number.NaN;
        const number =
            numberMatch && Number.isSafeInteger(parsedNumber) && parsedNumber > 0
                ? numberMatch[1]!
                : "";
        const titleAnchor = row.querySelector(".col-title a[href]");
        const titleSpan = row.querySelector(".col-title .problem-title");
        const title =
            titleSpan?.textContent.trim() ||
            titleSpan?.getAttribute("data-original-title")?.trim() ||
            titleAnchor?.textContent.trim() ||
            "";
        const href =
            titleAnchor?.getAttribute("href") ?? (number === "" ? "" : `/problems/no/${number}`);
        if (label === "" || href === "") {
            continue;
        }

        let url: string;
        try {
            url = parseYukicoderProblemUrl(new URL(href, YUKICODER_ORIGIN).href).href;
        } catch {
            // Ignore links that do not point at a yukicoder problem.
            continue;
        }
        if (seen.has(url)) {
            continue;
        }
        seen.add(url);

        problems.push({ label, title: title === "" ? label : title, url });
    }

    if (problems.length === 0) {
        throw new Error(
            `The yukicoder contest "${contestId}" has no problems in its problem table. The contest may not have started yet, or its problems may not be visible.`,
        );
    }

    return {
        url: new URL(`/contests/${contestId}`, YUKICODER_ORIGIN).href,
        name: parseYukicoderContestName(document),
        problems,
    };
}

/**
 * Resolve the contest page of a problem.
 *
 * The contest ID is not part of the problem URL, so it comes from the public
 * yukicoder API. Problems that are not part of a contest cannot be resolved.
 */
export async function fetchYukicoderContestUrl(value: string, credential?: string): Promise<URL> {
    const problem = await fetchProblemSummary(parseYukicoderProblemRoute(value), credential);
    if (problem.ContestId === null || problem.ContestId === undefined) {
        throw new Error("This yukicoder problem does not belong to a contest.");
    }

    return new URL(`/contests/${problem.ContestId}`, YUKICODER_ORIGIN);
}

/** yukicoder problem, login, language, and submission requests. */
export class YukicoderClient {
    /** Fetch a contest's problem table. */
    async getContest(contestId: string): Promise<ContestInfo> {
        if (!/^\d+$/u.test(contestId)) {
            throw new TypeError(`Invalid yukicoder contest ID: "${contestId}".`);
        }

        const response = await request(`${YUKICODER_ORIGIN}/contests/${contestId}`, {
            headers: { "User-Agent": USER_AGENT },
        });
        if (!response.ok) {
            throw new Error(`yukicoder contest request failed (${response.status}).`);
        }

        return parseYukicoderContestPage(await response.text(), contestId);
    }

    /** Fetch a problem's public API summary without reading its page. */
    async getProblemSummary(url: string, credential?: string): Promise<YukicoderProblemSummary> {
        const route = parseYukicoderProblemRoute(url);
        const summary = await fetchProblemSummary(route, credential);
        const title = summary.Title?.trim() ?? "";
        return {
            ...(summary.No == null ? {} : { number: summary.No }),
            ...(title === "" ? {} : { title }),
            ...(summary.ContestId == null ? {} : { contestId: summary.ContestId }),
        };
    }

    /** Fetch a problem's title and samples from the public API. */
    async getProblem(url: string, credential?: string): Promise<YukicoderProblem> {
        const problemUrl = parseYukicoderProblemUrl(url);
        const route = parseYukicoderProblemRoute(problemUrl.href);
        const [summary, samples, limits] = await Promise.all([
            fetchProblemSummary(route, credential),
            fetchProblemSamples(route, credential),
            fetchYukicoderProblemLimits(problemUrl.href),
        ]);
        const title = summary.Title?.trim();
        if (title === undefined || title === "") {
            throw new Error("yukicoder problem title was not found in the response.");
        }

        return {
            url: problemUrl.href,
            title: summary.No == null ? title : `No.${summary.No} ${title}`,
            samples,
            ...limits,
        };
    }

    /** Start the device flow with the client name shown to the user. */
    async requestDeviceCode(clientName: string): Promise<YukicoderDeviceCode> {
        const response = await request(`${API_ORIGIN}/v1/device/code`, {
            method: "POST",
            headers: {
                "Content-Type": "application/x-www-form-urlencoded",
                "User-Agent": USER_AGENT,
            },
            body: new URLSearchParams({ client_name: clientName }),
            redirect: "manual",
        });
        if (!response.ok) {
            throw new Error(`yukicoder device authorization request failed (${response.status}).`);
        }

        const parsed = parseJsonWithSchema(
            await readJson(response, "device authorization"),
            deviceCodeSchema,
            "device authorization",
        );
        return {
            deviceCode: parsed.device_code,
            userCode: parsed.user_code,
            verificationUri: parsed.verification_uri,
            verificationUriComplete: parsed.verification_uri_complete ?? parsed.verification_uri,
            expiresIn: parsed.expires_in,
            interval: parsed.interval,
        };
    }

    /** Poll until the user approves the device code or it expires. */
    async pollDeviceToken(
        deviceCode: YukicoderDeviceCode,
        options: PollDeviceTokenOptions = {},
    ): Promise<YukicoderDeviceToken> {
        const sleep =
            options.sleep ??
            ((milliseconds: number) =>
                new Promise<void>((resolve) => {
                    setTimeout(resolve, milliseconds);
                }));
        const now = options.now ?? (() => Date.now());
        const deadline = now() + deviceCode.expiresIn * 1000;
        let intervalMilliseconds = deviceCode.interval * 1000;
        let attempts = 0;
        const maxAttempts = Math.ceil(deviceCode.expiresIn / deviceCode.interval) + 5;

        while (now() < deadline && attempts < maxAttempts) {
            attempts += 1;
            await sleep(intervalMilliseconds);

            const response = await request(`${API_ORIGIN}/v1/device/token`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/x-www-form-urlencoded",
                    "User-Agent": USER_AGENT,
                },
                body: new URLSearchParams({
                    grant_type: "urn:ietf:params:oauth:grant-type:device_code",
                    device_code: deviceCode.deviceCode,
                }),
                redirect: "manual",
            });

            if (response.ok) {
                const token = parseJsonWithSchema(
                    await readJson(response, "device token"),
                    deviceTokenSchema,
                    "device token",
                );
                return {
                    accessToken: token.access_token,
                    expiresAt: Temporal.Instant.fromEpochMilliseconds(
                        now() + token.expires_in * 1000,
                    ),
                };
            }

            if (response.status !== 400) {
                throw new Error(`yukicoder device token request failed (${response.status}).`);
            }

            const error = parseJsonWithSchema(
                await readJson(response, "device token error"),
                deviceErrorSchema,
                "device token error",
            );
            switch (error.error) {
                case "authorization_pending":
                    break;
                case "slow_down":
                    intervalMilliseconds += 5000;
                    break;
                case "access_denied":
                    throw new Error("yukicoder authorization was denied.");
                case "expired_token":
                    throw new Error(
                        'yukicoder device code expired. Run "neoj login yukicoder" again.',
                    );
                case "invalid_grant":
                    throw new Error("yukicoder device code is invalid or was already used.");
                case "unsupported_grant_type":
                    throw new Error("yukicoder rejected the device authorization grant type.");
                default:
                    throw new Error(
                        `yukicoder device authorization failed: ${
                            error.error_description ?? error.error
                        }`,
                    );
            }
        }

        throw new Error(
            'yukicoder device authorization timed out. Run "neoj login yukicoder" again.',
        );
    }

    /** Public language list; the submission form uses the same IDs. */
    async getLanguages(): Promise<YukicoderLanguage[]> {
        const response = await request(`${API_ORIGIN}/v1/languages`, {
            headers: { "User-Agent": USER_AGENT },
        });
        if (!response.ok) {
            throw new Error(`yukicoder language request failed (${response.status}).`);
        }

        const languages = parseJsonWithSchema(
            await readJson(response, "language"),
            languagesSchema,
            "language",
        );
        return languages.map((language) => ({
            id: String(language.Id),
            name: language.Name,
            version: language.Ver ?? undefined,
        }));
    }

    /** List the judge statuses and their categories from the public API. */
    async getStatuses(): Promise<YukicoderStatus[]> {
        const response = await request(`${API_ORIGIN}/v1/statuses`, {
            headers: { "User-Agent": USER_AGENT },
        });
        if (!response.ok) {
            throw new Error(`yukicoder status request failed (${response.status}).`);
        }

        const statuses = parseJsonWithSchema(
            await readJson(response, "status"),
            statusesSchema,
            "status",
        );
        return statuses.map((status) => ({
            id: status.id,
            category: status.category,
            ...(typeof status.description === "string" && status.description !== ""
                ? { description: status.description }
                : {}),
        }));
    }

    /**
     * Read one submission through the official submission API.
     *
     * The endpoint accepts an account API key (not a device-flow token) and is
     * limited to yukicoder supporters. A 401 or 403 throws
     * {@link YukicoderSubmissionRequestError} rather than falling back to any
     * other endpoint.
     */
    async getSubmission(
        submissionId: string | number,
        credential: string,
    ): Promise<YukicoderSubmissionInfo> {
        const id = String(submissionId).trim();
        if (!/^\d+$/u.test(id)) {
            throw new TypeError(`Expected a yukicoder submission ID: "${submissionId}".`);
        }
        const normalized = normalizeYukicoderCredential(credential);
        const response = await request(`${API_ORIGIN}/v1/submissions/${id}`, {
            headers: {
                Authorization: `Bearer ${normalized}`,
                "User-Agent": USER_AGENT,
            },
        });
        if (!response.ok) {
            throw new YukicoderSubmissionRequestError(response.status);
        }

        const parsed = parseJsonWithSchema(
            await readJson(response, "submission"),
            submissionInfoSchema,
            "submission",
        );
        const problemId = parsed.problemId === undefined ? undefined : String(parsed.problemId);
        const languageId = parsed.langId === undefined ? undefined : String(parsed.langId);
        const submittedAt = parseYukicoderSubmissionInstant(parsed.date ?? undefined);
        return {
            id: parsed.submissionId === undefined ? id : String(parsed.submissionId),
            ...(problemId === undefined ? {} : { problemId }),
            ...(problemId !== undefined && /^\d+$/u.test(problemId)
                ? {
                      problemUrl: new URL(`/problems/${problemId}`, YUKICODER_ORIGIN).href,
                  }
                : {}),
            ...(languageId === undefined ? {} : { languageId }),
            verdict: parsed.status,
            ...(typeof parsed.firstStatus === "string" && parsed.firstStatus !== ""
                ? { firstStatus: parsed.firstStatus }
                : {}),
            ...(typeof parsed.runTimeMs === "number" &&
            Number.isFinite(parsed.runTimeMs) &&
            parsed.runTimeMs >= 0
                ? { timeMs: parsed.runTimeMs }
                : {}),
            ...(typeof parsed.score === "number" && Number.isFinite(parsed.score)
                ? { score: parsed.score }
                : {}),
            ...(submittedAt === undefined ? {} : { submittedAt }),
        };
    }

    /** Submit `source` for a problem and return the new submission. */
    async submit(
        problemUrl: string,
        credential: string,
        languageId: string,
        source: string,
    ): Promise<YukicoderSubmissionResult> {
        const normalized = normalizeYukicoderCredential(credential);
        const number = await resolveProblemNumber(problemUrl, normalized);
        const body = new FormData();
        body.set("lang", languageId);
        body.set("source", source);

        const response = await request(`${API_ORIGIN}/v1/problems/no/${number}/submit`, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${normalized}`,
                "User-Agent": USER_AGENT,
            },
            body,
            redirect: "manual",
        });
        if (!response.ok) {
            throw await this.createSubmissionError(response, normalized, languageId);
        }

        const submission = parseJsonWithSchema(
            await readJson(response, "submission"),
            submissionSchema,
            "submission",
        );
        const submissionId = String(submission.SubmissionId);
        return {
            submissionId,
            submissionUrl: new URL(`/submissions/${submissionId}`, YUKICODER_ORIGIN).href,
        };
    }

    /**
     * Explain a rejected submission without blaming the login when the
     * credential is still valid. yukicoder can reject a request with 401/403
     * for other reasons, such as an unknown language ID.
     */
    private async createSubmissionError(
        response: Response,
        credential: string,
        languageId: string,
    ): Promise<Error> {
        const status = response.status;
        if (status === 429) {
            const retryAfterSeconds = parseRetryAfterSeconds(response);
            return new Error(
                retryAfterSeconds === undefined
                    ? "yukicoder rate-limited the submission (429)."
                    : `yukicoder rate-limited the submission (429). Wait ${retryAfterSeconds} seconds and try again.`,
            );
        }

        let credentialValid: boolean | undefined;
        if (status === 401 || status === 403) {
            try {
                credentialValid = await this.checkCredential(credential);
            } catch {
                credentialValid = undefined;
            }
            if (credentialValid === false) {
                return new Error(
                    'yukicoder rejected the submission because the login is not valid. Run "neoj login yukicoder" and try again.',
                );
            }
        }

        if (status >= 400 && status < 500) {
            let languageKnown: boolean | undefined;
            try {
                languageKnown = (await this.getLanguages()).some(
                    (language) => language.id === languageId,
                );
            } catch {
                languageKnown = undefined;
            }
            if (languageKnown === false) {
                return new Error(
                    `yukicoder does not recognize the language ID "${languageId}". Set a valid ID with "neoj languages yukicoder", --platform-language, or languages.<key>.submit.yukicoder.`,
                );
            }
        }

        if (credentialValid === true) {
            return new Error(
                `yukicoder rejected the submission (${status}) even though the login is valid. Check the language ID ("${languageId}") and the source, then try again.`,
            );
        }
        if (credentialValid === undefined && (status === 401 || status === 403)) {
            return new Error(
                `yukicoder rejected the submission (${status}) and the login could not be verified. Run "neoj login yukicoder" and try again, or check the language ID ("${languageId}").`,
            );
        }

        return new Error(`yukicoder submission failed (${status}).`);
    }

    /**
     * Read the account behind a credential.
     *
     * Returns `undefined` when the API rejects the credential (401/403) and
     * throws for transport or server failures, so callers can tell a bad login
     * apart from a broken request.
     */
    async getAuthUser(credential: string): Promise<YukicoderAuthUser | undefined> {
        const normalized = normalizeYukicoderCredential(credential);
        const response = await request(`${API_ORIGIN}/v1/authUser`, {
            headers: {
                Authorization: `Bearer ${normalized}`,
                "User-Agent": USER_AGENT,
            },
        });

        if (response.status === 401 || response.status === 403) {
            return undefined;
        }
        if (!response.ok) {
            throw new Error(`yukicoder login check failed (${response.status}).`);
        }

        const body: unknown = await response.json().catch(() => undefined);
        return parseYukicoderAuthUser(body);
    }

    /** Whether the API accepts the credential. */
    async checkCredential(credential: string): Promise<boolean> {
        return (await this.getAuthUser(credential)) !== undefined;
    }
}
