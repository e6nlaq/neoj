import { parse, type HTMLElement } from "node-html-parser";

import type { ContestInfo, ContestProblem } from "./contest.js";
import { isTimeoutError } from "./errors.js";
import type { Problem, ProblemSample } from "./problem.js";
import { USER_AGENT } from "./user-agent.js";

const ATCODER_ORIGIN = "https://atcoder.jp";
// /settings redirects to /login while unauthenticated, so it is a stable login check.
const LOGIN_CHECK_URL = `${ATCODER_ORIGIN}/settings`;
const REQUEST_TIMEOUT_MS = 15_000;
// Cookie-header-safe value: printable text without separators that would split
// the header or inject another cookie. Control characters are checked separately
// so the pattern stays free of literal control escapes.
const REVEL_SESSION_PATTERN = /^[^\s;,"\\]+$/;
const CONTROL_CHARACTER_PATTERN = /\p{Cc}/u;
// Every page renders the signed-in account as `var userScreenName = "<name>"`.
// Signed-out pages leave it empty, so the value alone cannot prove a session.
const USER_SCREEN_NAME_PATTERN = /var userScreenName = "([^"]*)"/u;

/** One input/output pair from an AtCoder task page. */
export type AtCoderSample = ProblemSample;

/** An AtCoder task, including the contest window recorded on its page. */
export interface AtCoderProblem extends Problem {
    /** The samples in statement order. */
    samples: AtCoderSample[];
    /** The start of the contest that published the task. */
    startTime: Temporal.Instant;
    /** The end of the contest that published the task. */
    endTime: Temporal.Instant;
}

/** One selectable language on the AtCoder submission form. */
export interface AtCoderLanguage {
    /** The value submitted as `data.LanguageId`. */
    id: string;
    /** The display name, with whitespace collapsed. */
    name: string;
    /** The `optgroup` label, when the option belongs to a group. */
    group: string | undefined;
}

/** The submission form, parsed once and reused for the POST. */
export interface AtCoderSubmitPage {
    /** The contest that owns the task. */
    contestId: string;
    /** The task as it appears in the URL. */
    taskId: string;
    /** The form URL, including the preselected `taskScreenName`. */
    submitUrl: string;
    /** The hidden `csrf_token` value. */
    csrfToken: string;
    /** The value submitted as `data.TaskScreenName`. */
    taskScreenName: string;
    /** The selectable languages. */
    languages: AtCoderLanguage[];
    /** Whether the form contains a Turnstile widget, which blocks automated posts. */
    hasTurnstile: boolean;
}

/** The submission created by {@link AtCoderClient.submit}. */
export interface AtCoderSubmissionResult {
    /** Missing when the submission succeeded but its ID could not be read yet. */
    submissionId: string | undefined;
    /** The submission page, or the task's submissions list when no ID was read. */
    submissionUrl: string;
}

