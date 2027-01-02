import type { ContestInfo, ContestProblem } from "./contest.js";
import { isTimeoutError } from "./errors.js";
import type { Problem, ProblemSample } from "./problem.js";
import { USER_AGENT } from "./user-agent.js";

/** The public API origin, documented at https://www.share-oj.net/docs/api. */
const API_ORIGIN = "https://api.share-oj.net";
/** The site origin that serves problem pages with the 22-character IDs. */
const SITE_ORIGIN = "https://www.share-oj.net";
/** Origins allowed to serve sample files; redirects are revalidated against this set. */
const SAMPLE_FILE_ORIGINS = new Set([API_ORIGIN, SITE_ORIGIN]);
/**
 * Amazon S3 hosts used by ShareOJ for sample files that are too large to inline.
 * The samples endpoint returns short-lived presigned URLs to its judge bucket,
 * so virtual-hosted and path-style S3 hosts in every region are accepted.
 */
const S3_HOST_PATTERN =
    /^(?:[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.)?s3(?:[.-](?:dualstack[.-])?[a-z0-9-]+)?\.amazonaws\.com(?:\.cn)?$/u;
const REQUEST_TIMEOUT_MS = 15_000;
/** Cap on the sample list accepted for one ShareOJ problem. */
const MAX_SHARE_OJ_SAMPLES = 200;
/** Cap on one inline or file-backed sample side. */
const MAX_SHARE_OJ_SAMPLE_SIDE_BYTES = 32 * 1024 * 1024;
/** Maximum sample file downloads in flight at once. */
const SAMPLE_DOWNLOAD_CONCURRENCY = 4;
/** Maximum redirects followed for one sample file download. */
const MAX_SAMPLE_FILE_REDIRECTS = 5;
const SHA256_PATTERN = /^[0-9a-f]{64}$/iu;

/** UUIDs as used by the public API. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
/** The 22-character base62 short IDs carried by the site page URLs. */
const SHORT_ID_PATTERN = /^[0-9A-Za-z]{22}$/u;

const BASE62_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/**
 * Convert the 22-character base62 site short ID into the UUID used by the API.
 *
 * This mirrors the site's own `web/shared/utils/short-id.ts` conversion. The
 * result must still look like a UUID so that malformed input is rejected.
 */
export function decodeShareOjShortId(shortId: string): string {
    if (!SHORT_ID_PATTERN.test(shortId)) {
        throw new TypeError(`Expected a ShareOJ ID: "${shortId}".`);
    }

    let value = 0n;
    for (const character of shortId) {
        value = value * 62n + BigInt(BASE62_ALPHABET.indexOf(character));
    }

    const hex = value.toString(16).padStart(32, "0");
    const uuid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    if (!UUID_PATTERN.test(uuid)) {
        throw new TypeError(`Expected a ShareOJ ID: "${shortId}".`);
    }

    return uuid;
}

/** Convert the API UUID back into the 22-character site short ID. */
export function encodeShareOjShortId(uuid: string): string {
    if (!UUID_PATTERN.test(uuid)) {
        throw new TypeError(`Expected a ShareOJ problem UUID: "${uuid}".`);
    }

    let value = BigInt(`0x${uuid.replaceAll("-", "")}`);
    const base = 62n;
    let out = "";
    for (let index = 0; index < 22; index++) {
        out = BASE62_ALPHABET[Number(value % base)] + out;
        value /= base;
    }

    return out;
}

/**
 * Validate and normalize a UUID string taken from user input.
 *
 * The API documents lowercase UUIDs, so an uppercase copy is normalized rather
 * than sent back to be rejected.
 */
export function parseShareOjUuid(value: string): string {
    const uuid = value.trim().toLowerCase();
    if (!UUID_PATTERN.test(uuid)) {
        throw new TypeError(`Expected a ShareOJ UUID: "${value}".`);
    }

    return uuid;
}

/**
 * Parse one of the accepted problem identifiers:
 *
 * - site URL: `https://www.share-oj.net/problems/<22-char base62 ID>`
 * - bare UUID: `02515831-bafa-45f1-8ab7-ff8ffd7b5c13`
 * - bare short ID: `04N9rxR9eGNCjAvBNfjU8Z`
 *
 * The normalized result is the API UUID.
 */
export function parseShareOjProblemId(value: string): string {
    const trimmed = value.trim();
    if (UUID_PATTERN.test(trimmed)) {
        return parseShareOjUuid(trimmed);
    }
    if (SHORT_ID_PATTERN.test(trimmed)) {
        return decodeShareOjShortId(trimmed);
    }

    return decodeShareOjShortId(extractShareOjShortId(trimmed));
}

/** Parse and validate a ShareOJ problem page URL. */
export function parseShareOjProblemUrl(value: string): URL {
    const problemUrl = parseShareOjSiteUrl(value);

    const segments = problemUrl.pathname.split("/").filter((segment) => segment.length > 0);
    if (segments.length !== 2 || segments[0] !== "problems") {
        throw new TypeError(`Expected a ShareOJ problem URL: "${value}".`);
    }
    decodeShareOjShortId(segments[1] ?? "");

    return problemUrl;
}

function parseShareOjSiteUrl(value: string): URL {
    let problemUrl: URL;
    try {
        problemUrl = new URL(value);
    } catch {
        throw new TypeError(`Expected a ShareOJ problem URL: "${value}".`);
    }
    if (problemUrl.username || problemUrl.password || problemUrl.origin !== SITE_ORIGIN) {
        throw new TypeError(`Expected a ShareOJ problem URL: "${value}".`);
    }

    return problemUrl;
}

// A, B, ..., Z, AA, AB, ... in contest order, mirroring the site's own labeling.
const CONTEST_PROBLEM_LABEL_PATTERN = /^[A-Z]{1,3}$/u;

/** The zero-based contest order of a problem label; the inverse of `encodeShareOjProblemLabel`. */
export function parseShareOjProblemLabel(label: string): number {
    if (!CONTEST_PROBLEM_LABEL_PATTERN.test(label)) {
        throw new TypeError(`Expected a ShareOJ contest problem label: "${label}".`);
    }

    let index = 0;
    for (const character of label) {
        index = index * 26 + (character.charCodeAt(0) - 64);
    }

    return index - 1;
}

/** The contest problem label of a zero-based contest order, `A, B, ..., Z, AA, AB, ...`. */
export function encodeShareOjProblemLabel(index: number): string {
    if (!Number.isInteger(index) || index < 0) {
        throw new TypeError(`Expected a non-negative contest problem index: "${index}".`);
    }

    return index < 26
        ? String.fromCharCode(65 + index)
        : encodeShareOjProblemLabel(Math.floor(index / 26) - 1) +
              encodeShareOjProblemLabel(index % 26);
}

/** The parts of a ShareOJ contest problem URL (`/contests/<id>/<label>`). */
export interface ShareOjContestProblemRoute {
    /** The validated 22-character site short ID of the contest. */
    contestShortId: string;
    /** The contest problem label, such as `A` or `AB`. */
    label: string;
}

/** Parse and validate a ShareOJ contest problem URL (`/contests/<id>/<label>`). */
export function parseShareOjContestProblemUrl(value: string): ShareOjContestProblemRoute {
    const contestUrl = parseShareOjSiteUrl(value);
    const segments = contestUrl.pathname.split("/").filter((segment) => segment.length > 0);
    if (segments.length !== 3 || segments[0] !== "contests") {
        throw new TypeError(`Expected a ShareOJ contest problem URL: "${value}".`);
    }
    decodeShareOjShortId(segments[1] ?? "");
    parseShareOjProblemLabel(segments[2] ?? "");

    return { contestShortId: segments[1] ?? "", label: segments[2] ?? "" };
}

/** Parse and validate a ShareOJ contest page URL. */
export function parseShareOjContestUrl(value: string): { id: string; url: string } {
    const contestUrl = parseShareOjSiteUrl(value);
    const segments = contestUrl.pathname.split("/").filter((segment) => segment.length > 0);
    if (segments.length !== 2 || segments[0] !== "contests") {
        throw new TypeError(`Expected a ShareOJ contest URL: "${value}".`);
    }

    const contestShortId = segments[1] ?? "";
    decodeShareOjShortId(contestShortId);
    return {
        id: contestShortId,
        url: buildShareOjContestUrl(contestShortId).href,
    };
}

interface ShareOjContestDetail {
    title?: string;
    problems?: Array<{ id?: string; title?: string } | undefined> | null;
}

/** Parse a contest API response into its ordered problem list. */
export function parseShareOjContestDetail(value: unknown, contestShortId: string): ContestInfo {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new Error("ShareOJ contest response was malformed.");
    }

    const contest = value as ShareOjContestDetail;
    const name = typeof contest.title === "string" ? contest.title.trim() : "";
    const entries = Array.isArray(contest.problems) ? contest.problems : [];
    if (entries.length === 0) {
        throw new Error(
            "The ShareOJ contest has no problems. It may not have started yet, or its problems may not be visible.",
        );
    }

    const problems: ContestProblem[] = [];
    for (const [index, entry] of entries.entries()) {
        const problemId = typeof entry?.id === "string" ? entry.id.trim() : "";
        if (problemId === "") {
            throw new Error(
                "The ShareOJ contest has not started, or its problems are not visible yet. Problem URLs become available after the contest starts.",
            );
        }

        const label = encodeShareOjProblemLabel(index);
        const title = typeof entry?.title === "string" ? entry.title.trim() : "";
        problems.push({
            label,
            title: title === "" ? label : title,
            url: new URL(`/contests/${contestShortId}/${label}`, SITE_ORIGIN).href,
        });
    }

    return {
        url: buildShareOjContestUrl(contestShortId).href,
        ...(name === "" ? {} : { name }),
        problems,
    };
}

