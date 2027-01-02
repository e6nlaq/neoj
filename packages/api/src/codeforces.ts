import { parse, type HTMLElement } from "node-html-parser";

import type { ContestInfo, ContestProblem } from "./contest.js";
import { isTimeoutError } from "./errors.js";
import type { Problem, ProblemSample } from "./problem.js";
import { USER_AGENT } from "./user-agent.js";

const CODEFORCES_ORIGIN = "https://codeforces.com";
// /settings/general redirects to /enter while unauthenticated, so it is a
// stable login check.
const LOGIN_CHECK_URL = `${CODEFORCES_ORIGIN}/settings/general`;
const REQUEST_TIMEOUT_MS = 15_000;
// Codeforces stores its anti-bot token in this evercookie and expects the
// value back as the `ftaa` form field.
const FTAA_COOKIE = "70a7c28f3de";
// Cookie-header-safe value: printable text without separators that would split
// the header or inject another cookie.
const COOKIE_VALUE_PATTERN = /^[^\s;,"\\]+$/u;
const CONTROL_CHARACTER_PATTERN = /\p{Cc}/u;
// Codeforces answers automated clients with Cloudflare or its own RCPC/pow
// challenge instead of the requested page.
const BLOCKED_PAGE_PATTERNS: readonly RegExp[] = [
    /<title>\s*Just a moment\.\.\.\s*<\/title>/iu,
    /window\._cf_chl_opt/iu,
    /cf-chl-(?:captcha|widget|body)/iu,
    /Please wait\. Your browser is being checked/iu,
    /You are unable to access codeforces\.com/iu,
    /slowAES\.decrypt/iu,
];

// Contest IDs are numeric. Problem indices are a letter optionally followed by
// a sub-index, such as "A", "F1", or "B2".
const CONTEST_ID_PATTERN = /^\d+$/u;
const PROBLEM_INDEX_PATTERN = /^[A-Za-z][A-Za-z0-9]*$/u;

/** One input/output pair from a Codeforces statement. */
export type CodeforcesSample = ProblemSample;

/** A Codeforces problem, with the URL that was passed to the client. */
export type CodeforcesProblem = Problem;

/** A non-2xx response from a Codeforces problem page. */
export class CodeforcesProblemRequestError extends Error {
    constructor(readonly status: number) {
        super(`Codeforces problem request failed (${status}).`);
        this.name = "CodeforcesProblemRequestError";
    }
}

/** Contest ID and uppercase problem index of a Codeforces problem URL. */
export interface CodeforcesProblemRoute {
    contestId: string;
    index: string;
}

function parseProblemRoute(segments: readonly string[]): CodeforcesProblemRoute {
    const [kind, second, third, fourth] = segments;
    const isContestPath = kind === "contest" && third === "problem" && segments.length === 4;
    const isProblemsetPath = kind === "problemset" && second === "problem" && segments.length === 4;

    const contestId = isContestPath ? second : isProblemsetPath ? third : undefined;
    const index = isContestPath || isProblemsetPath ? fourth : undefined;
    if (
        contestId === undefined ||
        index === undefined ||
        !CONTEST_ID_PATTERN.test(contestId) ||
        !PROBLEM_INDEX_PATTERN.test(index)
    ) {
        throw new TypeError("Expected a Codeforces problem URL.");
    }

    return { contestId, index: index.toUpperCase() };
}

/**
 * Parse one of the Codeforces problem URL forms:
 *
 * - `https://codeforces.com/contest/<contestId>/problem/<index>`
 * - `https://codeforces.com/problemset/problem/<contestId>/<index>`
 *
 * Gym, group, and mirror URLs require a login or a different origin, so they
 * are rejected instead of being fetched.
 */
export function parseCodeforcesProblemUrl(value: string): URL {
    const problemUrl = new URL(value);
    if (problemUrl.origin !== CODEFORCES_ORIGIN || problemUrl.username || problemUrl.password) {
        throw new TypeError("Expected a Codeforces problem URL.");
    }

    parseProblemRoute(problemUrl.pathname.split("/").filter((segment) => segment.length > 0));

    return problemUrl;
}

/** The contest ID and problem index of a validated Codeforces problem URL. */
export function extractCodeforcesProblemRoute(value: string | URL): CodeforcesProblemRoute {
    const problemUrl = parseCodeforcesProblemUrl(value.toString());
    return parseProblemRoute(
        problemUrl.pathname.split("/").filter((segment) => segment.length > 0),
    );
}

/** The contest page that published the problem. */
export function buildCodeforcesContestUrl(route: CodeforcesProblemRoute): URL {
    return new URL(`/contest/${route.contestId}`, CODEFORCES_ORIGIN);
}

const CODEFORCES_CONTEST_PATH_PATTERN = /^\/contest\/\d+\/problem\/[A-Za-z][A-Za-z0-9]*\/?$/u;

/**
 * Parse a regular Codeforces contest URL.
 *
 * Both the contest page and the two problem URL forms resolve to the same
 * contest. Gym and group URLs are rejected.
 */
export function parseCodeforcesContestUrl(value: string): { id: string; url: string } {
    const contestUrl = new URL(value);
    if (contestUrl.origin !== CODEFORCES_ORIGIN || contestUrl.username || contestUrl.password) {
        throw new TypeError(`Expected a Codeforces contest URL: "${value}".`);
    }

    const segments = contestUrl.pathname.split("/").filter((segment) => segment.length > 0);
    let contestId: string | undefined;
    if (segments.length === 2 && segments[0] === "contest") {
        contestId = segments[1];
    } else {
        try {
            contestId = parseProblemRoute(segments).contestId;
        } catch {
            throw new TypeError(`Expected a Codeforces contest URL: "${value}".`);
        }
    }

    if (contestId === undefined || !CONTEST_ID_PATTERN.test(contestId)) {
        throw new TypeError(`Expected a Codeforces contest URL: "${value}".`);
    }

    return {
        id: contestId,
        url: new URL(`/contest/${contestId}`, CODEFORCES_ORIGIN).href,
    };
}

function parseCodeforcesContestName(document: ReturnType<typeof parse>): string | undefined {
    const title = document.querySelector("title")?.textContent.trim();
    if (title === undefined || title === "") {
        return undefined;
    }

    const name = title
        .replace(/^Dashboard\s*-\s*/u, "")
        .replace(/\s*-\s*Codeforces$/u, "")
        .trim();
    return name === "" || name === "Dashboard" ? undefined : name;
}

/** Parse the problem table from a Codeforces contest page. */
export function parseCodeforcesContestPage(html: string, contestId: string): ContestInfo {
    const document = parse(html);
    const table = document.querySelector("table.problems");
    if (table === null) {
        throw new Error(
            "Codeforces contest problem table was not found. The contest may not have started yet, or it may be a gym or group contest, which neoj contest does not support.",
        );
    }

    const problems: ContestProblem[] = [];
    const seen = new Set<string>();
    for (const row of table.querySelectorAll("tr")) {
        const cells = row.querySelectorAll("td");
        const labelLink = cells[0]?.querySelector("a[href]");
        const titleLink = cells[1]?.querySelector("a[href]");
        if (labelLink === null || labelLink === undefined) {
            continue;
        }

        let url: URL;
        try {
            url = new URL(labelLink.getAttribute("href") ?? "", CODEFORCES_ORIGIN);
        } catch {
            continue;
        }
        if (
            url.origin !== CODEFORCES_ORIGIN ||
            url.username ||
            url.password ||
            !CODEFORCES_CONTEST_PATH_PATTERN.test(url.pathname)
        ) {
            continue;
        }
        url.search = "";
        url.hash = "";

        const label = labelLink.textContent.trim();
        const title = titleLink?.textContent.trim() ?? "";
        if (label === "") {
            continue;
        }

        if (seen.has(url.href)) {
            continue;
        }
        seen.add(url.href);

        problems.push({ label, title: title === "" ? label : title, url: url.href });
    }

    if (problems.length === 0) {
        throw new Error(
            `The Codeforces contest "${contestId}" has no problems in its problem table. The contest may not have started yet.`,
        );
    }

    return {
        url: new URL(`/contest/${contestId}`, CODEFORCES_ORIGIN).href,
        name: parseCodeforcesContestName(document),
        problems,
    };
}

/** The problem statement of the v1-style contest path, which serves the HTML. */
export function buildCodeforcesProblemUrl(route: CodeforcesProblemRoute): URL {
    return new URL(`/contest/${route.contestId}/problem/${route.index}`, CODEFORCES_ORIGIN);
}

/**
 * Read a sample `<pre>` as plain text.
 *
 * Codeforces sometimes wraps every input line in a
 * `<div class="test-example-line">` element without separators, in which case
 * each div is one line. Otherwise the `<pre>` is plain text.
 */
function readSamplePre(pre: HTMLElement): string {
    const wrappedLines = pre.querySelectorAll("div.test-example-line");
    if (wrappedLines.length > 0) {
        return wrappedLines.map((line) => line.textContent.replaceAll("\r\n", "\n")).join("\n");
    }

    return pre.textContent;
}

function parseSampleValue(
    container: HTMLElement,
    kind: "input" | "output",
    position: number,
): string {
    const pre = container.querySelector("pre");
    if (!pre) {
        throw new Error(`Codeforces sample ${position} ${kind} content was not found.`);
    }

    return readSamplePre(pre).trim().replaceAll("\r\n", "\n");
}

/** Strip the leading problem index from a title such as "B. Laura and Operations". */
export function stripCodeforcesTitleIndex(title: string): string {
    const match = title.trim().match(/^[A-Za-z][A-Za-z0-9]*\.\s*(.+)$/s);
    return match === null ? title.trim() : (match[1] ?? "").trim();
}

function parseCodeforcesProblemLimits(
    statement: HTMLElement,
): Pick<Problem, "timeLimitSeconds" | "memoryLimitMiB"> {
    const timeText = statement.querySelector(".time-limit")?.textContent ?? "";
    const timeMatch = /([\d.]+)\s*(milliseconds?|seconds?)/iu.exec(timeText);
    const timeValue = timeMatch === null ? undefined : Number(timeMatch[1]);
    const timeLimitSeconds =
        timeValue === undefined || !Number.isFinite(timeValue) || timeValue <= 0
            ? undefined
            : /^milli/iu.test(timeMatch?.[2] ?? "")
              ? timeValue / 1000
              : timeValue;

    const memoryText = statement.querySelector(".memory-limit")?.textContent ?? "";
    const memoryMatch = /([\d.]+)\s*(?:megabytes?|MB|MiB)/iu.exec(memoryText);
    const memoryValue = memoryMatch === null ? undefined : Number(memoryMatch[1]);
    const memoryLimitMiB =
        memoryValue === undefined || !Number.isFinite(memoryValue) || memoryValue <= 0
            ? undefined
            : memoryValue;

    return {
        ...(timeLimitSeconds === undefined ? {} : { timeLimitSeconds }),
        ...(memoryLimitMiB === undefined ? {} : { memoryLimitMiB }),
    };
}

/** Parse a problem page into a title and its samples. */
export function parseCodeforcesProblem(html: string, url: string): CodeforcesProblem {
    // Codeforces wraps sample input lines in `div.test-example-line` elements
    // inside the `<pre>`, but node-html-parser keeps `<pre>` content as raw
    // text by default. Empty block elements make the parser expose those divs
    // while entity decoding still applies.
    const document = parse(html, { blockTextElements: {} });
    const statement = document.querySelector(".problem-statement");
    if (!statement) {
        throw new Error(
            "Codeforces problem statement was not found in the response. The problem may require a login; neoj downloads Codeforces problems without a session.",
        );
    }

    const titleElement = statement.querySelector(".header .title");
    const title =
        titleElement === undefined || titleElement === null
            ? undefined
            : stripCodeforcesTitleIndex(titleElement.textContent);
    if (!title) {
        throw new Error("Codeforces problem title was not found in the response.");
    }

    const inputs = [...document.querySelectorAll(".sample-test .input")];
    const outputs = [...document.querySelectorAll(".sample-test .output")];
    if (inputs.length !== outputs.length) {
        throw new Error(
            `Codeforces samples are malformed: ${inputs.length} input block(s) and ${outputs.length} output block(s).`,
        );
    }

    const samples = inputs.map((input, position) => {
        const output = outputs[position];
        if (output === undefined) {
            throw new Error(
                `Codeforces samples are malformed: sample ${position + 1} has no output block.`,
            );
        }
        return {
            input: parseSampleValue(input, "input", position + 1),
            output: parseSampleValue(output, "output", position + 1),
        };
    });

    return {
        url,
        title,
        samples,
        ...parseCodeforcesProblemLimits(statement),
    };
}

async function request(url: URL, init: RequestInit): Promise<Response> {
    try {
        return await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch (error) {
        if (isTimeoutError(error)) {
            throw new Error(
                `Codeforces request timed out after ${REQUEST_TIMEOUT_MS / 1000} seconds. Check your connection and try again.`,
                { cause: error },
            );
        }
        throw new Error("Failed to connect to Codeforces.", { cause: error });
    }
}

/** Cookies that prove a Codeforces session. */
export interface CodeforcesSession {
    /** The `JSESSIONID` cookie value. */
    jsessionId: string;
    /** The `70a7c28f3de` cookie value, sent back as `ftaa`. */
    ftaa: string;
}

/** One selectable language on the Codeforces submit page. */
export interface CodeforcesLanguage {
    /** The value submitted as `programTypeId`. */
    id: string;
    /** The display name, with whitespace collapsed. */
    name: string;
}

/** Codeforces answered with a browser check instead of the requested page. */
export class CodeforcesBlockedError extends Error {
    constructor(readonly url: string) {
        super(
            `Codeforces returned a browser check instead of the page. Open ${url} in your browser, finish the check, then copy fresh JSESSIONID and ${FTAA_COOKIE} cookies and run "neoj login codeforces" again. If the check keeps appearing, submit from the browser.`,
        );
        this.name = "CodeforcesBlockedError";
    }
}

function normalizeCookieValue(name: string, value: string): string {
    const cookieValue = value.trim().replace(new RegExp(`^${name}=`, "iu"), "");
    if (cookieValue.length === 0) {
        throw new Error(`${name} cannot be empty.`);
    }
    if (!COOKIE_VALUE_PATTERN.test(cookieValue) || CONTROL_CHARACTER_PATTERN.test(cookieValue)) {
        throw new Error(`${name} contains invalid characters.`);
    }

    try {
        decodeURIComponent(cookieValue);
    } catch (error) {
        throw new Error(`${name} is not valid percent-encoding.`, { cause: error });
    }

    return cookieValue;
}

/** Trim and validate the two cookies, accepting a `name=value` pair for each. */
export function normalizeCodeforcesSession(session: CodeforcesSession): CodeforcesSession {
    return {
        jsessionId: normalizeCookieValue("JSESSIONID", session.jsessionId),
        ftaa: normalizeCookieValue(FTAA_COOKIE, session.ftaa),
    };
}

/** The signed-in account a Codeforces page reports. */
export interface CodeforcesAccount {
    /** The handle, when the page exposes it. */
    username: string | undefined;
    /** Whether the page contains the signed-in navigation. */
    signedIn: boolean;
}

/**
 * Read the signed-in handle from a Codeforces page.
 *
 * Signed-out pages link to "Register" and have no logout link. The `handle`
 * variable only appears on signed-in pages, so it is a secondary signal.
 */
export function parseCodeforcesAccount(html: string): CodeforcesAccount {
    const document = parse(html);
    let username: string | undefined;
    let signedIn = false;
    for (const anchor of document.querySelectorAll("a")) {
        const href = anchor.getAttribute("href")?.trim() ?? "";
        if (href.startsWith("/profile/")) {
            const name = anchor.textContent.trim();
            if (name !== "") {
                username ??= name;
            }
        }
        if (/(?:^|\/)logout(?:$|[?#])/u.test(href)) {
            signedIn = true;
        }
    }

    if (!signedIn) {
        const handle = /\bhandle\s*=\s*"([^"]*)"/u.exec(html)?.[1]?.trim();
        if (handle !== undefined && handle !== "") {
            username ??= handle;
            signedIn = true;
        }
    }

    return { username: signedIn ? username : undefined, signedIn };
}

/** Whether the response is a Cloudflare or RCPC browser check. */
export function isCodeforcesBlockedPage(html: string): boolean {
    return BLOCKED_PAGE_PATTERNS.some((pattern) => pattern.test(html));
}

/**
 * The submission form URL for a problem.
 *
 * `neoj` only reads the language list from this page: Codeforces rejects
 * automated POSTs (Cloudflare answers every POST with a redirect to `/`), so
 * submissions are made in the browser.
 */
export function buildCodeforcesSubmitUrl(route: Pick<CodeforcesProblemRoute, "contestId">): URL {
    return new URL(`/contest/${route.contestId}/submit`, CODEFORCES_ORIGIN);
}

/** Parse the language select of a Codeforces submission form. */
export function parseCodeforcesLanguages(html: string): CodeforcesLanguage[] {
    const document = parse(html);
    const languageSelect = document.querySelector('select[name="programTypeId"]');
    if (languageSelect === null) {
        throw new Error("Codeforces language list was not found in the submit page response.");
    }

    const languages: CodeforcesLanguage[] = [];
    for (const option of languageSelect.querySelectorAll("option")) {
        const id = option.getAttribute("value")?.trim();
        if (id === undefined || id === "") {
            continue;
        }
        languages.push({ id, name: option.textContent.trim().replace(/\s+/gu, " ") });
    }
    if (languages.length === 0) {
        throw new Error("Codeforces language list was empty in the submit page response.");
    }

    return languages;
}

/**
 * Codeforces pages are served to signed-in clients only. `login()` keeps the
 * cookies for later calls; the problem fetch also works without them.
 */
export class CodeforcesClient {
    private currentSession: CodeforcesSession | undefined;
    private usernameValue: string | undefined;

    /** The account name reported by the last successful `login()`, when readable. */
    get username(): string | undefined {
        return this.usernameValue;
    }

    /** The cookies after the latest response, including any rotation. */
    get session(): CodeforcesSession | undefined {
        return this.currentSession === undefined ? undefined : { ...this.currentSession };
    }

    private createHeaders(extra?: Record<string, string>): Headers {
        const headers = new Headers(extra);
        headers.set("User-Agent", USER_AGENT);
        if (this.currentSession !== undefined) {
            headers.set(
                "Cookie",
                `JSESSIONID=${this.currentSession.jsessionId}; ${FTAA_COOKIE}=${this.currentSession.ftaa}`,
            );
        }

        return headers;
    }

    private async send(url: URL | string, init: RequestInit): Promise<Response> {
        const response = await request(new URL(url), init);
        this.updateCookies(response);
        return response;
    }

    private updateCookies(response: Response): void {
        if (this.currentSession === undefined) {
            return;
        }

        for (const header of getSetCookieValues(response.headers)) {
            const parts = header.split(";");
            const pair = parts[0]?.trim() ?? "";
            const separator = pair.indexOf("=");
            if (separator <= 0) {
                continue;
            }

            const name = pair.slice(0, separator).trim();
            if (name !== "JSESSIONID" && name !== FTAA_COOKIE) {
                continue;
            }

            const rawValue = pair.slice(separator + 1).trim();
            const value =
                rawValue.startsWith('"') && rawValue.endsWith('"')
                    ? rawValue.slice(1, -1)
                    : rawValue;
            if (value.length === 0 || isDeletedCookie(parts.slice(1))) {
                this.clearSession();
                return;
            }
            if (!COOKIE_VALUE_PATTERN.test(value) || CONTROL_CHARACTER_PATTERN.test(value)) {
                continue;
            }

            if (name === "JSESSIONID") {
                this.currentSession.jsessionId = value;
            } else {
                this.currentSession.ftaa = value;
            }
        }
    }

    private clearSession(): void {
        this.currentSession = undefined;
        this.usernameValue = undefined;
    }

    /**
     * Validate a saved session against `/settings/general` and keep it for
     * later requests. Returns `false` when Codeforces reports signed out; a
     * browser check throws {@link CodeforcesBlockedError} instead, because the
     * cookies may still be valid.
     */
    async login(session: CodeforcesSession): Promise<boolean> {
        this.currentSession = normalizeCodeforcesSession(session);
        this.usernameValue = undefined;

        try {
            const response = await this.send(LOGIN_CHECK_URL, {
                headers: this.createHeaders(),
                redirect: "manual",
            });
            if (isRedirect(response)) {
                this.clearSession();
                return false;
            }

            const html = await response.text();
            if (isCodeforcesBlockedPage(html)) {
                this.clearSession();
                throw new CodeforcesBlockedError(LOGIN_CHECK_URL);
            }
            if (!response.ok) {
                this.clearSession();
                return false;
            }

            const account = parseCodeforcesAccount(html);
            if (!account.signedIn) {
                this.clearSession();
                return false;
            }

            this.usernameValue = account.username;
            return true;
        } catch (error) {
            this.clearSession();
            throw error;
        }
    }

    /** Fetch a regular contest's problem table. */
    async getContest(contestId: string): Promise<ContestInfo> {
        if (!CONTEST_ID_PATTERN.test(contestId)) {
            throw new TypeError(`Invalid Codeforces contest ID: "${contestId}".`);
        }

        const contestUrl = new URL(`/contest/${contestId}`, CODEFORCES_ORIGIN);
        const response = await this.send(contestUrl, {
            headers: this.createHeaders(),
            redirect: "manual",
        });
        if (isRedirect(response)) {
            throw new Error(
                `Codeforces redirected the contest page (${response.status}). Gym and group contests are not supported by "neoj contest", and a private contest may require a login.`,
            );
        }

        const html = await response.text();
        if (isCodeforcesBlockedPage(html)) {
            throw new CodeforcesBlockedError(contestUrl.href);
        }
        if (!response.ok) {
            throw new Error(`Codeforces contest request failed (${response.status}).`);
        }

        return parseCodeforcesContestPage(html, contestId);
    }

    /**
     * Fetch the problem page and parse the samples.
     *
     * Both URL forms are served from the same HTML, so the input URL is used
     * directly and preserved in the result so that `.neoj/problem.json` records
     * the URL the user downloaded.
     */
    async getProblem(url: string): Promise<CodeforcesProblem> {
        const problemUrl = parseCodeforcesProblemUrl(url);

        const response = await this.send(problemUrl, {
            headers: this.createHeaders(),
            redirect: "manual",
        });
        if (response.status >= 300 && response.status < 400) {
            throw new Error(`Codeforces redirected the problem request (${response.status}).`);
        }

        const html = await response.text();
        if (isCodeforcesBlockedPage(html)) {
            throw new CodeforcesBlockedError(problemUrl.href);
        }
        if (!response.ok) {
            throw new CodeforcesProblemRequestError(response.status);
        }

        return parseCodeforcesProblem(html, problemUrl.href);
    }

    /**
     * List the languages of a contest's submission form.
     *
     * Every contest renders the same language select, so a fallback contest ID
     * is enough when no Codeforces problem is recorded. Only the language list
     * is read: Codeforces answers automated submissions with a redirect to `/`.
     */
    async getLanguagesForContest(contestId: string): Promise<CodeforcesLanguage[]> {
        if (!CONTEST_ID_PATTERN.test(contestId)) {
            throw new TypeError(`Invalid Codeforces contest ID: "${contestId}".`);
        }

        const submitUrl = buildCodeforcesSubmitUrl({ contestId });
        const response = await this.send(submitUrl, {
            headers: this.createHeaders(),
            redirect: "manual",
        });
        if (isRedirect(response)) {
            throw new Error(
                `Codeforces redirected the submit page (${response.status}). Log in again with "neoj login codeforces".`,
            );
        }

        const html = await response.text();
        if (isCodeforcesBlockedPage(html)) {
            throw new CodeforcesBlockedError(submitUrl.href);
        }
        if (!response.ok) {
            throw new Error(`Codeforces submit page request failed (${response.status}).`);
        }
        if (!parseCodeforcesAccount(html).signedIn) {
            throw new Error(
                'Codeforces rejected the request because the session is not logged in. Run "neoj login codeforces" and try again.',
            );
        }

        return parseCodeforcesLanguages(html);
    }
}

function isRedirect(response: Response): boolean {
    return response.status >= 300 && response.status < 400;
}

function isDeletedCookie(attributes: readonly string[]): boolean {
    for (const rawAttribute of attributes) {
        const attribute = rawAttribute.trim();
        const separator = attribute.indexOf("=");
        if (separator <= 0) {
            continue;
        }
        const name = attribute.slice(0, separator).trim().toLowerCase();
        const value = attribute.slice(separator + 1).trim();
        if (name === "max-age") {
            const seconds = Number(value);
            if (Number.isFinite(seconds) && seconds <= 0) {
                return true;
            }
        } else if (name === "expires") {
            const timestamp = Date.parse(value);
            if (Number.isFinite(timestamp) && timestamp <= Date.now()) {
                return true;
            }
        }
    }

    return false;
}

function getSetCookieValues(headers: Headers): string[] {
    const getSetCookie = (headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
    if (typeof getSetCookie === "function") {
        return getSetCookie.call(headers);
    }

    const combined = headers.get("set-cookie");
    return combined === null ? [] : combined.split(/,(?=\s*[^;,=\s]+=)/u);
}