/** One submission read from an AtCoder page. */
export interface AtCoderSubmission {
    /** The numeric submission ID as a string. */
    id: string;
    /** The contest that owns the submission. */
    contestId: string;
    /** The canonical submission page URL. */
    url: string;
    /** The problem page linked from the submission, when present. */
    problemUrl?: string;
    /** The verdict label shown by AtCoder, such as `AC` or `WJ`. */
    verdict: string;
    /** The language display name. */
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

/** The contest (and optional task) whose own submissions are listed. */
export interface AtCoderMySubmissionsQuery {
    contestId: string;
    /** Limit the list to one task screen name. */
    taskId?: string;
}

const ATCODER_SUBMISSION_PATH_PATTERN = /^\/contests\/([A-Za-z0-9_-]+)\/submissions\/(\d+)\/?$/u;
const ATCODER_CONTEST_ID_PATTERN_FOR_SUBMISSIONS = /^[A-Za-z0-9_-]+$/u;
const TURNSTILE_PATTERN = /cf-turnstile|turnstile/iu;

/** A non-2xx response from an AtCoder problem page. */
export class AtCoderProblemRequestError extends Error {
    constructor(readonly status: number) {
        super(`AtCoder problem request failed (${status}).`);
        this.name = "AtCoderProblemRequestError";
    }
}

/**
 * AtCoder answered a submission with its Turnstile challenge.
 *
 * The challenge page means no submission was created, so a caller can retry
 * through a browser session instead of reporting a generic failure.
 */
export class AtCoderTurnstileError extends Error {
    constructor(readonly submitUrl: string) {
        super(
            `AtCoder rejected the submission because of Turnstile. Open ${submitUrl} in your browser and submit from there.`,
        );
        this.name = "AtCoderTurnstileError";
    }
}

function parseContestTime(value: string): Temporal.Instant {
    const isoValue = value.replace(" ", "T").replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
    try {
        return Temporal.Instant.from(isoValue);
    } catch (error) {
        throw new Error("AtCoder contest start or end time is invalid.", { cause: error });
    }
}

/**
 * Read the exact contest window from the page's inline script.
 *
 * AtCoder's browser script rewrites the visible `<time>` labels into the
 * visitor's local timezone without an offset, so the original ISO values in
 * `startTime` and `endTime` are the only reliable source once the page has
 * rendered.
 */
function parseAtCoderScriptContestTime(
    html: string,
    variable: string,
): Temporal.Instant | undefined {
    const pattern = new RegExp(
        `\\b(?:var|let|const)\\s+${variable}\\s*=\\s*moment\\(\\s*["']([^"']+)["']\\s*\\)`,
        "u",
    );
    const value = pattern.exec(html)?.[1]?.trim();
    if (value === undefined || value === "") {
        return undefined;
    }
    try {
        return parseContestTime(value);
    } catch {
        return undefined;
    }
}

/**
 * Read the account name from an AtCoder page.
 *
 * Signed-out pages (and a page rendered before the session is applied) leave
 * `userScreenName` empty, so `undefined` means "not readable" rather than
 * "logged out".
 */
export function parseAtCoderUsername(html: string): string | undefined {
    const name = USER_SCREEN_NAME_PATTERN.exec(html)?.[1]?.trim();
    return name === undefined || name === "" ? undefined : name;
}

/**
 * Strip the optional `REVEL_SESSION=` name and reject values that cannot be
 * sent as a cookie header.
 */
export function normalizeRevelSession(value: string): string {
    const session = value.trim().replace(/^REVEL_SESSION=/i, "");
    if (session.length === 0) {
        throw new Error("REVEL_SESSION cannot be empty.");
    }
    if (!REVEL_SESSION_PATTERN.test(session) || CONTROL_CHARACTER_PATTERN.test(session)) {
        throw new Error("REVEL_SESSION contains invalid characters.");
    }

    try {
        decodeURIComponent(session);
    } catch (error) {
        throw new Error("REVEL_SESSION is not valid percent-encoding.", { cause: error });
    }

    return session;
}

/** Parse and validate `/contests/<contestId>/tasks/<taskId>` on AtCoder. */
const ATCODER_TASK_PATH_PATTERN = /^\/contests\/([\w-]+)\/tasks\/([\w-]+)\/?$/u;

export function parseAtCoderProblemUrl(value: string): URL {
    const problemUrl = new URL(value);
    if (
        problemUrl.origin !== ATCODER_ORIGIN ||
        problemUrl.username ||
        problemUrl.password ||
        !ATCODER_TASK_PATH_PATTERN.test(problemUrl.pathname)
    ) {
        throw new TypeError("Expected an AtCoder contest task URL.");
    }

    return problemUrl;
}

const ATCODER_CONTEST_ID_PATTERN = /^[\w-]+$/u;

/** Parse and validate a contest page URL on AtCoder. */
export function parseAtCoderContestUrl(value: string): { id: string; url: string } {
    const contestUrl = new URL(value);
    if (contestUrl.origin !== ATCODER_ORIGIN || contestUrl.username || contestUrl.password) {
        throw new TypeError(`Expected an AtCoder contest URL: "${value}".`);
    }

    const match = /^\/contests\/([\w-]+)(?:\/tasks)?\/?$/u.exec(contestUrl.pathname);
    if (match?.[1] === undefined) {
        throw new TypeError(`Expected an AtCoder contest URL: "${value}".`);
    }

    return {
        id: match[1],
        url: new URL(`/contests/${match[1]}`, ATCODER_ORIGIN).href,
    };
}

/** Read the contest name from a tasks page title such as `Tasks - <name>`. */
function parseAtCoderContestName(document: ReturnType<typeof parse>): string | undefined {
    const title = document.querySelector("title")?.textContent.trim();
    if (title === undefined || title === "") {
        return undefined;
    }

    const name = title
        .replace(/^Tasks\s*-\s*/u, "")
        .replace(/\s*-\s*AtCoder$/u, "")
        .trim();
    return name === "" || name === "Tasks" ? undefined : name;
}

/** Parse the task list from an AtCoder contest tasks page. */
export function parseAtCoderContestPage(html: string, contestId: string): ContestInfo {
    const document = parse(html);
    const prefix = `/contests/${contestId}/tasks/`;
    const problems: ContestProblem[] = [];
    const seen = new Set<string>();

    for (const row of document.querySelectorAll("tr")) {
        const links = row
            .querySelectorAll("a[href]")
            .map((anchor) => ({
                anchor,
                href: anchor.getAttribute("href") ?? "",
            }))
            .filter(({ href }) => href.startsWith(prefix) && href.length > prefix.length);
        if (links.length < 2) {
            continue;
        }

        const label = links[0]?.anchor.textContent.trim() ?? "";
        const title = links[1]?.anchor.textContent.trim() ?? "";
        if (label === "") {
            continue;
        }

        const url = new URL(links[0]!.href, ATCODER_ORIGIN).href;
        if (seen.has(url)) {
            continue;
        }
        seen.add(url);

        problems.push({ label, title: title === "" ? label : title, url });
    }

    if (problems.length === 0) {
        throw new Error(
            `AtCoder contest "${contestId}" has no tasks in its task list. The contest may not have started yet, or it may require a login.`,
        );
    }

    return {
        url: new URL(`/contests/${contestId}`, ATCODER_ORIGIN).href,
        name: parseAtCoderContestName(document),
        problems,
    };
}

function parseTaskPath(value: string): { contestId: string; taskId: string } {
    const problemUrl = parseAtCoderProblemUrl(value);
    const match = ATCODER_TASK_PATH_PATTERN.exec(problemUrl.pathname);
    const contestId = match?.[1];
    const taskId = match?.[2];
    if (contestId === undefined || taskId === undefined) {
        throw new TypeError("Expected an AtCoder contest task URL.");
    }

    return { contestId, taskId };
}

/** The contest page for a task URL. */
export function buildAtCoderContestUrl(value: string): URL {
    const { contestId } = parseTaskPath(value);
    return new URL(`/contests/${contestId}`, ATCODER_ORIGIN);
}

/** Your own submissions for one task, filtered by task ID. */
export function buildAtCoderSubmissionsUrl(value: string): URL {
    const { contestId, taskId } = parseTaskPath(value);
    const submissionsUrl = new URL(`/contests/${contestId}/submissions/me`, ATCODER_ORIGIN);
    submissionsUrl.searchParams.set("f.Task", taskId);
    return submissionsUrl;
}

/** The submission form for the task, with the task preselected. */
export function buildAtCoderSubmitUrl(value: string): URL {
    const { contestId, taskId } = parseTaskPath(value);
    const submitUrl = new URL(`/contests/${contestId}/submit`, ATCODER_ORIGIN);
    submitUrl.searchParams.set("taskScreenName", taskId);
    return submitUrl;
}

/** Contest and task IDs of an AtCoder task URL. */
export function parseAtCoderTask(value: string): { contestId: string; taskId: string } {
    return parseTaskPath(value);
}

/**
 * Parse an AtCoder submission page URL.
 *
 * Submission IDs are only unique within a contest, so the contest ID is
 * returned with the ID and the canonical page URL.
 */
export function parseAtCoderSubmissionUrl(value: string): {
    contestId: string;
    submissionId: string;
    url: string;
} {
    let submissionUrl: URL;
    try {
        submissionUrl = new URL(value);
    } catch {
        throw new TypeError(`Expected an AtCoder submission URL: "${value}".`);
    }
    if (
        submissionUrl.origin !== ATCODER_ORIGIN ||
        submissionUrl.username ||
        submissionUrl.password
    ) {
        throw new TypeError(`Expected an AtCoder submission URL: "${value}".`);
    }
    const match = ATCODER_SUBMISSION_PATH_PATTERN.exec(submissionUrl.pathname);
    if (match?.[1] === undefined || match[2] === undefined) {
        throw new TypeError(`Expected an AtCoder submission URL: "${value}".`);
    }

    return {
        contestId: match[1],
        submissionId: match[2],
        url: buildAtCoderSubmissionUrl(match[1], match[2]).href,
    };
}

/** Build the canonical submission page URL. */
export function buildAtCoderSubmissionUrl(contestId: string, submissionId: string): URL {
    if (!ATCODER_CONTEST_ID_PATTERN_FOR_SUBMISSIONS.test(contestId)) {
        throw new TypeError(`Invalid AtCoder contest ID: "${contestId}".`);
    }
    if (!/^\d+$/u.test(submissionId)) {
        throw new TypeError(`Expected an AtCoder submission ID: "${submissionId}".`);
    }

    return new URL(
        `/contests/${encodeURIComponent(contestId)}/submissions/${submissionId}`,
        ATCODER_ORIGIN,
    );
}

function collapseWhitespace(value: string | undefined): string {
    return (value ?? "").trim().replace(/\s+/gu, " ");
}

function parseAtCoderSubmissionInstant(value: string | undefined): string | undefined {
    const trimmed = value?.trim();
    if (trimmed === undefined || trimmed === "") {
        return undefined;
    }
    let normalized = trimmed.replace(" ", "T");
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/u.test(normalized)) {
        // The server renders AtCoder times in JST when no offset is present.
        normalized = `${normalized}+09:00`;
    }
    normalized = normalized.replace(/([+-]\d{2})(\d{2})$/u, "$1:$2");
    try {
        return Temporal.Instant.from(normalized).toString();
    } catch {
        return undefined;
    }
}