/** The contest page of a contest problem's contest. */
export function buildShareOjContestUrl(contestShortId: string): URL {
    return new URL(`/contests/${contestShortId}`, SITE_ORIGIN);
}

/** The problem's own submissions view, which needs a login. */
export function buildShareOjProblemSubmissionsUrl(shortId: string): URL {
    const url = new URL(`/problems/${shortId}`, SITE_ORIGIN);
    url.searchParams.set("view", "my-submissions");

    return url;
}

/** The contest's submissions list narrowed to one problem label, for the current user. */
export function buildShareOjContestSubmissionsUrl(contestShortId: string, label: string): URL {
    const url = new URL(`/contests/${contestShortId}`, SITE_ORIGIN);
    url.searchParams.set("view", "my-submissions");
    url.searchParams.set("problem", label);

    return url;
}

/** The validated 22-character site short ID of a ShareOJ problem URL. */
export function extractShareOjShortId(value: string | URL): string {
    const problemUrl = parseShareOjProblemUrl(value.toString());

    // `parseShareOjProblemUrl` validated the segment, so it can be reused as is.
    return problemUrl.pathname.split("/").filter((segment) => segment.length > 0)[1] ?? "";
}

interface ShareOjProblemDetail {
    title?: unknown;
    markdown?: unknown;
    timeLimitMs?: unknown;
    memoryLimitMb?: unknown;
}

/** One sample, with the inline input/output text resolved. */
export type ShareOjResolvedSample = ProblemSample;

/** A ShareOJ problem, with the stable key of the underlying problem. */
export type ShareOjProblem = Problem;

/** A sample file that could not be downloaded or verified. */
export class ShareOjSampleDownloadError extends Error {
    constructor(message: string, options?: { cause?: unknown }) {
        super(message, options);
        this.name = "ShareOjSampleDownloadError";
    }
}

