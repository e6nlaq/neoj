import type { ContestInfo, ContestProblem } from "./contest.js";
import { isTimeoutError } from "./errors.js";
import type { Problem } from "./problem.js";
import { USER_AGENT } from "./user-agent.js";

/** The public site origin. `www.mofecoder.com` is canonicalized to this origin. */
const SITE_ORIGIN = "https://mofecoder.com";
const SITE_ORIGINS = new Set([SITE_ORIGIN, "https://www.mofecoder.com"]);
const API_ORIGIN = "https://api.mofecoder.com";
const REQUEST_TIMEOUT_MS = 15_000;

function buildApiUrl(path: string): URL {
    return new URL(`/api${path}`, API_ORIGIN);
}

/** Slugs become stash path segments, so only path-safe characters are accepted. */
const MOFE_SLUG_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
/** Header values must not contain control characters such as CR or LF. */
const HEADER_VALUE_PATTERN = /^[^\p{Cc}]+$/u;
const SUBMISSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

/** The contest and task slugs identifying a MOFE problem. */
export interface MofeProblemRoute {
    /** The contest slug in `/contests/<contestSlug>/tasks/<taskSlug>`. */
    contestSlug: string;
    /** The task slug in `/contests/<contestSlug>/tasks/<taskSlug>`. */
    taskSlug: string;
}

/** The credentials sent as MOFE authentication headers. */
export interface MofeAuthHeaders {
    accessToken: string;
    client: string;
    uid: string;
}

/** Tokens returned by `POST /api/auth/sign_in`. */
export interface MofeTokens extends MofeAuthHeaders {
    /** Token expiry as a Unix timestamp in seconds from the `expiry` header. */
    expiry: number;
}

/** One entry from `GET /api/languages`. */
export interface MofeLanguage {
    /** The value passed as `lang` when submitting. */
    key: string;
    /** The display name of the language. */
    name: string;
    /** Whether the language can currently be selected. */
    active: boolean;
    /** Whether the language is kept for legacy submissions. */
    legacy: boolean;
    /** The language group, when reported. */
    group?: string;
    /** The display name of the language group, when reported. */
    groupName?: string;
}

/** A MOFE problem, with its stable problem key. */
export type MofeProblem = Problem;

/** The submission page produced by a successful submission. */
export interface MofeSubmission {
    /** Present only when the response body reported a submission ID. */
    submissionId?: string;
    /** The submission page URL. */
    submissionUrl: string;
}

/** One submission returned by the MOFE API. */
export interface MofeSubmissionInfo {
    /** The numeric submission ID as a string. */
    id: string;
    /** The contest that owns the submission. */
    contestSlug: string;
    /** The canonical submission page URL. */
    url: string;
    /** The problem page, when the submission includes its task slug. */
    problemUrl?: string;
    /** The status or verdict label reported by MOFE, such as `AC` or `WJ`. */
    verdict: string;
    /** A secondary judge status, when MOFE reports one. */
    judgeStatus?: string;
    /** The language key or display name reported by MOFE. */
    language?: string;
    /** The submission time as an ISO instant. */
    submittedAt?: string;
    /** Execution time in milliseconds, when reported. */
    timeMs?: number;
    /** Memory usage in kilobytes, when reported. */
    memoryKb?: number;
    /** Whether the judge has not finished yet. */
    pending: boolean;
}

const MOFE_PENDING_STATUSES = new Set([
    "WJ",
    "WR",
    "PENDING",
    "QUEUED",
    "JUDGING",
    "WAITING",
    "RUNNING",
]);

/** Whether a MOFE status or judge status means the judge has not finished. */
export function isMofePendingStatus(status: string | undefined): boolean {
    if (status === undefined) {
        return false;
    }
    return MOFE_PENDING_STATUSES.has(status.trim().toUpperCase());
}