function parseAtCoderDurationMs(value: string | undefined): number | undefined {
    const match = /(\d+(?:\.\d+)?)\s*(ms|s)?/iu.exec(value ?? "");
    if (match?.[1] === undefined) {
        return undefined;
    }
    const amount = Number(match[1]);
    if (!Number.isFinite(amount)) {
        return undefined;
    }
    const unit = match[2]?.toLowerCase();
    return Math.round(unit === "s" ? amount * 1000 : amount);
}

function parseAtCoderMemoryKb(value: string | undefined): number | undefined {
    const match = /(\d+(?:\.\d+)?)\s*(B|KiB|KB|MiB|MB|GiB|GB)?/iu.exec(value ?? "");
    if (match?.[1] === undefined) {
        return undefined;
    }
    const amount = Number(match[1]);
    if (!Number.isFinite(amount)) {
        return undefined;
    }
    const unit = (match[2] ?? "KB").toLowerCase();
    const multiplier =
        unit === "b"
            ? 1 / 1024
            : unit === "mb" || unit === "mib"
              ? 1024
              : unit === "gb" || unit === "gib"
                ? 1024 * 1024
                : 1;
    return Math.round(amount * multiplier);
}

/** Whether an AtCoder verdict label means the judge has not finished. */
export function isAtCoderPendingVerdict(verdict: string): boolean {
    const normalized = verdict.trim().toUpperCase();
    return (
        normalized === "WJ" ||
        normalized === "WR" ||
        normalized === "JUDGING" ||
        normalized === "WAITING"
    );
}

function parseAtCoderSubmissionStatus(cell: HTMLElement | undefined): string | undefined {
    if (cell === undefined) {
        return undefined;
    }
    const label = collapseWhitespace(cell.querySelector(".label")?.textContent);
    if (label !== "") {
        return label;
    }
    const status = collapseWhitespace(cell.textContent);
    return status === "" ? undefined : status.split(" ")[0];
}

function parseAtCoderTaskLink(
    cell: HTMLElement | undefined,
    contestId: string,
): string | undefined {
    const anchor = cell?.querySelector("a[href]");
    const href = anchor?.getAttribute("href");
    if (href === undefined || href === "") {
        return undefined;
    }
    try {
        const problemUrl = new URL(href, ATCODER_ORIGIN);
        if (
            problemUrl.origin !== ATCODER_ORIGIN ||
            !problemUrl.pathname.startsWith(`/contests/${contestId}/tasks/`)
        ) {
            return undefined;
        }
        return problemUrl.href;
    } catch {
        return undefined;
    }
}

function parseAtCoderSubmissionTimeCell(cell: HTMLElement | undefined): string | undefined {
    if (cell === undefined) {
        return undefined;
    }
    const timeElement = cell.querySelector("time");
    const raw =
        timeElement?.getAttribute("datetime") ??
        timeElement?.getAttribute("data-time") ??
        timeElement?.textContent ??
        cell.textContent;
    return parseAtCoderSubmissionInstant(raw);
}

/**
 * Parse the submission detail page.
 *
 * The page is a two-column table whose row labels are `Submission Time`,
 * `Task`, `User`, `Language`, `Score`, `Status`, `Exec Time`, and `Memory`.
 */