async function request(url: URL, init: RequestInit): Promise<Response> {
    const timeoutSignal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const signal =
        init.signal === undefined || init.signal === null
            ? timeoutSignal
            : AbortSignal.any([init.signal, timeoutSignal]);
    try {
        return await fetch(url, { ...init, signal });
    } catch (error) {
        if (isTimeoutError(error)) {
            throw new Error(
                `ShareOJ request timed out after ${REQUEST_TIMEOUT_MS / 1000} seconds. Check your connection and try again.`,
                { cause: error },
            );
        }
        throw new Error("Failed to connect to ShareOJ.", { cause: error });
    }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readJson(response: Response, errorMessage: string): Promise<unknown> {
    try {
        return await response.json();
    } catch (error) {
        throw new Error(errorMessage, { cause: error });
    }
}

async function requestJson<T>(url: URL, errorMessage: string): Promise<T> {
    const response = await request(url, {
        headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
    });
    if (!response.ok) {
        throw await parseErrorResponse(response);
    }

    const body = await readJson(response, errorMessage);
    if (!isPlainRecord(body)) {
        throw new Error(errorMessage);
    }

    return body as T;
}

/**
 * Resolve the text of one side (input or output) of a sample.
 *
 * A sample side is either inline text or a file reference. When a file is
 * referenced, the inline text is an empty placeholder (the site's own editor
 * and generator write `""` there), so the file is authoritative. The download
 * is validated against the reported size and SHA-256 hash before it is used.
 */
function validateSampleFileUrl(fileUrl: URL, label: string, sampleName: string): void {
    if (fileUrl.protocol !== "https:") {
        throw new ShareOjSampleDownloadError(
            `The ${label} of ShareOJ sample "${sampleName}" has a non-HTTPS download URL.`,
        );
    }
    if (fileUrl.username || fileUrl.password) {
        throw new ShareOjSampleDownloadError(
            `The ${label} of ShareOJ sample "${sampleName}" has an invalid download URL.`,
        );
    }
    const isS3Url = fileUrl.port === "" && S3_HOST_PATTERN.test(fileUrl.hostname);
    if (!SAMPLE_FILE_ORIGINS.has(fileUrl.origin) && !isS3Url) {
        throw new ShareOjSampleDownloadError(
            `The ${label} of ShareOJ sample "${sampleName}" has a download URL outside ShareOJ.`,
        );
    }
}

async function discardBody(response: Response): Promise<void> {
    if (response.body !== null) {
        await response.body.cancel().catch(() => undefined);
    }
}

async function fetchSampleFile(
    fileUrl: URL,
    label: string,
    sampleName: string,
    signal: AbortSignal,
): Promise<Response> {
    let currentUrl = fileUrl;
    for (let redirects = 0; ; redirects += 1) {
        const response = await request(currentUrl, {
            headers: { "User-Agent": USER_AGENT },
            redirect: "manual",
            signal,
        });
        if (response.status < 300 || response.status >= 400) {
            return response;
        }

        const location = response.headers.get("Location")?.trim() ?? "";
        await discardBody(response);
        if (redirects >= MAX_SAMPLE_FILE_REDIRECTS) {
            throw new ShareOjSampleDownloadError(
                `The ${label} of ShareOJ sample "${sampleName}" redirected too many times.`,
            );
        }
        if (location === "") {
            throw new ShareOjSampleDownloadError(
                `The ${label} of ShareOJ sample "${sampleName}" redirected without a location.`,
            );
        }

        let nextUrl: URL;
        try {
            nextUrl = new URL(location, currentUrl);
        } catch {
            throw new ShareOjSampleDownloadError(
                `The ${label} of ShareOJ sample "${sampleName}" has an invalid download URL.`,
            );
        }
        validateSampleFileUrl(nextUrl, label, sampleName);
        currentUrl = nextUrl;
    }
}

async function resolveSampleText(
    inline: unknown,
    file: unknown,
    label: string,
    sampleName: string,
    signal: AbortSignal,
): Promise<string> {
    if (file === undefined || file === null) {
        if (typeof inline === "string") {
            if (new TextEncoder().encode(inline).byteLength > MAX_SHARE_OJ_SAMPLE_SIDE_BYTES) {
                throw new Error(
                    `The ${label} of ShareOJ sample "${sampleName}" exceeds the ${
                        MAX_SHARE_OJ_SAMPLE_SIDE_BYTES / (1024 * 1024)
                    } MiB sample limit.`,
                );
            }
            return inline;
        }
        throw new Error(`ShareOJ sample "${sampleName}" is missing its ${label}.`);
    }

    if (!isPlainRecord(file)) {
        throw new ShareOjSampleDownloadError(
            `The ${label} of ShareOJ sample "${sampleName}" has an invalid download reference.`,
        );
    }
    const { url, size, sha256 } = file;
    if (typeof url !== "string" || url === "") {
        throw new ShareOjSampleDownloadError(
            `The ${label} of ShareOJ sample "${sampleName}" has an invalid download URL.`,
        );
    }
    if (
        size !== undefined &&
        (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0)
    ) {
        throw new ShareOjSampleDownloadError(
            `The ${label} of ShareOJ sample "${sampleName}" has an invalid size.`,
        );
    }
    if (sha256 !== undefined && (typeof sha256 !== "string" || !SHA256_PATTERN.test(sha256))) {
        throw new ShareOjSampleDownloadError(
            `The ${label} of ShareOJ sample "${sampleName}" has an invalid SHA-256 hash.`,
        );
    }
    if (size !== undefined && size > MAX_SHARE_OJ_SAMPLE_SIDE_BYTES) {
        throw new ShareOjSampleDownloadError(
            `The ${label} of ShareOJ sample "${sampleName}" exceeds the ${
                MAX_SHARE_OJ_SAMPLE_SIDE_BYTES / (1024 * 1024)
            } MiB download limit.`,
        );
    }

    // The URL comes from the API. Only HTTPS downloads from ShareOJ or its S3
    // storage are accepted, including every redirect hop.
    let fileUrl: URL;
    try {
        fileUrl = new URL(url);
    } catch {
        throw new ShareOjSampleDownloadError(
            `The ${label} of ShareOJ sample "${sampleName}" has an invalid download URL.`,
        );
    }
    validateSampleFileUrl(fileUrl, label, sampleName);

    const response = await fetchSampleFile(fileUrl, label, sampleName, signal);
    if (!response.ok) {
        throw new ShareOjSampleDownloadError(
            `Downloading the ${label} of ShareOJ sample "${sampleName}" failed (${response.status}).`,
        );
    }

    // Compare the raw bytes: a text length counts UTF-16 units, and decoding
    // and re-encoding would not reproduce the original file byte for byte.
    const bytes = await readSampleDownload(response, label, sampleName);
    if (size !== undefined && bytes.byteLength !== size) {
        throw new ShareOjSampleDownloadError(
            `The downloaded ${label} of ShareOJ sample "${sampleName}" has an unexpected size (${bytes.byteLength}, expected ${size}).`,
        );
    }

    if (sha256 !== undefined) {
        const digest = await crypto.subtle.digest("SHA-256", bytes);
        const hash = [...new Uint8Array(digest)]
            .map((byte) => byte.toString(16).padStart(2, "0"))
            .join("");
        if (hash !== sha256.toLowerCase()) {
            throw new ShareOjSampleDownloadError(
                `The downloaded ${label} of ShareOJ sample "${sampleName}" does not match its SHA-256 hash.`,
            );
        }
    }

    return new TextDecoder().decode(bytes);
}

async function readSampleDownload(
    response: Response,
    label: string,
    sampleName: string,
): Promise<Uint8Array<ArrayBuffer>> {
    const limitText = `${MAX_SHARE_OJ_SAMPLE_SIDE_BYTES / (1024 * 1024)} MiB`;
    const tooLarge = (): Error =>
        new ShareOjSampleDownloadError(
            `The ${label} of ShareOJ sample "${sampleName}" exceeds the ${limitText} download limit.`,
        );

    const contentLength = response.headers.get("Content-Length")?.trim();
    if (contentLength !== undefined && /^\d+$/u.test(contentLength)) {
        const length = Number(contentLength);
        if (Number.isSafeInteger(length) && length > MAX_SHARE_OJ_SAMPLE_SIDE_BYTES) {
            if (response.body !== null) {
                await response.body.cancel().catch(() => undefined);
            }
            throw tooLarge();
        }
    }

    if (response.body === null) {
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.byteLength > MAX_SHARE_OJ_SAMPLE_SIDE_BYTES) {
            throw tooLarge();
        }
        return bytes;
    }

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) {
                break;
            }
            total += value.byteLength;
            if (total > MAX_SHARE_OJ_SAMPLE_SIDE_BYTES) {
                await reader.cancel().catch(() => undefined);
                throw tooLarge();
            }
            chunks.push(value);
        }
    } catch (error) {
        if (error instanceof ShareOjSampleDownloadError) {
            throw error;
        }
        await reader.cancel().catch(() => undefined);
        throw new ShareOjSampleDownloadError(
            `Downloading the ${label} of ShareOJ sample "${sampleName}" failed.`,
            { cause: error },
        );
    } finally {
        reader.releaseLock();
    }

    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return bytes;
}

async function mapWithConcurrency<T, R>(
    items: readonly T[],
    limit: number,
    mapper: (item: T, index: number, signal: AbortSignal) => Promise<R>,
): Promise<R[]> {
    const results: R[] = [];
    let nextIndex = 0;
    let firstError: unknown;
    let failed = false;
    const controller = new AbortController();
    const worker = async (): Promise<void> => {
        while (!failed) {
            const index = nextIndex;
            nextIndex += 1;
            if (index >= items.length) {
                return;
            }
            try {
                results[index] = await mapper(items[index]!, index, controller.signal);
            } catch (error) {
                if (!failed) {
                    failed = true;
                    firstError = error;
                    controller.abort(error);
                }
                return;
            }
        }
    };
    const workers = Array.from(
        { length: Math.min(limit, items.length) },
        async () => await worker(),
    );
    await Promise.all(workers);
    if (failed) {
        throw firstError;
    }
    return results;
}