/** A non-2xx response from the MOFE API. */
export class MofeApiError extends Error {
    constructor(
        /** The HTTP status code. */
        readonly status: number,
        /** The parsed JSON body, or raw text when the body was not JSON. */
        readonly body: unknown,
        /** A machine-readable `code` field, when the response carried one. */
        readonly code: string | undefined,
        /** The human-readable error message reported by the server, when present. */
        readonly detail: string | undefined,
        /** Seconds the server asked the client to wait, from `Retry-After`. */
        readonly retryAfterSeconds?: number,
    ) {
        super(
            detail === undefined
                ? `MOFE request failed (${status}).`
                : `MOFE request failed (${status}): ${detail}`,
        );
        this.name = "MofeApiError";
    }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertSlug(value: string, label: string): string {
    if (!MOFE_SLUG_PATTERN.test(value)) {
        throw new TypeError(`Expected a MOFE ${label}: "${value}".`);
    }
    return value;
}

function parseMofeSiteUrl(value: string, kind: "problem" | "contest" | "submission"): URL {
    let siteUrl: URL;
    try {
        siteUrl = new URL(value);
    } catch {
        throw new TypeError(`Expected a MOFE ${kind} URL: "${value}".`);
    }
    if (
        siteUrl.protocol !== "https:" ||
        !SITE_ORIGINS.has(siteUrl.origin) ||
        siteUrl.username ||
        siteUrl.password
    ) {
        throw new TypeError(`Expected a MOFE ${kind} URL: "${value}".`);
    }

    return siteUrl;
}

/** Parse a `/contests/<contestSlug>/tasks/<taskSlug>` URL. */
export function parseMofeProblemRoute(value: string): MofeProblemRoute {
    const problemUrl = parseMofeSiteUrl(value, "problem");
    const segments = problemUrl.pathname.split("/").filter((segment) => segment.length > 0);
    if (
        segments.length !== 4 ||
        segments[0] !== "contests" ||
        segments[2] !== "tasks" ||
        !MOFE_SLUG_PATTERN.test(segments[1] ?? "") ||
        !MOFE_SLUG_PATTERN.test(segments[3] ?? "")
    ) {
        throw new TypeError(`Expected a MOFE problem URL: "${value}".`);
    }

    return {
        contestSlug: segments[1] ?? "",
        taskSlug: segments[3] ?? "",
    };
}

/** The canonical problem page URL. */
export function buildMofeProblemUrl(contestSlug: string, taskSlug: string): URL {
    assertSlug(contestSlug, "contest slug");
    assertSlug(taskSlug, "task slug");
    return new URL(
        `/contests/${encodeURIComponent(contestSlug)}/tasks/${encodeURIComponent(taskSlug)}`,
        SITE_ORIGIN,
    );
}

/** Parse and canonicalize a MOFE problem URL. */
export function parseMofeProblemUrl(value: string): URL {
    const route = parseMofeProblemRoute(value);
    return buildMofeProblemUrl(route.contestSlug, route.taskSlug);
}

/** The canonical contest page URL. */
export function buildMofeContestUrl(contestSlug: string): URL {
    assertSlug(contestSlug, "contest slug");
    return new URL(`/contests/${encodeURIComponent(contestSlug)}`, SITE_ORIGIN);
}

/** The signed-in user's submissions for a contest. */
export function buildMofeSubmissionsUrl(contestSlug: string): URL {
    assertSlug(contestSlug, "contest slug");
    return new URL(`/contests/${encodeURIComponent(contestSlug)}/submissions/me`, SITE_ORIGIN);
}

/** One submission of a contest. */
export function buildMofeSubmissionUrl(contestSlug: string, submissionId: string): URL {
    assertSlug(contestSlug, "contest slug");
    if (!SUBMISSION_ID_PATTERN.test(submissionId)) {
        throw new TypeError(`Expected a MOFE submission ID: "${submissionId}".`);
    }
    return new URL(
        `/contests/${encodeURIComponent(contestSlug)}/submissions/${encodeURIComponent(submissionId)}`,
        SITE_ORIGIN,
    );
}

/**
 * Parse a MOFE submission page URL (`/contests/<contestSlug>/submissions/<id>`).
 *
 * The `/submissions/me` list page is not a submission and is rejected.
 */
export function parseMofeSubmissionUrl(value: string): {
    contestSlug: string;
    submissionId: string;
    url: string;
} {
    const submissionUrl = parseMofeSiteUrl(value, "submission");
    const segments = submissionUrl.pathname.split("/").filter((segment) => segment.length > 0);
    if (
        segments.length !== 4 ||
        segments[0] !== "contests" ||
        segments[2] !== "submissions" ||
        !MOFE_SLUG_PATTERN.test(segments[1] ?? "") ||
        !SUBMISSION_ID_PATTERN.test(segments[3] ?? "") ||
        segments[3] === "me"
    ) {
        throw new TypeError(`Expected a MOFE submission URL: "${value}".`);
    }
    const contestSlug = segments[1] ?? "";
    const submissionId = segments[3] ?? "";
    return {
        contestSlug,
        submissionId,
        url: buildMofeSubmissionUrl(contestSlug, submissionId).href,
    };
}

/**
 * Parse a MOFE contest URL (`/contests/<contestSlug>`, also `/contests/<contestSlug>/tasks`).
 */
export function parseMofeContestUrl(value: string): { id: string; url: string } {
    const contestUrl = parseMofeSiteUrl(value, "contest");
    const segments = contestUrl.pathname.split("/").filter((segment) => segment.length > 0);
    const contestSlug = segments[1] ?? "";
    const isContestPath =
        segments.length === 2 || (segments.length === 3 && segments[2] === "tasks");
    if (segments[0] !== "contests" || !isContestPath || !MOFE_SLUG_PATTERN.test(contestSlug)) {
        throw new TypeError(`Expected a MOFE contest URL: "${value}".`);
    }

    return {
        id: contestSlug,
        url: buildMofeContestUrl(contestSlug).href,
    };
}

/** The stable slug of a MOFE problem, derived from its contest and task slugs. */
export function deriveMofeProblemSlug(contestSlug: string, taskSlug: string): string {
    assertSlug(contestSlug, "contest slug");
    assertSlug(taskSlug, "task slug");
    return `${contestSlug}_${taskSlug}`;
}

function normalizeHeaderValue(value: string, label: string): string {
    if (typeof value !== "string" || value.length === 0 || !HEADER_VALUE_PATTERN.test(value)) {
        throw new Error(`MOFE ${label} contains characters that cannot be sent in a header.`);
    }
    return value;
}

function buildAuthHeaders(auth: MofeAuthHeaders): Record<string, string> {
    return {
        "access-token": normalizeHeaderValue(auth.accessToken, "access token"),
        client: normalizeHeaderValue(auth.client, "client"),
        uid: normalizeHeaderValue(auth.uid, "uid"),
    };
}

export function parseMofeRetryAfterSeconds(response: Response): number | undefined {
    const header = response.headers.get("Retry-After")?.trim();
    if (header === undefined || !/^\d+$/u.test(header)) {
        return undefined;
    }
    const seconds = Number(header);
    return Number.isSafeInteger(seconds) ? seconds : undefined;
}

function extractErrorDetail(body: unknown): string | undefined {
    if (!isPlainRecord(body)) {
        return undefined;
    }
    if (typeof body.error === "string" && body.error.trim() !== "") {
        return body.error.trim();
    }
    if (typeof body.message === "string" && body.message.trim() !== "") {
        return body.message.trim();
    }
    if (Array.isArray(body.errors)) {
        const messages = body.errors.filter(
            (value): value is string => typeof value === "string" && value.trim() !== "",
        );
        if (messages.length > 0) {
            return messages.map((message) => message.trim()).join(" ");
        }
    }
    if (
        isPlainRecord(body.errors) &&
        Array.isArray(body.errors.fullMessages) &&
        body.errors.fullMessages.every((value) => typeof value === "string")
    ) {
        const messages = (body.errors.fullMessages as string[]).map((message) => message.trim());
        if (messages.length > 0) {
            return messages.filter((message) => message !== "").join(" ");
        }
    }
    return undefined;
}

async function parseErrorResponse(response: Response): Promise<MofeApiError> {
    let body: unknown;
    try {
        const text = await response.text();
        if (text.trim() !== "") {
            try {
                body = JSON.parse(text) as unknown;
            } catch {
                body = text;
            }
        }
    } catch {
        // A response body that cannot be read still yields a status-only error.
    }

    const code =
        isPlainRecord(body) && typeof body.code === "string" && body.code !== ""
            ? body.code
            : undefined;
    return new MofeApiError(
        response.status,
        body,
        code,
        extractErrorDetail(body),
        parseMofeRetryAfterSeconds(response),
    );
}

async function request(url: URL, init: RequestInit): Promise<Response> {
    try {
        // API requests carry custom authentication headers and POST bodies, so
        // never let fetch replay them to a redirect target.
        return await fetch(url, {
            ...init,
            redirect: "manual",
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
    } catch (error) {
        if (isTimeoutError(error)) {
            throw new Error(
                `MOFE request timed out after ${REQUEST_TIMEOUT_MS / 1000} seconds. Check your connection and try again.`,
                { cause: error },
            );
        }
        throw new Error("Failed to connect to MOFE.", { cause: error });
    }
}

async function readJson(response: Response, errorMessage: string): Promise<unknown> {
    try {
        return await response.json();
    } catch (error) {
        throw new Error(errorMessage, { cause: error });
    }
}

async function requestJson(url: URL, init: RequestInit, errorMessage: string): Promise<unknown> {
    const response = await request(url, init);
    if (!response.ok) {
        throw await parseErrorResponse(response);
    }
    return readJson(response, errorMessage);
}

function normalizeSampleText(value: string): string {
    return value.replaceAll("\r\n", "\n").trim();
}

function parseMofeTaskDetail(body: unknown, route: MofeProblemRoute): MofeProblem {
    const malformedMessage = "MOFE problem response was malformed.";
    if (!isPlainRecord(body)) {
        throw new Error(malformedMessage);
    }
    const title = typeof body.name === "string" ? body.name.trim() : "";
    if (title === "") {
        throw new Error(malformedMessage);
    }
    const rawSamples = body.samples;
    if (rawSamples !== undefined && rawSamples !== null && !Array.isArray(rawSamples)) {
        throw new Error(malformedMessage);
    }

    const samples: Problem["samples"] = [];
    for (const rawSample of Array.isArray(rawSamples) ? rawSamples : []) {
        if (
            !isPlainRecord(rawSample) ||
            typeof rawSample.input !== "string" ||
            typeof rawSample.output !== "string"
        ) {
            throw new Error(malformedMessage);
        }
        samples.push({
            input: normalizeSampleText(rawSample.input),
            output: normalizeSampleText(rawSample.output),
        });
    }

    const timeLimitMs = parsePositiveNumber(body.execution_time_limit);
    const memoryLimitMiB = parsePositiveNumber(body.execution_memory_limit);

    return {
        url: buildMofeProblemUrl(route.contestSlug, route.taskSlug).href,
        title,
        samples,
        ...(timeLimitMs === undefined ? {} : { timeLimitSeconds: timeLimitMs / 1000 }),
        ...(memoryLimitMiB === undefined ? {} : { memoryLimitMiB }),
        key: {
            platform: "mofe",
            slug: deriveMofeProblemSlug(route.contestSlug, route.taskSlug),
        },
    };
}

function parseMofeLanguage(value: unknown): MofeLanguage {
    const malformedMessage = "MOFE languages response was malformed.";
    if (!isPlainRecord(value)) {
        throw new Error(malformedMessage);
    }
    const key = typeof value.key === "string" ? value.key.trim() : "";
    const name = typeof value.name === "string" ? value.name.trim() : "";
    if (key === "" || name === "" || typeof value.active !== "boolean") {
        throw new Error(malformedMessage);
    }
    if (value.legacy !== undefined && typeof value.legacy !== "boolean") {
        throw new Error(malformedMessage);
    }
    if (value.group !== undefined && typeof value.group !== "string") {
        throw new Error(malformedMessage);
    }
    if (value.group_name !== undefined && typeof value.group_name !== "string") {
        throw new Error(malformedMessage);
    }

    return {
        key,
        name,
        active: value.active,
        legacy: value.legacy === true,
        ...(typeof value.group === "string" && value.group !== "" ? { group: value.group } : {}),
        ...(typeof value.group_name === "string" && value.group_name !== ""
            ? { groupName: value.group_name }
            : {}),
    };
}

function parseSubmissionIdValue(value: unknown): string | undefined {
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
        return String(value);
    }
    if (typeof value === "string") {
        const trimmed = value.trim();
        if (SUBMISSION_ID_PATTERN.test(trimmed)) {
            return trimmed;
        }
    }
    return undefined;
}

function extractSubmissionId(body: unknown): string | undefined {
    const direct = parseSubmissionIdValue(body);
    if (direct !== undefined) {
        return direct;
    }
    if (!isPlainRecord(body)) {
        return undefined;
    }
    for (const key of ["id", "submission_id", "submissionId"]) {
        const id = parseSubmissionIdValue(body[key]);
        if (id !== undefined) {
            return id;
        }
    }
    if (isPlainRecord(body.submission)) {
        return parseSubmissionIdValue(body.submission.id);
    }
    return undefined;
}

async function readSubmissionId(response: Response): Promise<string | undefined> {
    let text: string;
    try {
        text = await response.text();
    } catch {
        return undefined;
    }
    if (text.trim() === "") {
        return undefined;
    }
    try {
        return extractSubmissionId(JSON.parse(text) as unknown);
    } catch {
        return undefined;
    }
}

function parseMofeInstant(value: unknown): string | undefined {
    if (typeof value !== "string" || value.trim() === "") {
        return undefined;
    }
    try {
        return Temporal.Instant.from(value.trim()).toString();
    } catch {
        return undefined;
    }
}

function parseNonNegativeNumber(value: unknown): number | undefined {
    return typeof value === "number" && Number.isFinite(value) && value >= 0
        ? Math.round(value)
        : undefined;
}

function parsePositiveNumber(value: unknown): number | undefined {
    if (typeof value !== "number" && typeof value !== "string") {
        return undefined;
    }
    if (typeof value === "string" && value.trim() === "") {
        return undefined;
    }
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function parseMofeSubmissionInfo(body: unknown, contestSlug: string): MofeSubmissionInfo {
    const malformedMessage = "MOFE submission response was malformed.";
    if (!isPlainRecord(body)) {
        throw new Error(malformedMessage);
    }
    const id = parseSubmissionIdValue(body.id);
    const status = typeof body.status === "string" ? body.status.trim() : "";
    if (id === undefined || status === "") {
        throw new Error(malformedMessage);
    }

    let problemUrl: string | undefined;
    if (isPlainRecord(body.task) && typeof body.task.slug === "string") {
        const taskSlug = body.task.slug.trim();
        if (MOFE_SLUG_PATTERN.test(taskSlug)) {
            problemUrl = buildMofeProblemUrl(contestSlug, taskSlug).href;
        }
    }
    const judgeStatus =
        typeof body.judge_status === "string" && body.judge_status.trim() !== ""
            ? body.judge_status.trim()
            : undefined;
    const language =
        typeof body.lang === "string" && body.lang.trim() !== "" ? body.lang.trim() : undefined;
    const submittedAt = parseMofeInstant(body.timestamp);
    const timeMs = parseNonNegativeNumber(body.execution_time);
    const memoryKb = parseNonNegativeNumber(body.execution_memory);

    return {
        id,
        contestSlug,
        url: buildMofeSubmissionUrl(contestSlug, id).href,
        ...(problemUrl === undefined ? {} : { problemUrl }),
        verdict: status,
        ...(judgeStatus === undefined ? {} : { judgeStatus }),
        ...(language === undefined ? {} : { language }),
        ...(submittedAt === undefined ? {} : { submittedAt }),
        ...(timeMs === undefined ? {} : { timeMs }),
        ...(memoryKb === undefined ? {} : { memoryKb }),
        pending: isMofePendingStatus(status) || isMofePendingStatus(judgeStatus),
    };
}

function parseMofeSubmissionList(body: unknown, contestSlug: string): MofeSubmissionInfo[] {
    const malformedMessage = "MOFE submissions response was malformed.";
    const entries = Array.isArray(body)
        ? body
        : isPlainRecord(body) && Array.isArray(body.data)
          ? body.data
          : isPlainRecord(body) && Array.isArray(body.submissions)
            ? body.submissions
            : undefined;
    if (entries === undefined) {
        throw new Error(malformedMessage);
    }
    return entries.map((entry) => parseMofeSubmissionInfo(entry, contestSlug));
}

/** MOFE API requests: problems, contests, authentication, languages, and submissions. */
export class MofeClient {
    /** Fetch a problem and its samples through the official API. */
    async getProblem(url: string, auth?: MofeAuthHeaders): Promise<MofeProblem> {
        const route = parseMofeProblemRoute(url);
        const response = await requestJson(
            buildApiUrl(
                `/contests/${encodeURIComponent(route.contestSlug)}/tasks/${encodeURIComponent(route.taskSlug)}`,
            ),
            {
                headers: {
                    "User-Agent": USER_AGENT,
                    Accept: "application/json",
                    ...(auth === undefined ? {} : buildAuthHeaders(auth)),
                },
            },
            "MOFE problem response was not valid JSON.",
        );
        return parseMofeTaskDetail(response, route);
    }

    /** Fetch a contest's problem list through the official API. */
    async getContest(slug: string, auth?: MofeAuthHeaders): Promise<ContestInfo> {
        const contestSlug = assertSlug(slug, "contest slug");
        const malformedMessage = "MOFE contest response was malformed.";
        const body = await requestJson(
            buildApiUrl(`/contests/${encodeURIComponent(contestSlug)}`),
            {
                headers: {
                    "User-Agent": USER_AGENT,
                    Accept: "application/json",
                    ...(auth === undefined ? {} : buildAuthHeaders(auth)),
                },
            },
            malformedMessage,
        );
        if (!isPlainRecord(body)) {
            throw new Error(malformedMessage);
        }
        if (body.name !== undefined && typeof body.name !== "string") {
            throw new Error(malformedMessage);
        }
        const rawTasks = body.tasks;
        if (rawTasks !== undefined && rawTasks !== null && !Array.isArray(rawTasks)) {
            throw new Error(malformedMessage);
        }

        const problems: ContestProblem[] = [];
        for (const rawTask of Array.isArray(rawTasks) ? rawTasks : []) {
            if (!isPlainRecord(rawTask)) {
                throw new Error(malformedMessage);
            }
            const taskSlug = typeof rawTask.slug === "string" ? rawTask.slug : "";
            const position = typeof rawTask.position === "string" ? rawTask.position.trim() : "";
            const title = typeof rawTask.name === "string" ? rawTask.name.trim() : "";
            if (!MOFE_SLUG_PATTERN.test(taskSlug) || position === "" || title === "") {
                throw new Error(malformedMessage);
            }
            problems.push({
                label: position,
                title,
                url: buildMofeProblemUrl(contestSlug, taskSlug).href,
            });
        }

        const name = typeof body.name === "string" ? body.name.trim() : "";
        return {
            url: buildMofeContestUrl(contestSlug).href,
            ...(name === "" ? {} : { name }),
            problems,
        };
    }

    /**
     * Log in with a MOFE username and password. The session tokens are
     * returned in response headers and never include the password itself.
     */
    async login(name: string, password: string): Promise<MofeTokens> {
        const response = await request(buildApiUrl("/auth/sign_in"), {
            method: "POST",
            headers: {
                "User-Agent": USER_AGENT,
                "Content-Type": "application/json",
                Accept: "application/json",
            },
            body: JSON.stringify({ name, password }),
        });
        if (!response.ok) {
            throw await parseErrorResponse(response);
        }

        const accessToken = response.headers.get("access-token");
        const client = response.headers.get("client");
        const uid = response.headers.get("uid");
        const expiryHeader = response.headers.get("expiry")?.trim();
        if (
            accessToken === null ||
            accessToken === "" ||
            client === null ||
            client === "" ||
            uid === null ||
            uid === "" ||
            expiryHeader === undefined ||
            !/^\d+$/u.test(expiryHeader)
        ) {
            throw new Error("MOFE login response did not include session tokens.");
        }
        const expiry = Number(expiryHeader);
        if (!Number.isSafeInteger(expiry)) {
            throw new Error("MOFE login response included an invalid token expiry.");
        }

        return {
            accessToken: normalizeHeaderValue(accessToken, "access token"),
            client: normalizeHeaderValue(client, "client"),
            uid: normalizeHeaderValue(uid, "uid"),
            expiry,
        };
    }

    /** Check whether the saved session tokens are still accepted by MOFE. */
    async validateToken(auth: MofeAuthHeaders): Promise<boolean> {
        const response = await request(buildApiUrl("/auth/validate_token"), {
            headers: {
                "User-Agent": USER_AGENT,
                Accept: "application/json",
                ...buildAuthHeaders(auth),
            },
        });
        if (response.status === 401) {
            return false;
        }
        if (!response.ok) {
            throw await parseErrorResponse(response);
        }
        return true;
    }

    /** List every language, including inactive and legacy entries. */
    async getLanguages(): Promise<MofeLanguage[]> {
        const malformedMessage = "MOFE languages response was malformed.";
        const body = await requestJson(
            buildApiUrl("/languages"),
            {
                headers: {
                    "User-Agent": USER_AGENT,
                    Accept: "application/json",
                },
            },
            malformedMessage,
        );
        if (!Array.isArray(body)) {
            throw new Error(malformedMessage);
        }
        return body.map((entry) => parseMofeLanguage(entry));
    }

    /** Fetch one submission and its judge status. */
    async getSubmission(url: string, auth?: MofeAuthHeaders): Promise<MofeSubmissionInfo> {
        const parsed = parseMofeSubmissionUrl(url);
        const body = await requestJson(
            buildApiUrl(
                `/contests/${encodeURIComponent(parsed.contestSlug)}/submissions/${encodeURIComponent(parsed.submissionId)}`,
            ),
            {
                headers: {
                    "User-Agent": USER_AGENT,
                    Accept: "application/json",
                    ...(auth === undefined ? {} : buildAuthHeaders(auth)),
                },
            },
            "MOFE submission response was not valid JSON.",
        );
        return parseMofeSubmissionInfo(body, parsed.contestSlug);
    }

    /** List the signed-in account's submissions for a contest, newest first. */
    async getMySubmissions(
        contestSlug: string,
        auth: MofeAuthHeaders,
        options: { taskSlug?: string; limit?: number } = {},
    ): Promise<MofeSubmissionInfo[]> {
        const slug = assertSlug(contestSlug, "contest slug");
        const body = await requestJson(
            buildApiUrl(`/contests/${encodeURIComponent(slug)}/submissions`),
            {
                headers: {
                    "User-Agent": USER_AGENT,
                    Accept: "application/json",
                    ...buildAuthHeaders(auth),
                },
            },
            "MOFE submissions response was not valid JSON.",
        );
        let submissions = parseMofeSubmissionList(body, slug);
        if (options.taskSlug !== undefined && options.taskSlug !== "") {
            const expected = buildMofeProblemUrl(slug, options.taskSlug).href;
            submissions = submissions.filter((submission) => submission.problemUrl === expected);
        }
        return options.limit === undefined ? submissions : submissions.slice(0, options.limit);
    }

    /**
     * Submit source code as plain text. MOFE may omit a submission ID from the
     * response, in which case the returned URL is the user's submissions page.
     */
    async submit(
        url: string,
        auth: MofeAuthHeaders,
        languageKey: string,
        source: string,
    ): Promise<MofeSubmission> {
        const route = parseMofeProblemRoute(url);
        const trimmedLanguage = languageKey.trim();
        if (trimmedLanguage === "") {
            throw new Error("MOFE language key cannot be empty.");
        }

        const submitUrl = buildApiUrl(
            `/contests/${encodeURIComponent(route.contestSlug)}/tasks/${encodeURIComponent(route.taskSlug)}/submit`,
        );
        submitUrl.searchParams.set("lang", trimmedLanguage);
        const response = await request(submitUrl, {
            method: "POST",
            headers: {
                "User-Agent": USER_AGENT,
                "Content-Type": "text/plain",
                Accept: "application/json",
                ...buildAuthHeaders(auth),
            },
            body: source,
        });
        if (!response.ok) {
            throw await parseErrorResponse(response);
        }

        const submissionId = await readSubmissionId(response);
        return {
            ...(submissionId === undefined ? {} : { submissionId }),
            submissionUrl:
                submissionId === undefined
                    ? buildMofeSubmissionsUrl(route.contestSlug).href
                    : buildMofeSubmissionUrl(route.contestSlug, submissionId).href,
        };
    }
}