export function parseAtCoderSubmissionDetail(
    html: string,
    contestId: string,
    submissionId: string,
    submissionUrl?: string,
): AtCoderSubmission {
    const document = parse(html);
    // The detail table pairs each `<th>` with the next `<td>`; some rows hold
    // two label/value pairs side by side (for example `Status` and `Memory`).
    const fields = new Map<string, HTMLElement>();
    for (const row of document.querySelectorAll("tr")) {
        let key: string | undefined;
        for (const cell of row.children) {
            if (cell.tagName === "TH") {
                key = collapseWhitespace(cell.textContent).toLowerCase();
            } else if (cell.tagName === "TD" && key !== undefined) {
                if (key !== "" && !fields.has(key)) {
                    fields.set(key, cell as HTMLElement);
                }
                key = undefined;
            }
        }
    }

    const statusCell = fields.get("status");
    const verdict = parseAtCoderSubmissionStatus(statusCell);
    if (verdict === undefined) {
        throw new Error(
            'AtCoder submission page could not be parsed. Log in with "neoj login atcoder" if the page requires an account.',
        );
    }

    const timeCell =
        fields.get("submission time") ??
        document.querySelector("table time")?.closest("td") ??
        undefined;
    const taskCell = fields.get("task");
    const language = collapseWhitespace(fields.get("language")?.textContent);
    const timeMs = parseAtCoderDurationMs(
        fields.get("exec time")?.textContent ?? fields.get("execution time")?.textContent,
    );
    const memoryKb = parseAtCoderMemoryKb(fields.get("memory")?.textContent);
    const problemUrl = parseAtCoderTaskLink(taskCell, contestId);
    const submittedAt = parseAtCoderSubmissionTimeCell(timeCell);

    return {
        id: submissionId,
        contestId,
        url: submissionUrl ?? buildAtCoderSubmissionUrl(contestId, submissionId).href,
        ...(problemUrl === undefined ? {} : { problemUrl }),
        verdict,
        ...(language === "" ? {} : { language }),
        ...(submittedAt === undefined ? {} : { submittedAt }),
        ...(timeMs === undefined ? {} : { timeMs }),
        ...(memoryKb === undefined ? {} : { memoryKb }),
        pending: isAtCoderPendingVerdict(verdict),
    };
}

/** Parse an AtCoder submissions list page (`/submissions` or `/submissions/me`). */
export function parseAtCoderSubmissionList(
    html: string,
    contestId: string,
    taskId?: string,
): AtCoderSubmission[] {
    const document = parse(html);
    let table: HTMLElement | undefined = document.querySelector("#submission-table2") ?? undefined;
    if (table === undefined) {
        for (const candidate of document.querySelectorAll("table")) {
            const headerText = collapseWhitespace(
                candidate.querySelector("thead")?.textContent,
            ).toLowerCase();
            if (headerText.includes("status") && headerText.includes("task")) {
                table = candidate;
                break;
            }
        }
    }
    if (table === undefined) {
        throw new Error(
            'AtCoder submissions page could not be parsed. Log in with "neoj login atcoder" if the page requires an account.',
        );
    }

    const headers = new Map<string, number>();
    for (const [index, cell] of [...table.querySelectorAll("thead th")].entries()) {
        headers.set(collapseWhitespace(cell.textContent).toLowerCase(), index);
    }
    const findHeader = (...names: string[]): number | undefined => {
        for (const name of names) {
            const index = headers.get(name);
            if (index !== undefined) {
                return index;
            }
        }
        return undefined;
    };
    const timeIndex = findHeader("submission time", "time");
    const taskIndex = findHeader("task");
    const languageIndex = findHeader("language");
    const statusIndex = findHeader("status");
    const execIndex = findHeader("exec time", "execution time");
    const memoryIndex = findHeader("memory");

    const submissions: AtCoderSubmission[] = [];
    const prefix = `/contests/${contestId}/submissions/`;
    const bodyRows = [...table.querySelectorAll("tbody tr")];
    const rows =
        bodyRows.length > 0
            ? bodyRows
            : [...table.querySelectorAll("tr")].filter((row) => row.closest("thead") === null);
    for (const row of rows) {
        const cells = [...row.querySelectorAll("td")];
        if (cells.length === 0) {
            continue;
        }
        const cellAt = (index: number | undefined): HTMLElement | undefined =>
            index === undefined ? undefined : cells[index];
        const timeCell = row.querySelector("td.submission-time") ?? cellAt(timeIndex) ?? cells[0];
        const taskCell = row.querySelector("td.submission-task") ?? cellAt(taskIndex);
        const languageCell = row.querySelector("td.submission-language") ?? cellAt(languageIndex);
        const statusCell = row.querySelector("td.submission-status") ?? cellAt(statusIndex);
        const execCell = row.querySelector("td.submission-exec") ?? cellAt(execIndex);
        const memoryCell = row.querySelector("td.submission-memory") ?? cellAt(memoryIndex);

        let submissionId: string | undefined;
        for (const anchor of row.querySelectorAll("a[href]")) {
            const href = anchor.getAttribute("href") ?? "";
            if (!href.startsWith(prefix)) {
                continue;
            }
            const candidate = href.slice(prefix.length).replace(/\/$/u, "");
            if (/^\d+$/u.test(candidate)) {
                submissionId = candidate;
                break;
            }
        }
        if (submissionId === undefined) {
            continue;
        }

        const verdict = parseAtCoderSubmissionStatus(statusCell);
        if (verdict === undefined) {
            continue;
        }
        const problemUrl = parseAtCoderTaskLink(taskCell, contestId);
        if (taskId !== undefined) {
            const linkedTask = problemUrl?.split("/").pop();
            if (linkedTask !== undefined && linkedTask !== taskId) {
                continue;
            }
        }
        const language = collapseWhitespace(languageCell?.textContent);
        const submittedAt = parseAtCoderSubmissionTimeCell(timeCell);
        const timeMs = parseAtCoderDurationMs(execCell?.textContent);
        const memoryKb = parseAtCoderMemoryKb(memoryCell?.textContent);

        submissions.push({
            id: submissionId,
            contestId,
            url: buildAtCoderSubmissionUrl(contestId, submissionId).href,
            ...(problemUrl === undefined ? {} : { problemUrl }),
            verdict,
            ...(language === "" ? {} : { language }),
            ...(submittedAt === undefined ? {} : { submittedAt }),
            ...(timeMs === undefined ? {} : { timeMs }),
            ...(memoryKb === undefined ? {} : { memoryKb }),
            pending: isAtCoderPendingVerdict(verdict),
        });
    }

    return submissions;
}