function normalizeSampleText(value: string): string {
    return value.replaceAll("\r\n", "\n").replace(/\n$/u, "");
}

/** A heading or fenced code block of a ShareOJ statement, in source order. */
type ShareOjMarkdownToken =
    | { type: "heading"; level: number; text: string }
    | { type: "code"; content: string };

/**
 * Split a statement into headings and fenced code blocks.
 *
 * Only those two constructs matter for samples, and prose (including blank
 * lines) merely separates them. An unclosed fence is dropped so a malformed
 * statement cannot turn the rest of the text into a sample.
 */
function tokenizeShareOjMarkdown(markdown: string): ShareOjMarkdownToken[] {
    const tokens: ShareOjMarkdownToken[] = [];
    let fence: { marker: string; length: number; lines: string[] } | undefined;

    for (const line of markdown.split(/\r?\n/u)) {
        if (fence !== undefined) {
            const close = /^\s*(`{3,}|~{3,})\s*$/u.exec(line);
            if (
                close?.[1] !== undefined &&
                close[1].charAt(0) === fence.marker &&
                close[1].length >= fence.length
            ) {
                tokens.push({ type: "code", content: fence.lines.join("\n") });
                fence = undefined;
            } else {
                fence.lines.push(line);
            }
            continue;
        }

        const open = /^\s*(`{3,}|~{3,})/u.exec(line);
        if (open?.[1] !== undefined) {
            fence = { marker: open[1].charAt(0), length: open[1].length, lines: [] };
            continue;
        }

        const heading = /^(#{1,6})\s+(.*?)\s*$/u.exec(line);
        if (heading?.[1] !== undefined && heading[2] !== undefined) {
            tokens.push({ type: "heading", level: heading[1].length, text: heading[2] });
        }
    }

    return tokens;
}

interface ShareOjPartialSample {
    input?: string;
    output?: string;
}

/**
 * Read the samples written in a ShareOJ statement.
 *
 * ShareOJ statements use either `## サンプル N` with `### 入力` / `### 出力`,
 * or `### 入力例 N` / `### 出力例 N`; both may carry the site's
 * `<!-- sample-begin: ... -->` markers. Only the first fenced block under a
 * heading is a sample, so code in the explanation after it is ignored. This is
 * a best-effort reader for the conventions authors use; the public API stays
 * authoritative once the problem is published.
 */
export function parseShareOjMarkdownSamples(markdown: string): ProblemSample[] {
    const tokens = tokenizeShareOjMarkdown(markdown);
    const samples: ProblemSample[] = [];
    const numbered = new Map<number, ShareOjPartialSample>();
    let group: { level: number; sample: ShareOjPartialSample } | undefined;
    let pending: { target: ShareOjPartialSample; side: "input" | "output" } | undefined;

    const finishGroup = (): void => {
        if (group !== undefined) {
            const { input, output } = group.sample;
            if (input !== undefined && output !== undefined) {
                samples.push({
                    input: normalizeSampleText(input),
                    output: normalizeSampleText(output),
                });
            }
        }
        group = undefined;
        pending = undefined;
    };

    const numberedSample = (number: number): ShareOjPartialSample => {
        let sample = numbered.get(number);
        if (sample === undefined) {
            sample = {};
            numbered.set(number, sample);
        }

        return sample;
    };

    for (const token of tokens) {
        if (token.type === "code") {
            if (pending !== undefined) {
                pending.target[pending.side] ??= token.content;
                pending = undefined;
            }
            continue;
        }

        const { level, text } = token;
        if (group !== undefined && level <= group.level) {
            finishGroup();
        }

        if (/^(?:サンプル|Sample)(?:\s*(\d+))?$/iu.test(text)) {
            finishGroup();
            group = { level, sample: {} };
            continue;
        }

        const inputMatch = /^(?:入力(?:例)?|Input(?:\s+Example)?)(?:\s*(\d+))?$/iu.exec(text);
        if (inputMatch !== null) {
            if (inputMatch[1] !== undefined) {
                pending = { target: numberedSample(Number(inputMatch[1])), side: "input" };
            } else if (group !== undefined) {
                pending = { target: group.sample, side: "input" };
            } else {
                pending = undefined;
            }
            continue;
        }

        const outputMatch = /^(?:出力(?:例)?|Output(?:\s+Example)?)(?:\s*(\d+))?$/iu.exec(text);
        if (outputMatch !== null) {
            if (outputMatch[1] !== undefined) {
                pending = { target: numberedSample(Number(outputMatch[1])), side: "output" };
            } else if (group !== undefined) {
                pending = { target: group.sample, side: "output" };
            } else {
                pending = undefined;
            }
            continue;
        }

        pending = undefined;
    }

    finishGroup();

    for (const number of [...numbered.keys()].sort((left, right) => left - right)) {
        const { input, output } = numbered.get(number)!;
        if (input !== undefined && output !== undefined) {
            samples.push({
                input: normalizeSampleText(input),
                output: normalizeSampleText(output),
            });
        }
    }

    return samples;
}

/** A non-2xx response from the ShareOJ API, with its error code when present. */
export class ShareOjApiError extends Error {
    constructor(
        readonly status: number,
        readonly code: string | undefined,
        /** Seconds the server asked the client to wait, from `Retry-After`, when it sent one. */
        readonly retryAfterSeconds?: number,
    ) {
        super(
            code === undefined
                ? `ShareOJ request failed (${status}).`
                : `ShareOJ request failed (${status}, "${code}").`,
        );
        this.name = "ShareOjApiError";
    }
}

/** Tokens returned by `/auth/login`, `/auth/challenge`, and `/auth/refresh`. */
export interface ShareOjTokens {
    /** The bearer token for authenticated API calls. */
    accessToken: string;
    /** Long-lived; absent when the server did not return one. */
    refreshToken?: string;
    /** Absolute expiry instant of the access token, when reported. */
    expiresAt?: Temporal.Instant;
}

/** A Cognito-style login challenge that must be continued with `/auth/challenge`. */
export interface ShareOjChallenge {
    /** The challenge name, such as an MFA method. */
    name: string;
    /** The challenge session to send back. */
    session: string;
    /** The challenge parameters the user must answer. */
    parameters: Record<string, string>;
}

/** The public profile of the signed-in user. */
export interface ShareOjProfile {
    /** The unique public handle, for example `loop0919`. */
    handle: string;
}

/** A submission runtime reported by `/runtimes`. */
export interface ShareOjRuntime {
    /** The value submitted as `runtime`. */
    id: string;
    /** The display name of the runtime. */
    label: string;
}

/** The `/runtimes` response: selectable runtimes and the judge's maintenance flag. */
export interface ShareOjRuntimeStatus {
    /** The runtimes a submission may select. */
    runtimes: ShareOjRuntime[];
    /** Older runtime IDs mapped to the runtime that replaces them. */
    replacements: Record<string, string>;
    /** Legacy runtimes still accepted by the judge, keyed by their own IDs. */
    compatibility: ShareOjRuntime[];
    /** True while judging is in maintenance and submissions are refused. */
    maintenance: boolean;
}

/** The body of a submission request. */
export interface ShareOjSubmissionRequest {
    /** The API UUID of the problem. */
    problemId: string;
    /** Set when the problem belongs to a contest and the user participates. */
    contestId?: string;
    /** The runtime ID from {@link ShareOjClient.getRuntimes}. */
    runtime: string;
    /** The source code to submit. */
    source: string;
}

/** The submission ID returned by the API. */
export interface ShareOjSubmission {
    /** The API UUID of the submission. */
    id: string;
}

/** One submission returned by the ShareOJ API. */
export interface ShareOjSubmissionInfo {
    /** The API UUID of the submission. */
    id: string;
    /** The canonical submission page URL. */
    url: string;
    /** The API UUID of the submitted problem. */
    problemId: string;
    /** The problem page URL, when the problem ID is a valid UUID. */
    problemUrl?: string;
    /** The API UUID of the contest, when the submission belongs to one. */
    contestId?: string;
    /** The contest page URL, when the submission belongs to one. */
    contestUrl?: string;
    /** The problem title, when reported. */
    problemTitle?: string;
    /** The runtime ID or language name used for the submission. */
    language?: string;
    /** The verdict label, or the queue status while the judge has not finished. */
    verdict: string;
    /** The raw queue status reported by the API, such as `QUEUED`, `RUNNING`, or `DONE`. */
    status: string;
    /** The submission time as an ISO instant. */
    submittedAt?: string;
    /** Execution time in milliseconds, when reported. */
    timeMs?: number;
    /** Memory usage in kilobytes, when reported. */
    memoryKb?: number;
    /** Whether the judge has not finished yet. */
    pending: boolean;
}

function parseShareOjSubmissionIdentifier(value: string): { uuid: string; shortId: string } {
    const trimmed = value.trim();
    if (UUID_PATTERN.test(trimmed)) {
        const uuid = parseShareOjUuid(trimmed);
        return { uuid, shortId: encodeShareOjShortId(uuid) };
    }
    if (SHORT_ID_PATTERN.test(trimmed)) {
        return { uuid: decodeShareOjShortId(trimmed), shortId: trimmed };
    }
    throw new TypeError(`Expected a ShareOJ submission ID: "${value}".`);
}

/**
 * Parse a ShareOJ submission identifier (an API UUID or a 22-character site
 * short ID) into the API UUID.
 */
export function parseShareOjSubmissionId(value: string): string {
    return parseShareOjSubmissionIdentifier(value).uuid;
}

/** The canonical site URL and API UUID of a ShareOJ submission URL. */
export interface ShareOjSubmissionRoute {
    /** The API UUID of the submission. */
    id: string;
    /** The 22-character site short ID of the submission. */
    shortId: string;
    /** The 22-character site short ID of the contest, when present. */
    contestShortId?: string;
    /** The canonical site URL of the submission. */
    url: string;
}

/**
 * Parse a ShareOJ submission page URL.
 *
 * Accepted forms are the site's own submission pages
 * (`/my/submissions/<id>`, `/contests/<contest>/my-submissions/<id>`) and the
 * public `/submissions/<id>` path. Both UUID and short IDs are accepted.
 */
export function parseShareOjSubmissionUrl(value: string): ShareOjSubmissionRoute {
    const submissionUrl = parseShareOjSiteUrl(value);
    const segments = submissionUrl.pathname.split("/").filter((segment) => segment.length > 0);
    let contestShortId: string | undefined;
    let identifier: string;
    if (segments.length === 3 && segments[0] === "my" && segments[1] === "submissions") {
        identifier = segments[2] ?? "";
    } else if (
        segments.length === 4 &&
        segments[0] === "contests" &&
        segments[2] === "my-submissions"
    ) {
        contestShortId = segments[1] ?? "";
        decodeShareOjShortId(contestShortId);
        identifier = segments[3] ?? "";
    } else if (segments.length === 2 && segments[0] === "submissions") {
        identifier = segments[1] ?? "";
    } else {
        throw new TypeError(`Expected a ShareOJ submission URL: "${value}".`);
    }

    const { uuid, shortId } = parseShareOjSubmissionIdentifier(identifier);
    return {
        id: uuid,
        shortId,
        ...(contestShortId === undefined ? {} : { contestShortId }),
        url: buildShareOjSubmissionUrl(uuid, contestShortId),
    };
}

/** Read an integer `Retry-After` header, ignoring HTTP-date and malformed values. */
function parseRetryAfterSeconds(response: Response): number | undefined {
    const header = response.headers.get("Retry-After")?.trim();
    if (header === undefined || !/^\d+$/u.test(header)) {
        return undefined;
    }
    const seconds = Number(header);

    return Number.isSafeInteger(seconds) ? seconds : undefined;
}

/** Map a non-2xx API response with a JSON error body into `ShareOjApiError`. */
async function parseErrorResponse(response: Response): Promise<ShareOjApiError> {
    let code: string | undefined;
    try {
        const body: unknown = await response.json();
        if (
            typeof body === "object" &&
            body !== null &&
            typeof (body as { error?: unknown }).error === "string"
        ) {
            code = (body as { error: string }).error;
        }
    } catch {
        // A non-JSON body still yields a status-only error.
    }

    return new ShareOjApiError(response.status, code, parseRetryAfterSeconds(response));
}

async function parseAuthResult(
    response: Response,
    refreshToken: string | undefined,
): Promise<ShareOjTokens | ShareOjChallenge> {
    if (!response.ok) {
        throw await parseErrorResponse(response);
    }

    const malformedMessage = "ShareOJ login response was malformed.";
    const body = await readJson(response, malformedMessage);
    if (!isPlainRecord(body)) {
        throw new Error(malformedMessage);
    }
    const challengeName = body.challenge_name;
    const session = body.session;
    if (challengeName !== undefined || session !== undefined) {
        if (
            typeof challengeName !== "string" ||
            challengeName === "" ||
            typeof session !== "string" ||
            session === ""
        ) {
            throw new Error(malformedMessage);
        }
        const rawParameters = body.challenge_parameters;
        if (
            rawParameters !== undefined &&
            rawParameters !== null &&
            (!isPlainRecord(rawParameters) ||
                Object.values(rawParameters).some((value) => typeof value !== "string"))
        ) {
            throw new Error(malformedMessage);
        }
        return {
            name: challengeName,
            session,
            parameters:
                rawParameters === undefined || rawParameters === null
                    ? {}
                    : { ...(rawParameters as Record<string, string>) },
        };
    }

    const accessToken = body.access_token;
    if (typeof accessToken !== "string" || accessToken === "") {
        throw new Error("ShareOJ login did not return an access token.");
    }
    const bodyRefreshToken =
        typeof body.refresh_token === "string" && body.refresh_token !== ""
            ? body.refresh_token
            : undefined;
    let expiresAt: Temporal.Instant | undefined;
    if (body.expires_in !== undefined) {
        if (
            typeof body.expires_in !== "number" ||
            !Number.isSafeInteger(body.expires_in) ||
            body.expires_in <= 0
        ) {
            throw new Error(malformedMessage);
        }
        try {
            expiresAt = Temporal.Now.instant().add({ seconds: body.expires_in });
        } catch (error) {
            throw new Error(malformedMessage, { cause: error });
        }
    }

    return {
        accessToken,
        refreshToken: bodyRefreshToken ?? refreshToken,
        expiresAt,
    };
}

/**
 * Post a JSON body to an authenticated endpoint. Returns the parsed body and
 * throws `ShareOjApiError` on a non-2xx response.
 */
async function requestAuthJson(
    url: URL,
    token: string,
    init: RequestInit & { body: string },
    errorMessage: string,
): Promise<unknown> {
    const response = await request(url, {
        ...init,
        headers: {
            ...init.headers,
            "User-Agent": USER_AGENT,
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
            Accept: "application/json",
        },
        redirect: "manual",
    });
    if (!response.ok) {
        throw await parseErrorResponse(response);
    }

    return readJson(response, errorMessage);
}

/** GET a JSON body from an authenticated endpoint. */
async function requestAuthGetJson(url: URL, token: string, errorMessage: string): Promise<unknown> {
    const response = await request(url, {
        headers: {
            "User-Agent": USER_AGENT,
            Authorization: `Bearer ${token}`,
            Accept: "application/json",
        },
        redirect: "manual",
    });
    if (!response.ok) {
        throw await parseErrorResponse(response);
    }

    return readJson(response, errorMessage);
}

/** The submission page displayed after a successful submission. */
export function buildShareOjSubmissionUrl(submissionUuid: string, contestShortId?: string): string {
    const id = encodeShareOjShortId(submissionUuid);
    return contestShortId === undefined
        ? `${SITE_ORIGIN}/my/submissions/${id}`
        : `${SITE_ORIGIN}/contests/${contestShortId}/my-submissions/${id}`;
}

function parseShareOjInstant(value: unknown): string | undefined {
    if (typeof value !== "string" || value.trim() === "") {
        return undefined;
    }
    try {
        return Temporal.Instant.from(value.trim()).toString();
    } catch {
        return undefined;
    }
}

function parseShareOjNonNegativeNumber(value: unknown): number | undefined {
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function parseShareOjPositiveNumber(value: unknown): number | undefined {
    if (typeof value !== "number" && typeof value !== "string") {
        return undefined;
    }
    if (typeof value === "string" && value.trim() === "") {
        return undefined;
    }
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * Parse one submission object returned by `/my/submissions` or
 * `/my/submissions/{id}` into a normalized submission record.
 */
export function parseShareOjSubmissionInfo(value: unknown): ShareOjSubmissionInfo {
    const malformedMessage = "ShareOJ submission response was malformed.";
    if (!isPlainRecord(value)) {
        throw new Error(malformedMessage);
    }
    const rawId = typeof value.id === "string" ? value.id.trim() : "";
    const problemId = typeof value.problemId === "string" ? value.problemId.trim() : "";
    const status = typeof value.status === "string" ? value.status.trim() : "";
    if (rawId === "" || problemId === "" || status === "") {
        throw new Error(malformedMessage);
    }
    let id: string;
    try {
        id = parseShareOjUuid(rawId);
    } catch {
        throw new Error(malformedMessage);
    }

    const rawContestId =
        typeof value.contestId === "string" && value.contestId.trim() !== ""
            ? value.contestId.trim()
            : undefined;
    let contestId: string | undefined;
    if (rawContestId !== undefined) {
        try {
            contestId = parseShareOjUuid(rawContestId);
        } catch {
            contestId = undefined;
        }
    }

    let problemUrl: string | undefined;
    try {
        const problemUuid = parseShareOjUuid(problemId);
        problemUrl = new URL(`/problems/${encodeShareOjShortId(problemUuid)}`, SITE_ORIGIN).href;
    } catch {
        problemUrl = undefined;
    }

    const contestShortId = contestId === undefined ? undefined : encodeShareOjShortId(contestId);
    const result = isPlainRecord(value.result) ? value.result : undefined;
    const rawVerdict = typeof result?.verdict === "string" ? result.verdict.trim() : "";
    const verdict = rawVerdict === "" ? status : rawVerdict;
    const rawTimeMs = parseShareOjNonNegativeNumber(result?.cpuTimeMs);
    const rawMemoryBytes = parseShareOjNonNegativeNumber(result?.memoryBytes);
    const runtime = typeof value.runtime === "string" ? value.runtime.trim() : "";
    const problemTitle = typeof value.problemTitle === "string" ? value.problemTitle.trim() : "";
    const submittedAt = parseShareOjInstant(value.createdAt);

    return {
        id,
        url: buildShareOjSubmissionUrl(id, contestShortId),
        problemId,
        ...(problemUrl === undefined ? {} : { problemUrl }),
        ...(contestId === undefined ? {} : { contestId }),
        ...(contestId === undefined
            ? {}
            : {
                  contestUrl: new URL(`/contests/${encodeShareOjShortId(contestId)}`, SITE_ORIGIN)
                      .href,
              }),
        ...(problemTitle === "" ? {} : { problemTitle }),
        ...(runtime === "" ? {} : { language: runtime }),
        verdict,
        status,
        ...(submittedAt === undefined ? {} : { submittedAt }),
        ...(rawTimeMs === undefined ? {} : { timeMs: Math.round(rawTimeMs) }),
        ...(rawMemoryBytes === undefined ? {} : { memoryKb: Math.round(rawMemoryBytes / 1024) }),
        pending: status.toUpperCase() !== "DONE",
    };
}

interface ResolvedProblem {
    /** The API UUID of the problem itself. */
    problemId: string;
    title: string;
    /**
     * The statement markdown of a contest problem. The public sample endpoint
     * refuses unpublished problems, so its samples are read from the statement
     * while the contest is running.
     */
    markdown?: string;
    timeLimitSeconds?: number;
    memoryLimitMiB?: number;
}

/** ShareOJ API requests: problems, authentication, runtimes, and submissions. */
export class ShareOjClient {
    /** Fetch a contest's problem list through the official API. */
    async getContest(contestShortId: string): Promise<ContestInfo> {
        const contestId = decodeShareOjShortId(contestShortId);
        const contest = await requestJson<ShareOjContestDetail>(
            new URL(`/contests/${contestId}`, API_ORIGIN),
            "ShareOJ contest response was malformed.",
        );
        return parseShareOjContestDetail(contest, contestShortId);
    }

    /**
     * Resolve a direct problem identifier or a contest problem URL into the
     * API UUID and title of the underlying problem.
     */
    private async resolveProblem(url: string): Promise<ResolvedProblem> {
        let contestRoute: ShareOjContestProblemRoute;
        try {
            contestRoute = parseShareOjContestProblemUrl(url);
        } catch {
            // Not a contest problem URL; fall back to a direct problem.
            const uuid = parseShareOjProblemId(url);
            const detail = await this.fetchProblemDetail(`/problems/${uuid}`);
            return {
                problemId: uuid,
                title: detail.title,
                ...(detail.timeLimitSeconds === undefined
                    ? {}
                    : { timeLimitSeconds: detail.timeLimitSeconds }),
                ...(detail.memoryLimitMiB === undefined
                    ? {}
                    : { memoryLimitMiB: detail.memoryLimitMiB }),
            };
        }

        const contestId = decodeShareOjShortId(contestRoute.contestShortId);
        const index = parseShareOjProblemLabel(contestRoute.label);
        const contest = await requestJson<{ problems?: unknown }>(
            new URL(`/contests/${contestId}`, API_ORIGIN),
            "ShareOJ contest response was malformed.",
        );
        const rawProblems = contest.problems;
        if (rawProblems !== undefined && rawProblems !== null && !Array.isArray(rawProblems)) {
            throw new Error("ShareOJ contest response was malformed.");
        }
        const contestProblems = Array.isArray(rawProblems) ? rawProblems : [];
        const contestProblem = contestProblems[index];
        const rawProblemId =
            isPlainRecord(contestProblem) && typeof contestProblem.id === "string"
                ? contestProblem.id.trim()
                : "";
        if (rawProblemId === "") {
            throw new Error(
                `ShareOJ contest problem "${contestRoute.label}" could not be resolved. The contest may not have started yet, or the problem is not visible without logging in.`,
            );
        }
        let problemId: string;
        try {
            problemId = parseShareOjUuid(rawProblemId);
        } catch {
            throw new Error("ShareOJ contest response was malformed.");
        }

        const detail = await this.fetchProblemDetail(
            `/contests/${contestId}/problems/${problemId}`,
        );
        return {
            problemId,
            title: detail.title,
            markdown: detail.markdown,
            ...(detail.timeLimitSeconds === undefined
                ? {}
                : { timeLimitSeconds: detail.timeLimitSeconds }),
            ...(detail.memoryLimitMiB === undefined
                ? {}
                : { memoryLimitMiB: detail.memoryLimitMiB }),
        };
    }

    private async fetchProblemDetail(apiPath: string): Promise<{
        title: string;
        markdown?: string;
        timeLimitSeconds?: number;
        memoryLimitMiB?: number;
    }> {
        const detail = await requestJson<ShareOjProblemDetail>(
            new URL(apiPath, API_ORIGIN),
            "ShareOJ problem response was malformed.",
        );
        const title = typeof detail.title === "string" ? detail.title : undefined;
        if (!title) {
            throw new Error("ShareOJ problem title was not found in the response.");
        }

        const timeLimitMs = parseShareOjPositiveNumber(detail.timeLimitMs);
        const memoryLimitMiB = parseShareOjPositiveNumber(detail.memoryLimitMb);

        return {
            title,
            markdown: typeof detail.markdown === "string" ? detail.markdown : undefined,
            ...(timeLimitMs === undefined ? {} : { timeLimitSeconds: timeLimitMs / 1000 }),
            ...(memoryLimitMiB === undefined ? {} : { memoryLimitMiB }),
        };
    }

    /**
     * Fetch the problem detail and its public samples from the official API.
     *
     * The input URL is preserved in the result so that `.neoj/problem.json`
     * records the URL the user downloaded. The `key` field carries the stable
     * problem key, because a contest problem URL cannot be mapped to one
     * synchronously.
     */
    async getProblem(url: string): Promise<ShareOjProblem> {
        const { problemId, title, markdown, timeLimitSeconds, memoryLimitMiB } =
            await this.resolveProblem(url);

        let samples: ShareOjResolvedSample[];
        try {
            const samplesResponse = await requestJson<{ items?: unknown }>(
                new URL(`/problems/${problemId}/samples`, API_ORIGIN),
                "ShareOJ samples response was malformed.",
            );
            const rawItems = samplesResponse.items;
            if (rawItems !== undefined && rawItems !== null && !Array.isArray(rawItems)) {
                throw new Error("ShareOJ samples response was malformed.");
            }
            const rawSamples = Array.isArray(rawItems) ? rawItems : [];
            if (rawSamples.length > MAX_SHARE_OJ_SAMPLES) {
                throw new Error(
                    `ShareOJ problem has ${rawSamples.length} samples (limit ${MAX_SHARE_OJ_SAMPLES}).`,
                );
            }

            samples = await mapWithConcurrency(
                rawSamples,
                SAMPLE_DOWNLOAD_CONCURRENCY,
                async (raw, index, signal): Promise<ShareOjResolvedSample> => {
                    if (!isPlainRecord(raw)) {
                        throw new Error("ShareOJ samples response was malformed.");
                    }
                    const sampleName =
                        typeof raw.name === "string" && raw.name !== ""
                            ? raw.name
                            : `#${index + 1}`;
                    return {
                        input: normalizeSampleText(
                            await resolveSampleText(
                                raw.input,
                                raw.inputFile,
                                "input",
                                sampleName,
                                signal,
                            ),
                        ),
                        output: normalizeSampleText(
                            await resolveSampleText(
                                raw.output,
                                raw.outputFile,
                                "output",
                                sampleName,
                                signal,
                            ),
                        ),
                    };
                },
            );
        } catch (error) {
            // The public sample endpoint serves only published problems. While a
            // contest is running, the statement is the only public sample source.
            if (
                markdown === undefined ||
                !(error instanceof ShareOjApiError) ||
                error.status !== 404
            ) {
                throw error;
            }
            samples = parseShareOjMarkdownSamples(markdown);
        }

        return {
            url,
            title,
            samples,
            ...(timeLimitSeconds === undefined ? {} : { timeLimitSeconds }),
            ...(memoryLimitMiB === undefined ? {} : { memoryLimitMiB }),
            key: { platform: "shareoj", slug: encodeShareOjShortId(problemId) },
        };
    }

    /**
     * Start an email + password login. Returns tokens, or a challenge that
     * must be continued with `continueChallenge` (MFA, new password, ...).
     */
    async login(username: string, password: string): Promise<ShareOjTokens | ShareOjChallenge> {
        const response = await request(new URL("/auth/login", API_ORIGIN), {
            method: "POST",
            headers: {
                "User-Agent": USER_AGENT,
                "Content-Type": "application/json",
                Accept: "application/json",
            },
            body: JSON.stringify({ username, password }),
            redirect: "manual",
        });

        return await parseAuthResult(response, undefined);
    }

    /** Continue a login challenge with the user's responses. */
    async continueChallenge(
        username: string,
        challenge: ShareOjChallenge,
        responses: Record<string, string>,
    ): Promise<ShareOjTokens | ShareOjChallenge> {
        const response = await request(new URL("/auth/challenge", API_ORIGIN), {
            method: "POST",
            headers: {
                "User-Agent": USER_AGENT,
                "Content-Type": "application/json",
                Accept: "application/json",
            },
            body: JSON.stringify({
                username,
                challenge_name: challenge.name,
                session: challenge.session,
                responses,
            }),
            redirect: "manual",
        });

        return await parseAuthResult(response, undefined);
    }

    /** Exchange a refresh token for new tokens. */
    async refresh(refreshToken: string): Promise<ShareOjTokens> {
        const response = await request(new URL("/auth/refresh", API_ORIGIN), {
            method: "POST",
            headers: {
                "User-Agent": USER_AGENT,
                "Content-Type": "application/json",
                Accept: "application/json",
            },
            body: JSON.stringify({ refresh_token: refreshToken }),
            redirect: "manual",
        });

        const result = await parseAuthResult(response, refreshToken);
        if ("name" in result) {
            throw new Error("ShareOJ token refresh returned an unexpected challenge.");
        }

        return result;
    }

    /** Check an access token against `/auth/me` and return the user ID. */
    async getMe(token: string): Promise<string | undefined> {
        const response = await request(new URL("/auth/me", API_ORIGIN), {
            headers: {
                "User-Agent": USER_AGENT,
                Accept: "application/json",
                Authorization: `Bearer ${token}`,
            },
        });
        if (!response.ok) {
            throw await parseErrorResponse(response);
        }

        // `/auth/me` returns `{"id": "<user id>"}` at the top level.
        const body = await readJson(response, "ShareOJ account response was malformed.");
        if (!isPlainRecord(body)) {
            return undefined;
        }

        return typeof body.id === "string" && body.id !== "" ? body.id : undefined;
    }

    /**
     * Read the signed-in user's public profile.
     *
     * Returns `null` when the account has not registered a profile yet
     * (`{"profile": null}`), which is not a login failure and blocks
     * submissions until a profile exists. Returns `undefined` when the
     * response could not be read. Throws `ShareOjApiError` for rejected
     * tokens and other request failures.
     */
    async getMyProfile(token: string): Promise<ShareOjProfile | null | undefined> {
        const response = await request(new URL("/my/profile", API_ORIGIN), {
            headers: {
                "User-Agent": USER_AGENT,
                Accept: "application/json",
                Authorization: `Bearer ${token}`,
            },
        });
        if (!response.ok) {
            throw await parseErrorResponse(response);
        }

        let body: unknown;
        try {
            body = await response.json();
        } catch {
            return undefined;
        }
        if (typeof body !== "object" || body === null) {
            return undefined;
        }
        const profile = (body as { profile?: unknown }).profile;
        if (profile === null) {
            return null;
        }
        if (typeof profile !== "object") {
            return undefined;
        }
        const handle = (profile as { handle?: unknown }).handle;

        return typeof handle === "string" && handle !== "" ? { handle } : undefined;
    }

    /** The language runtimes available for submissions, with the maintenance flag. */
    async getRuntimeStatus(): Promise<ShareOjRuntimeStatus> {
        const malformedMessage = "ShareOJ runtimes response was malformed.";
        const response = await requestJson<{
            items?: unknown;
            replacements?: unknown;
            compatibility?: unknown;
            maintenance?: unknown;
        }>(new URL("/runtimes", API_ORIGIN), malformedMessage);
        if (response.maintenance !== undefined && typeof response.maintenance !== "boolean") {
            throw new Error(malformedMessage);
        }
        if (
            response.items !== undefined &&
            response.items !== null &&
            !Array.isArray(response.items)
        ) {
            throw new Error(malformedMessage);
        }
        if (
            response.replacements !== undefined &&
            response.replacements !== null &&
            !isPlainRecord(response.replacements)
        ) {
            throw new Error(malformedMessage);
        }
        if (
            response.compatibility !== undefined &&
            response.compatibility !== null &&
            !Array.isArray(response.compatibility)
        ) {
            throw new Error(malformedMessage);
        }

        const parseRuntimes = (items: readonly unknown[]): ShareOjRuntime[] => {
            const runtimes: ShareOjRuntime[] = [];
            for (const item of items) {
                if (
                    !isPlainRecord(item) ||
                    typeof item.id !== "string" ||
                    item.id === "" ||
                    typeof item.label !== "string" ||
                    item.label === ""
                ) {
                    throw new Error(malformedMessage);
                }
                runtimes.push({ id: item.id, label: item.label });
            }
            return runtimes;
        };
        const runtimes = parseRuntimes(Array.isArray(response.items) ? response.items : []);
        const compatibility = parseRuntimes(
            Array.isArray(response.compatibility) ? response.compatibility : [],
        );

        const replacements: Record<string, string> = {};
        for (const [oldId, newId] of Object.entries(
            isPlainRecord(response.replacements) ? response.replacements : {},
        )) {
            if (oldId === "" || typeof newId !== "string" || newId === "") {
                throw new Error(malformedMessage);
            }
            replacements[oldId] = newId;
        }

        return {
            runtimes,
            replacements,
            compatibility,
            maintenance: response.maintenance === true,
        };
    }

    /** The language runtimes available for submissions. */
    async getRuntimes(): Promise<ShareOjRuntime[]> {
        return (await this.getRuntimeStatus()).runtimes;
    }

    /**
     * List the signed-in user's submissions, newest first.
     *
     * The list endpoint returns at most the newest 50 submissions and omits
     * source code; use `getSubmission` for the full record.
     */
    async getMySubmissions(
        token: string,
        options: { limit?: number } = {},
    ): Promise<ShareOjSubmissionInfo[]> {
        const malformedMessage = "ShareOJ submissions response was malformed.";
        const body = await requestAuthGetJson(
            new URL("/my/submissions", API_ORIGIN),
            token,
            malformedMessage,
        );
        if (!isPlainRecord(body) || !Array.isArray(body.items)) {
            throw new Error(malformedMessage);
        }
        const submissions = body.items.map((item) => parseShareOjSubmissionInfo(item));
        return options.limit === undefined ? submissions : submissions.slice(0, options.limit);
    }

    /** Fetch one of the signed-in user's submissions and its judge status. */
    async getSubmission(token: string, submissionId: string): Promise<ShareOjSubmissionInfo> {
        const id = parseShareOjSubmissionId(submissionId);
        const malformedMessage = "ShareOJ submission response was malformed.";
        const body = await requestAuthGetJson(
            new URL(`/my/submissions/${id}`, API_ORIGIN),
            token,
            malformedMessage,
        );

        return parseShareOjSubmissionInfo(body);
    }

    /**
     * Submit a source file. The server accepts the submission immediately
     * (HTTP 202) and returns it with an ID for later status checks.
     */
    async submit(token: string, request: ShareOjSubmissionRequest): Promise<ShareOjSubmission> {
        const malformedMessage = "ShareOJ submission response was malformed.";
        const body = await requestAuthJson(
            new URL("/my/submissions", API_ORIGIN),
            token,
            {
                method: "POST",
                body: JSON.stringify({
                    contestId: request.contestId,
                    problemId: request.problemId,
                    runtime: request.runtime,
                    source: request.source,
                }),
            },
            malformedMessage,
        );
        if (!isPlainRecord(body)) {
            throw new Error(malformedMessage);
        }
        const id = body.id;
        if (typeof id !== "string" || !UUID_PATTERN.test(id)) {
            throw new Error("ShareOJ submission response has no submission ID.");
        }

        return { id };
    }
}