function parseLanguages(document: ReturnType<typeof parse>): AtCoderLanguage[] {
    const select =
        document.querySelector('select[name="data.LanguageId"]') ??
        document.querySelector('#select-lang[data-name="data.LanguageId"] select');
    if (!select) {
        throw new Error("AtCoder language list was not found in the submit page response.");
    }

    const languages: AtCoderLanguage[] = [];
    for (const option of select.querySelectorAll("option")) {
        const id = option.getAttribute("value")?.trim();
        if (id === undefined || id === "") {
            continue;
        }

        const group = option.closest("optgroup")?.getAttribute("label")?.trim();
        languages.push({
            id,
            name: option.textContent.trim().replace(/\s+/gu, " "),
            group: group === undefined || group === "" ? undefined : group,
        });
    }

    if (languages.length === 0) {
        throw new Error("AtCoder language list was empty in the submit page response.");
    }

    return languages;
}

/**
 * Parse the submission form.
 *
 * AtCoder puts the CSRF token and the task screen name in hidden inputs when
 * the form was opened for one task. The expected task ID is authoritative, so
 * a stale form cannot submit to a different task.
 */
export function parseAtCoderSubmitPage(
    html: string,
    submitUrl: string,
    task: { contestId: string; taskId: string },
): AtCoderSubmitPage {
    const parsedSubmitUrl = new URL(submitUrl);
    if (
        parsedSubmitUrl.origin !== ATCODER_ORIGIN ||
        parsedSubmitUrl.username ||
        parsedSubmitUrl.password ||
        parsedSubmitUrl.pathname !== `/contests/${task.contestId}/submit`
    ) {
        throw new TypeError("Expected an AtCoder submit URL for the task's contest.");
    }

    const document = parse(html);
    const csrfToken = document
        .querySelector('input[name="csrf_token"]')
        ?.getAttribute("value")
        ?.trim();
    if (csrfToken === undefined || csrfToken === "") {
        throw new Error(
            'AtCoder submit page did not contain a CSRF token. Log in again with "neoj login atcoder".',
        );
    }

    const hiddenTaskScreenName = document
        .querySelector('input[name="data.TaskScreenName"]')
        ?.getAttribute("value")
        ?.trim();
    const selectedTaskScreenName = [
        ...document.querySelectorAll('select[name="data.TaskScreenName"] option'),
    ]
        .find((option) => option.hasAttribute("selected"))
        ?.getAttribute("value")
        ?.trim();
    const pageTaskScreenNames = [hiddenTaskScreenName, selectedTaskScreenName].filter(
        (name): name is string => name !== undefined && name !== "",
    );
    const uniquePageTaskScreenNames = new Set(pageTaskScreenNames);
    if (uniquePageTaskScreenNames.size > 1) {
        throw new Error("AtCoder submit page contains conflicting task screen names.");
    }
    const pageTaskScreenName = pageTaskScreenNames[0];
    if (
        task.taskId !== "" &&
        pageTaskScreenName !== undefined &&
        pageTaskScreenName !== task.taskId
    ) {
        throw new Error(
            `AtCoder submit page was for task "${pageTaskScreenName}", not "${task.taskId}".`,
        );
    }
    const taskScreenName = task.taskId !== "" ? task.taskId : (pageTaskScreenName ?? task.taskId);
    if (taskScreenName === "") {
        throw new Error("AtCoder submit page did not contain the task screen name.");
    }

    return {
        contestId: task.contestId,
        taskId: task.taskId,
        submitUrl,
        csrfToken,
        taskScreenName,
        languages: parseLanguages(document),
        hasTurnstile: TURNSTILE_PATTERN.test(html),
    };
}

/** The newest submission link on a submissions page, when there is one. */
export function parseAtCoderLatestSubmission(html: string, contestId: string): string | undefined {
    const document = parse(html);
    const prefix = `/contests/${contestId}/submissions/`;
    for (const anchor of document.querySelectorAll("a[href]")) {
        const href = anchor.getAttribute("href") ?? "";
        if (!href.startsWith(prefix)) {
            continue;
        }

        const id = href.slice(prefix.length).replace(/\/$/u, "");
        if (/^\d+$/u.test(id)) {
            return id;
        }
    }

    return undefined;
}

async function request(url: URL | string, init: RequestInit): Promise<Response> {
    try {
        return await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch (error) {
        if (isTimeoutError(error)) {
            throw new Error(
                `AtCoder request timed out after ${REQUEST_TIMEOUT_MS / 1000} seconds. Check your connection and try again.`,
                { cause: error },
            );
        }
        throw new Error("Failed to connect to AtCoder.", { cause: error });
    }
}

/** Parse a problem page into a title, samples, and contest window. */
function parseAtCoderProblemLimits(
    document: ReturnType<typeof parse>,
): Pick<Problem, "timeLimitSeconds" | "memoryLimitMiB"> {
    const text = (document.textContent ?? "").replace(/\s+/gu, " ");
    const timeMatch = /(?:Time Limit|実行時間制限)\s*:\s*([\d.]+)\s*(?:sec|秒)/u.exec(text);
    const memoryMatch = /(?:Memory Limit|メモリ制限)\s*:\s*([\d.]+)\s*(?:MiB|MB)/u.exec(text);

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

export function parseAtCoderProblem(html: string, url: string): AtCoderProblem {
    const document = parse(html);
    if (!document.querySelector("#task-statement")) {
        throw new Error("AtCoder problem statement was not found in the response.");
    }

    const title = document.querySelector("title")?.textContent.trim();
    if (!title) {
        throw new Error("AtCoder problem title was not found in the response.");
    }

    let startTime = parseAtCoderScriptContestTime(html, "startTime");
    let endTime = parseAtCoderScriptContestTime(html, "endTime");
    if (startTime === undefined || endTime === undefined) {
        const contestTimes = document.querySelectorAll(".contest-duration time");
        const startElement = contestTimes[0];
        const endElement = contestTimes[contestTimes.length - 1];
        const startTimeText =
            startElement?.getAttribute("datetime")?.trim() || startElement?.textContent.trim();
        const endTimeText =
            endElement?.getAttribute("datetime")?.trim() || endElement?.textContent.trim();
        if (!startTimeText || !endTimeText) {
            throw new Error("AtCoder contest start and end times were not found in the response.");
        }

        startTime = parseContestTime(startTimeText);
        endTime = parseContestTime(endTimeText);
    }

    const samples = new Map<number, Partial<AtCoderSample>>();
    for (const heading of document.querySelectorAll("h3")) {
        // AtCoder's browser script appends a "Copy" button inside the sample
        // heading, and may insert copy buttons and clone `<pre>` blocks around
        // each sample. Ignore those controls when reading the statement.
        const cleanedHeading = heading.clone() as HTMLElement;
        for (const control of cleanedHeading.querySelectorAll(
            ".btn, .btn-copy, .div-btn-copy, button",
        )) {
            control.remove();
        }
        const match = cleanedHeading.textContent
            .trim()
            .match(/^(入力例|出力例|Sample Input|Sample Output)\s*(\d+)$/i);
        if (!match) {
            continue;
        }

        const sampleNumber = Number(match[2]);
        const pre = heading
            .closest(".part")
            ?.querySelectorAll("pre")
            .find(
                (candidate) =>
                    !/(?:^|\s)source-code-for-copy(?:\s|$)/u.test(
                        candidate.getAttribute("class") ?? "",
                    ),
            );
        if (!pre) {
            throw new Error(`AtCoder sample ${sampleNumber} content was not found.`);
        }

        const sample = samples.get(sampleNumber) ?? {};
        const value = pre.textContent.trim().replaceAll("\r\n", "\n");
        if (/^(入力例|Sample Input)$/i.test(match[1] ?? "")) {
            sample.input = value;
        } else {
            sample.output = value;
        }
        samples.set(sampleNumber, sample);
    }

    const orderedSamples = [...samples.entries()].sort(([a], [b]) => a - b);
    const resultSamples = orderedSamples.map(([number, sample]) => {
        if (sample.input === undefined || sample.output === undefined) {
            throw new Error(`AtCoder sample ${number} is missing its input or output.`);
        }
        return { input: sample.input, output: sample.output };
    });

    return {
        url,
        title,
        samples: resultSamples,
        ...parseAtCoderProblemLimits(document),
        startTime,
        endTime,
    };
}

function resolveAtCoderLocation(location: string): URL | undefined {
    let url: URL;
    try {
        url = new URL(location, ATCODER_ORIGIN);
    } catch {
        return undefined;
    }
    if (url.origin !== ATCODER_ORIGIN || url.username || url.password) {
        return undefined;
    }
    return url;
}

function parseLocationSubmissionId(location: string, contestId: string): string | undefined {
    const destination = resolveAtCoderLocation(location);
    if (destination === undefined) {
        return undefined;
    }

    const prefix = `/contests/${contestId}/submissions/`;
    if (!destination.pathname.startsWith(prefix)) {
        return undefined;
    }

    const id = destination.pathname.slice(prefix.length).replace(/\/$/u, "");
    return /^\d+$/u.test(id) ? id : undefined;
}

function isSubmissionsListLocation(destination: URL, contestId: string): boolean {
    const path = destination.pathname.replace(/\/$/u, "");
    return (
        path === `/contests/${contestId}/submissions` ||
        path === `/contests/${contestId}/submissions/me`
    );
}

/**
 * AtCoder requests with an optional `REVEL_SESSION` cookie.
 *
 * `login()` keeps the session for later calls. The other methods also work
 * without a session when the page is public.
 */
export class AtCoderClient {
    private session: string | undefined;
    private csrfTokenValue: string | undefined;
    private usernameValue: string | undefined;
    private submitPages = new Map<string, AtCoderSubmitPage>();

    /** The CSRF token embedded in the session cookie, when present. */
    get csrfToken(): string | undefined {
        return this.csrfTokenValue;
    }

    /** The account name reported by the last successful `login()`, when readable. */
    get username(): string | undefined {
        return this.usernameValue;
    }

    private createHeaders(): Headers {
        const headers = new Headers();
        headers.set("User-Agent", USER_AGENT);
        if (this.session !== undefined) {
            headers.set("Cookie", `REVEL_SESSION=${this.session}`);
        }

        return headers;
    }

    private clearSession(): void {
        this.session = undefined;
        this.csrfTokenValue = undefined;
        this.usernameValue = undefined;
        this.submitPages.clear();
    }

    /**
     * Validate a `REVEL_SESSION` cookie against `/settings` and keep it for
     * later requests. Returns `false` when AtCoder rejects the session.
     */
    async login(revelSession: string): Promise<boolean> {
        const session = normalizeRevelSession(revelSession);
        const decodedSession = decodeURIComponent(session);
        const csrfToken = decodedSession.match(/(?:^|\0)csrf_token:([^\0]*)/i)?.[1];

        try {
            // Unauthenticated requests to /settings redirect to /login, so a plain 200
            // means the session is valid. This does not detect a 200 sign-in page;
            // switch to a DOM marker if AtCoder changes that behavior.
            const response = await request(LOGIN_CHECK_URL, {
                headers: { Cookie: `REVEL_SESSION=${session}`, "User-Agent": USER_AGENT },
                redirect: "manual",
            });
            const redirected =
                response.redirected ||
                response.type === "opaqueredirect" ||
                (response.status >= 300 && response.status < 400);

            if (redirected || !response.ok) {
                this.clearSession();
                return false;
            }

            // The same response carries the account name, so reading it costs no
            // extra request. It stays undefined when the markup is unavailable.
            const username = parseAtCoderUsername(await response.text());
            this.session = session;
            this.csrfTokenValue = csrfToken || undefined;
            this.usernameValue = username;
            this.submitPages.clear();
            return true;
        } catch (error) {
            this.clearSession();
            throw error;
        }
    }

    /** Fetch a contest's task list. */
    async getContest(contestId: string): Promise<ContestInfo> {
        if (!ATCODER_CONTEST_ID_PATTERN.test(contestId)) {
            throw new TypeError(`Invalid AtCoder contest ID: "${contestId}".`);
        }

        const tasksUrl = new URL(`/contests/${contestId}/tasks`, ATCODER_ORIGIN);
        const response = await request(tasksUrl, {
            headers: this.createHeaders(),
            redirect: "manual",
        });
        if (response.status >= 300 && response.status < 400) {
            throw new Error(
                `AtCoder redirected the task list (${response.status}). Log in with "neoj login atcoder" if this contest requires an account.`,
            );
        }
        if (!response.ok) {
            throw new Error(`AtCoder contest request failed (${response.status}).`);
        }

        return parseAtCoderContestPage(await response.text(), contestId);
    }

    /** Fetch a task page with its samples and contest window. */
    async getProblem(url: string): Promise<AtCoderProblem> {
        const problemUrl = parseAtCoderProblemUrl(url);

        const response = await request(problemUrl, {
            headers: this.createHeaders(),
            redirect: "manual",
        });
        if (response.status >= 300 && response.status < 400) {
            throw new Error(`AtCoder redirected the problem request (${response.status}).`);
        }
        if (!response.ok) {
            throw new AtCoderProblemRequestError(response.status);
        }

        const html = await response.text();
        return parseAtCoderProblem(html, problemUrl.href);
    }

    /** Fetch the submission form once and reuse it for the POST. */
    async getSubmitPage(url: string): Promise<AtCoderSubmitPage> {
        const cached = this.submitPages.get(url);
        if (cached !== undefined) {
            return cached;
        }

        const task = parseTaskPath(url);
        const submitUrl = buildAtCoderSubmitUrl(url);
        const response = await request(submitUrl, {
            headers: this.createHeaders(),
            redirect: "manual",
        });
        if (response.status >= 300 && response.status < 400) {
            throw new Error(
                `AtCoder redirected the submit page (${response.status}). Log in again with "neoj login atcoder".`,
            );
        }
        if (!response.ok) {
            throw new Error(`AtCoder submit page request failed (${response.status}).`);
        }

        const page = parseAtCoderSubmitPage(await response.text(), submitUrl.href, task);
        this.submitPages.set(url, page);
        return page;
    }

    /** The languages the submission form accepts for `url`. */
    async getLanguages(url: string): Promise<AtCoderLanguage[]> {
        return (await this.getSubmitPage(url)).languages;
    }

    /**
     * The newest submission for the task at `url`, when one is visible.
     *
     * Returns `undefined` when the submissions page cannot be read, so a caller
     * polling for a new submission can skip verification instead of failing.
     */
    async getLatestSubmission(url: string): Promise<AtCoderSubmissionResult | undefined> {
        const task = parseTaskPath(url);
        return await this.findLatestSubmission(task.contestId, buildAtCoderSubmissionsUrl(url));
    }

    /**
     * The newest submission for the task, distinguishing an empty list from a
     * page that could not be read.
     *
     * Returns `undefined` when the page was read and has no submission yet and
     * throws for transport, HTTP, or parse failures. Polling uses this so a
     * failed read never looks like an empty history (which would make an old
     * submission look new).
     */
    async getLatestSubmissionStrict(url: string): Promise<AtCoderSubmissionResult | undefined> {
        const task = parseTaskPath(url);
        const response = await request(buildAtCoderSubmissionsUrl(url), {
            headers: this.createHeaders(),
            redirect: "manual",
        });
        if (!response.ok) {
            throw new Error(`AtCoder submissions page request failed (${response.status}).`);
        }

        const html = await response.text();
        const submissionId = parseAtCoderLatestSubmission(html, task.contestId);
        if (submissionId === undefined) {
            const listPattern = new RegExp(`/contests/${task.contestId}/submissions`, "u");
            if (
                parseAtCoderUsername(html) === undefined ||
                !/<table[\s>]/iu.test(html) ||
                !listPattern.test(html)
            ) {
                throw new Error("AtCoder submissions page could not be parsed.");
            }
            return undefined;
        }

        return {
            submissionId,
            submissionUrl: new URL(
                `/contests/${task.contestId}/submissions/${submissionId}`,
                ATCODER_ORIGIN,
            ).href,
        };
    }

    /**
     * List the languages of a contest without a task.
     *
     * The submit page for a contest shows the same language select even when no
     * task is preselected, so this works without a downloaded problem.
     */
    async getLanguagesForContest(contestId: string): Promise<AtCoderLanguage[]> {
        if (!/^[\w-]+$/u.test(contestId)) {
            throw new TypeError(`Invalid AtCoder contest ID: "${contestId}".`);
        }

        const submitUrl = new URL(`/contests/${contestId}/submit`, ATCODER_ORIGIN);
        const response = await request(submitUrl, {
            headers: this.createHeaders(),
            redirect: "manual",
        });
        if (response.status >= 300 && response.status < 400) {
            throw new Error(
                `AtCoder redirected the submit page (${response.status}). Log in again with "neoj login atcoder".`,
            );
        }
        if (!response.ok) {
            throw new Error(`AtCoder submit page request failed (${response.status}).`);
        }

        return parseLanguages(parse(await response.text()));
    }

    /** Fetch one submission status page, including its verdict and resource usage. */
    async getSubmission(url: string): Promise<AtCoderSubmission> {
        const submission = parseAtCoderSubmissionUrl(url);
        const response = await request(submission.url, {
            headers: this.createHeaders(),
            redirect: "manual",
        });
        if (response.status >= 300 && response.status < 400) {
            throw new Error(
                `AtCoder redirected the submission request (${response.status}). Log in with "neoj login atcoder" if this submission requires an account.`,
            );
        }
        if (!response.ok) {
            throw new Error(`AtCoder submission request failed (${response.status}).`);
        }

        return parseAtCoderSubmissionDetail(
            await response.text(),
            submission.contestId,
            submission.submissionId,
            submission.url,
        );
    }

    /**
     * List the logged-in account's submissions for a contest (and optional task),
     * newest first.
     */
    async getMySubmissions(
        query: AtCoderMySubmissionsQuery,
        options: { limit?: number } = {},
    ): Promise<AtCoderSubmission[]> {
        if (!ATCODER_CONTEST_ID_PATTERN_FOR_SUBMISSIONS.test(query.contestId)) {
            throw new TypeError(`Invalid AtCoder contest ID: "${query.contestId}".`);
        }
        const url = new URL(`/contests/${query.contestId}/submissions/me`, ATCODER_ORIGIN);
        if (query.taskId !== undefined && query.taskId !== "") {
            url.searchParams.set("f.Task", query.taskId);
        }

        const response = await request(url, {
            headers: this.createHeaders(),
            redirect: "manual",
        });
        if (response.status >= 300 && response.status < 400) {
            throw new Error(
                `AtCoder redirected the submissions request (${response.status}). Log in with "neoj login atcoder".`,
            );
        }
        if (!response.ok) {
            throw new Error(`AtCoder submissions request failed (${response.status}).`);
        }

        const submissions = parseAtCoderSubmissionList(
            await response.text(),
            query.contestId,
            query.taskId,
        );
        return options.limit === undefined ? submissions : submissions.slice(0, options.limit);
    }

    /**
     * Submit `source` for the task at `url`.
     *
     * Pass a cached form from `getSubmitPage()` to skip the extra request.
     */
    async submit(
        url: string,
        languageId: string,
        source: string,
        page?: AtCoderSubmitPage,
    ): Promise<AtCoderSubmissionResult> {
        const task = parseTaskPath(url);
        const submitPage = page ?? (await this.getSubmitPage(url));
        if (!submitPage.languages.some((language) => language.id === languageId)) {
            throw new Error(
                `AtCoder does not recognize the language ID "${languageId}". Set a valid ID with "neoj languages atcoder", --platform-language, or languages.<key>.submit.atcoder.`,
            );
        }
        if (submitPage.hasTurnstile) {
            throw new AtCoderTurnstileError(submitPage.submitUrl);
        }

        const body = new URLSearchParams({
            csrf_token: submitPage.csrfToken,
            "data.TaskScreenName": submitPage.taskScreenName,
            "data.LanguageId": languageId,
            sourceCode: source,
        });
        const headers = this.createHeaders();
        headers.set("Content-Type", "application/x-www-form-urlencoded");

        const response = await request(submitPage.submitUrl, {
            method: "POST",
            headers,
            body,
            redirect: "manual",
        });

        const submissionsUrl = buildAtCoderSubmissionsUrl(url);
        if (response.status >= 300 && response.status < 400) {
            const location = response.headers.get("Location") ?? "";
            const destination = resolveAtCoderLocation(location);
            if (destination === undefined) {
                throw new Error(
                    `AtCoder rejected the submission with an unexpected redirect (${response.status}). Open ${submitPage.submitUrl} in your browser and submit from there.`,
                );
            }
            if (/^\/login(?:\/|$)/u.test(destination.pathname)) {
                throw new Error(
                    'AtCoder rejected the submission because the session is not logged in. Run "neoj login atcoder" and try again.',
                );
            }

            const directId = parseLocationSubmissionId(location, task.contestId);
            if (directId !== undefined) {
                return {
                    submissionId: directId,
                    submissionUrl: new URL(
                        `/contests/${task.contestId}/submissions/${directId}`,
                        ATCODER_ORIGIN,
                    ).href,
                };
            }

            if (!isSubmissionsListLocation(destination, task.contestId)) {
                throw new Error(
                    `AtCoder rejected the submission with an unexpected redirect (${response.status}). Open ${submitPage.submitUrl} in your browser and submit from there.`,
                );
            }

            return (
                (await this.findLatestSubmission(task.contestId, submissionsUrl)) ?? {
                    submissionId: undefined,
                    submissionUrl: submissionsUrl.href,
                }
            );
        }

        if (!response.ok) {
            throw new Error(`AtCoder submission failed (${response.status}).`);
        }

        const html = await response.text();
        if (TURNSTILE_PATTERN.test(html)) {
            throw new AtCoderTurnstileError(submitPage.submitUrl);
        }

        throw new Error(
            `AtCoder rejected the submission. Open ${submitPage.submitUrl} in your browser and submit from there.`,
        );
    }

    private async findLatestSubmission(
        contestId: string,
        submissionsUrl: URL,
    ): Promise<AtCoderSubmissionResult | undefined> {
        const response = await request(submissionsUrl, {
            headers: this.createHeaders(),
            redirect: "manual",
        });
        if (!response.ok) {
            return undefined;
        }

        const submissionId = parseAtCoderLatestSubmission(await response.text(), contestId);
        if (submissionId === undefined) {
            return undefined;
        }

        return {
            submissionId,
            submissionUrl: new URL(
                `/contests/${contestId}/submissions/${submissionId}`,
                ATCODER_ORIGIN,
            ).href,
        };
    }
}
