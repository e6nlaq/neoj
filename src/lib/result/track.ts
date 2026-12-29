import {
    AtCoderClient,
    buildAtCoderSubmissionUrl,
    parseAtCoderContestUrl,
    parseAtCoderSubmissionUrl,
    parseAtCoderTask,
    type AtCoderSubmission,
} from "@neoj/api/atcoder";
import {
    buildMofeContestUrl,
    buildMofeSubmissionUrl,
    MofeClient,
    parseMofeContestUrl,
    parseMofeProblemRoute,
    parseMofeSubmissionUrl,
    type MofeAuthHeaders,
    type MofeSubmissionInfo,
} from "@neoj/api/mofe";
import {
    buildShareOjSubmissionUrl,
    extractShareOjShortId,
    parseShareOjContestUrl,
    parseShareOjProblemUrl,
    parseShareOjSubmissionId,
    parseShareOjSubmissionUrl,
    ShareOjApiError,
    ShareOjClient,
    type ShareOjSubmissionInfo,
} from "@neoj/api/shareoj";
import {
    YukicoderClient,
    YukicoderSubmissionRequestError,
    type YukicoderStatus,
    type YukicoderSubmissionInfo,
} from "@neoj/api/yukicoder";

import { getAtCoderSession } from "@/feature/login/atcoder";
import { resolveMofeAuth, toMofeAuthHeaders } from "@/feature/login/mofe";
import { getShareOjAccessToken } from "@/feature/login/shareoj";
import { getYukicoderAuth } from "@/feature/login/yukicoder";
import { findProblemSource } from "@/feature/problem-sources";
import { readAuth } from "@/lib/auth";
import {
    describeNoProblemUrl,
    noRecordedProblemMessage,
    type ProblemMetadata,
} from "@/lib/project/problem-metadata";
import {
    isTrackedPlatform,
    type SubmissionRecord,
    type TrackedPlatform,
} from "@/lib/project/submission-record";

/** One submission's judge outcome in the shape shared by list and single output. */
export interface TrackedSubmission {
    platform: TrackedPlatform;
    problemUrl?: string;
    contestUrl?: string;
    submission: {
        id: string;
        url: string;
        verdict: string;
        language?: string;
        submittedAt?: string;
        timeMs?: number;
        memoryKb?: number;
    };
    /** Whether the judge has not settled yet. */
    pending: boolean;
}

/** The resolved identity and location of a submission to fetch. */
export interface ResolvedSubmissionReference {
    platform: TrackedPlatform;
    id: string;
    url: string;
    problemUrl?: string;
    contestUrl?: string;
}

/** What the current project records, used to resolve a bare submission ID. */
export interface ResultContext {
    metadata?: ProblemMetadata;
    records: readonly SubmissionRecord[];
}

const YUKICODER_ORIGIN = "https://yukicoder.me";

/** The platforms accepted by `neoj result` and `--watch`. */
export const trackedPlatformNames: Record<TrackedPlatform, string> = {
    atcoder: "AtCoder",
    mofe: "MOFE",
    shareoj: "ShareOJ",
    yukicoder: "yukicoder",
};

function normalizeVerdict(verdict: string): string {
    return verdict.trim().toUpperCase();
}

/** Whether a settlement verdict counts as Accepted. */
export function isAcceptedVerdict(verdict: string): boolean {
    const normalized = normalizeVerdict(verdict);
    return normalized === "AC" || normalized === "ACCEPTED";
}

/** Whether a submission outcome has settled. */
export function isSubmissionPending(outcome: TrackedSubmission): boolean {
    return outcome.pending;
}

/** Parse a yukicoder submission page URL (`/submissions/<digits>`). */
export function parseYukicoderSubmissionUrl(value: string): {
    id: string;
    url: string;
} {
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        throw new TypeError(`Expected a yukicoder submission URL: "${value}".`);
    }
    if (url.origin !== YUKICODER_ORIGIN || url.username || url.password) {
        throw new TypeError(`Expected a yukicoder submission URL: "${value}".`);
    }
    const match = /^\/submissions\/(\d+)\/?$/u.exec(url.pathname);
    if (match?.[1] === undefined) {
        throw new TypeError(`Expected a yukicoder submission URL: "${value}".`);
    }
    return {
        id: match[1],
        url: `${YUKICODER_ORIGIN}/submissions/${match[1]}`,
    };
}

function yukicoderSubmissionUrl(id: string): string {
    return `${YUKICODER_ORIGIN}/submissions/${id}`;
}

function unsupportedPlatformMessage(displayName: string): string {
    return `Submission results are not supported for ${displayName}. Supported platforms are AtCoder, MOFE, ShareOJ, and yukicoder.`;
}

/** Parse a submission URL from one of the four tracked platforms. */
export function parseTrackedSubmissionUrl(value: string): ResolvedSubmissionReference {
    let parsedUrl: URL;
    try {
        parsedUrl = new URL(value);
    } catch {
        throw new TypeError(`Expected a submission URL: "${value}".`);
    }

    const host = parsedUrl.hostname.toLowerCase();
    if (host === "atcoder.jp" || host.endsWith(".atcoder.jp")) {
        const parsed = parseAtCoderSubmissionUrl(value);
        return {
            platform: "atcoder",
            id: parsed.submissionId,
            url: parsed.url,
        };
    }
    if (host === "mofecoder.com" || host === "www.mofecoder.com") {
        const parsed = parseMofeSubmissionUrl(value);
        return {
            platform: "mofe",
            id: parsed.submissionId,
            url: parsed.url,
        };
    }
    if (host === "share-oj.net" || host === "www.share-oj.net") {
        const parsed = parseShareOjSubmissionUrl(value);
        return {
            platform: "shareoj",
            id: parsed.id,
            url: parsed.url,
        };
    }
    if (host === "yukicoder.me") {
        const parsed = parseYukicoderSubmissionUrl(value);
        return {
            platform: "yukicoder",
            id: parsed.id,
            url: parsed.url,
        };
    }
    if (host === "codeforces.com" || host.endsWith(".codeforces.com")) {
        throw new Error(unsupportedPlatformMessage("Codeforces"));
    }
    if (host === "onlinejudge.u-aizu.ac.jp") {
        throw new Error(unsupportedPlatformMessage("Aizu Online Judge"));
    }

    throw new Error(
        `Expected a submission URL from AtCoder, MOFE, ShareOJ, or yukicoder: "${value}".`,
    );
}

function shareOjIdsMatch(left: string, right: string): boolean {
    try {
        return parseShareOjSubmissionId(left) === parseShareOjSubmissionId(right);
    } catch {
        return left === right;
    }
}

function recordMatchesId(record: SubmissionRecord, id: string): boolean {
    if (record.platform === "shareoj") {
        return shareOjIdsMatch(record.id, id);
    }
    return record.id === id;
}

function metadataPlatform(metadata: ProblemMetadata | undefined): TrackedPlatform | undefined {
    if (metadata?.url === undefined) {
        return undefined;
    }
    let source;
    try {
        source = findProblemSource(metadata.url);
    } catch {
        return undefined;
    }
    if (!isTrackedPlatform(source.name)) {
        throw new Error(unsupportedPlatformMessage(source.displayName));
    }
    return source.name;
}

/**
 * Resolve a submission ID or URL to a platform-specific submission reference.
 *
 * A URL decides the platform on its own. A bare ID uses a matching stored
 * record first, then the context of the latest record or the current problem.
 * It is never reinterpreted as another platform's ID when the forms disagree.
 */
export function resolveSubmissionReference(
    argument: string,
    context: ResultContext,
): ResolvedSubmissionReference {
    const trimmed = argument.trim();
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//u.test(trimmed)) {
        return parseTrackedSubmissionUrl(trimmed);
    }
    if (trimmed === "") {
        throw new Error("Expected a submission ID or URL.");
    }

    const matchingRecords = context.records.filter((record) => recordMatchesId(record, trimmed));
    const matchingPlatforms = [...new Set(matchingRecords.map((record) => record.platform))];
    if (matchingPlatforms.length > 1) {
        throw new Error(
            `Submission ID "${trimmed}" is recorded for more than one platform (${matchingPlatforms.map((platform) => trackedPlatformNames[platform]).join(", ")}). Pass the submission URL instead.`,
        );
    }
    let contextPlatform: TrackedPlatform | undefined;
    let contextPlatformError: unknown;
    try {
        contextPlatform = metadataPlatform(context.metadata);
    } catch (error) {
        contextPlatformError = error;
    }
    if (matchingPlatforms.length === 1) {
        if (contextPlatformError !== undefined) {
            throw contextPlatformError;
        }
        const platform = matchingPlatforms[0]!;
        if (contextPlatform !== undefined && contextPlatform !== platform) {
            throw new Error(
                `Cannot determine the platform for submission ID "${trimmed}": the recorded submission is from ${trackedPlatformNames[platform]}, but the current problem is from ${trackedPlatformNames[contextPlatform]}. Pass the submission URL instead.`,
            );
        }
        const record = matchingRecords.find((entry) => entry.platform === platform)!;
        if (platform === "shareoj") {
            const uuid = parseShareOjSubmissionId(trimmed);
            return {
                platform,
                id: uuid,
                url: record.url,
                ...(record.problemUrl === undefined ? {} : { problemUrl: record.problemUrl }),
                ...(record.contestUrl === undefined ? {} : { contestUrl: record.contestUrl }),
            };
        }
        return {
            platform,
            id: trimmed,
            url: record.url,
            ...(record.problemUrl === undefined ? {} : { problemUrl: record.problemUrl }),
            ...(record.contestUrl === undefined ? {} : { contestUrl: record.contestUrl }),
        };
    }

    if (contextPlatformError !== undefined) {
        throw contextPlatformError;
    }
    const latestPlatform = context.records[0]?.platform;
    if (
        latestPlatform !== undefined &&
        contextPlatform !== undefined &&
        latestPlatform !== contextPlatform
    ) {
        throw new Error(
            `Cannot determine the platform for submission ID "${trimmed}": the latest submission record is from ${trackedPlatformNames[latestPlatform]}, but the current problem is from ${trackedPlatformNames[contextPlatform]}. Pass the submission URL instead.`,
        );
    }
    const platform = contextPlatform ?? latestPlatform;
    if (platform === undefined) {
        throw new Error(
            `Cannot determine the platform for submission ID "${trimmed}". Pass the submission URL, or download a problem first so neoj knows the platform.`,
        );
    }

    if (platform === "shareoj") {
        let uuid: string;
        try {
            uuid = parseShareOjSubmissionId(trimmed);
        } catch {
            throw new Error(
                `Submission ID "${trimmed}" is not a ShareOJ submission ID. Pass the submission URL instead.`,
            );
        }
        return {
            platform,
            id: uuid,
            url: buildShareOjSubmissionUrl(uuid),
        };
    }

    if (!/^\d+$/u.test(trimmed)) {
        throw new Error(
            `Submission ID "${trimmed}" is not a ${trackedPlatformNames[platform]} submission ID. Pass the submission URL instead.`,
        );
    }

    const metadata = context.metadata;
    if (platform === "yukicoder") {
        return {
            platform,
            id: trimmed,
            url: yukicoderSubmissionUrl(trimmed),
            ...(metadata?.url === undefined || metadataPlatform(metadata) !== "yukicoder"
                ? {}
                : { problemUrl: metadata.url }),
        };
    }

    if (platform === "atcoder") {
        let contestId: string | undefined;
        if (metadata?.url !== undefined && metadataPlatform(metadata) === "atcoder") {
            contestId = parseAtCoderTask(metadata.url).contestId;
        }
        if (contestId === undefined) {
            const latest = context.records.find((record) => record.platform === "atcoder");
            if (latest !== undefined) {
                try {
                    contestId = parseAtCoderSubmissionUrl(latest.url).contestId;
                } catch {
                    contestId = undefined;
                }
            }
        }
        if (contestId === undefined) {
            throw new Error(
                `Cannot build the AtCoder submission URL for ID "${trimmed}" without the contest. Pass the full submission URL instead.`,
            );
        }
        return {
            platform,
            id: trimmed,
            url: buildAtCoderSubmissionUrl(contestId, trimmed).href,
            ...(metadata?.contestUrl !== undefined && metadataPlatform(metadata) === "atcoder"
                ? { contestUrl: metadata.contestUrl }
                : {}),
        };
    }

    // MOFE
    let contestSlug: string | undefined;
    if (metadata?.url !== undefined && metadataPlatform(metadata) === "mofe") {
        contestSlug = parseMofeProblemRoute(metadata.url).contestSlug;
    }
    if (contestSlug === undefined) {
        const latest = context.records.find((record) => record.platform === "mofe");
        if (latest !== undefined) {
            try {
                contestSlug = parseMofeSubmissionUrl(latest.url).contestSlug;
            } catch {
                contestSlug = undefined;
            }
        }
    }
    if (contestSlug === undefined) {
        throw new Error(
            `Cannot build the MOFE submission URL for ID "${trimmed}" without the contest. Pass the full submission URL instead.`,
        );
    }
    return {
        platform,
        id: trimmed,
        url: buildMofeSubmissionUrl(contestSlug, trimmed).href,
        ...(metadata?.contestUrl !== undefined && metadataPlatform(metadata) === "mofe"
            ? { contestUrl: metadata.contestUrl }
            : {}),
    };
}

async function createLoggedInAtCoderClient(): Promise<AtCoderClient> {
    const auth = await readAuth();
    const session = getAtCoderSession(auth.atcoder);
    if (session === undefined) {
        throw new Error('Not logged in to AtCoder. Run "neoj login atcoder" and try again.');
    }
    const client = new AtCoderClient();
    if (!(await client.login(session))) {
        throw new Error(
            'The saved AtCoder session is no longer valid. Run "neoj login atcoder" and try again.',
        );
    }
    return client;
}

async function tryMofeAuthHeaders(client: MofeClient): Promise<MofeAuthHeaders | undefined> {
    try {
        const auth = await readAuth();
        const saved = await resolveMofeAuth(auth.mofe, client);
        return saved === undefined ? undefined : toMofeAuthHeaders(saved);
    } catch {
        return undefined;
    }
}

async function requireMofeAuthHeaders(client: MofeClient): Promise<MofeAuthHeaders> {
    const headers = await tryMofeAuthHeaders(client);
    if (headers === undefined) {
        throw new Error('Not logged in to MOFE. Run "neoj login mofe" and try again.');
    }
    return headers;
}

async function requireShareOjToken(client: ShareOjClient, forceRefresh = false): Promise<string> {
    const auth = await readAuth();
    const token = await getShareOjAccessToken(auth.shareoj, client, { forceRefresh });
    if (token === undefined) {
        throw new Error('Not logged in to ShareOJ. Run "neoj login shareoj" and try again.');
    }
    return token;
}

function describeShareOjResultError(error: unknown): Error {
    if (!(error instanceof ShareOjApiError)) {
        return error instanceof Error ? error : new Error(String(error));
    }
    if (error.status === 401) {
        return new Error(
            'The ShareOJ session has expired. Run "neoj login shareoj" and try again.',
            { cause: error },
        );
    }
    return error;
}

async function shareOjWithRetry<T>(action: (token: string) => Promise<T>): Promise<T> {
    const client = new ShareOjClient();
    const token = await requireShareOjToken(client);
    try {
        return await action(token);
    } catch (error) {
        if (!(error instanceof ShareOjApiError) || error.status !== 401) {
            throw describeShareOjResultError(error);
        }
    }

    const refreshed = await requireShareOjToken(client, true);
    try {
        return await action(refreshed);
    } catch (error) {
        throw describeShareOjResultError(error);
    }
}

interface YukicoderResultClient {
    apiKey: string | undefined;
    client: YukicoderClient;
    statuses: Promise<YukicoderStatus[] | undefined>;
}

async function createYukicoderResultClient(): Promise<YukicoderResultClient> {
    const auth = await readAuth();
    let saved;
    try {
        saved = getYukicoderAuth(auth.yukicoder);
    } catch {
        saved = undefined;
    }
    const apiKey = saved?.method === "api-key" ? saved.apiKey : undefined;
    const client = new YukicoderClient();
    const statuses =
        apiKey === undefined
            ? Promise.resolve(undefined)
            : client.getStatuses().catch(() => undefined);
    return { apiKey, client, statuses };
}

function yukicoderApiKeyError(): Error {
    return new Error(
        'yukicoder submission results require an API key. Run "neoj login yukicoder --method api-key" with a yukicoder supporter API key; device tokens cannot call the submission API.',
    );
}

function isYukicoderPendingWithStatuses(
    verdict: string,
    statuses: readonly YukicoderStatus[] | undefined,
): boolean {
    if (statuses !== undefined) {
        const match = statuses.find(
            (entry) => entry.id.trim().toLowerCase() === verdict.trim().toLowerCase(),
        );
        if (match !== undefined) {
            return match.category.trim().toLowerCase() === "judging";
        }
    }
    const normalized = normalizeVerdict(verdict);
    return normalized === "WJ" || normalized === "JUDGING" || normalized === "WAITING";
}

function toYukicoderOutcome(
    info: YukicoderSubmissionInfo,
    url: string,
    statuses: readonly YukicoderStatus[] | undefined,
    hints: {
        problemUrl?: string;
        contestUrl?: string;
        language?: string;
        submittedAt?: string;
    } = {},
): TrackedSubmission {
    return {
        platform: "yukicoder",
        ...((info.problemUrl ?? hints.problemUrl) === undefined
            ? {}
            : { problemUrl: info.problemUrl ?? hints.problemUrl }),
        ...(hints.contestUrl === undefined ? {} : { contestUrl: hints.contestUrl }),
        submission: {
            id: info.id,
            url,
            verdict: info.verdict,
            ...((info.languageId ?? hints.language) === undefined
                ? {}
                : { language: info.languageId ?? hints.language }),
            ...((info.submittedAt ?? hints.submittedAt) === undefined
                ? {}
                : { submittedAt: info.submittedAt ?? hints.submittedAt }),
            ...(info.timeMs === undefined ? {} : { timeMs: info.timeMs }),
        },
        pending: isYukicoderPendingWithStatuses(info.verdict, statuses),
    };
}

function toAtCoderOutcome(
    info: AtCoderSubmission,
    hints: { problemUrl?: string; contestUrl?: string } = {},
): TrackedSubmission {
    return {
        platform: "atcoder",
        ...((info.problemUrl ?? hints.problemUrl) === undefined
            ? {}
            : { problemUrl: info.problemUrl ?? hints.problemUrl }),
        contestUrl:
            hints.contestUrl ?? `https://atcoder.jp/contests/${encodeURIComponent(info.contestId)}`,
        submission: {
            id: info.id,
            url: info.url,
            verdict: info.verdict,
            ...(info.language === undefined ? {} : { language: info.language }),
            ...(info.submittedAt === undefined ? {} : { submittedAt: info.submittedAt }),
            ...(info.timeMs === undefined ? {} : { timeMs: info.timeMs }),
            ...(info.memoryKb === undefined ? {} : { memoryKb: info.memoryKb }),
        },
        pending: info.pending,
    };
}

function toMofeOutcome(
    info: MofeSubmissionInfo,
    hints: { problemUrl?: string; contestUrl?: string } = {},
): TrackedSubmission {
    return {
        platform: "mofe",
        ...((info.problemUrl ?? hints.problemUrl) === undefined
            ? {}
            : { problemUrl: info.problemUrl ?? hints.problemUrl }),
        contestUrl: hints.contestUrl ?? buildMofeContestUrl(info.contestSlug).href,
        submission: {
            id: info.id,
            url: info.url,
            verdict: info.verdict,
            ...(info.language === undefined ? {} : { language: info.language }),
            ...(info.submittedAt === undefined ? {} : { submittedAt: info.submittedAt }),
            ...(info.timeMs === undefined ? {} : { timeMs: info.timeMs }),
            ...(info.memoryKb === undefined ? {} : { memoryKb: info.memoryKb }),
        },
        pending: info.pending,
    };
}

function toShareOjOutcome(
    info: ShareOjSubmissionInfo,
    hints: { problemUrl?: string; contestUrl?: string } = {},
): TrackedSubmission {
    const contestUrl = info.contestUrl ?? hints.contestUrl;
    const problemUrl = info.problemUrl ?? hints.problemUrl;
    return {
        platform: "shareoj",
        ...(problemUrl === undefined ? {} : { problemUrl }),
        ...(contestUrl === undefined ? {} : { contestUrl }),
        submission: {
            id: info.id,
            url: info.url,
            verdict: info.verdict,
            ...(info.language === undefined ? {} : { language: info.language }),
            ...(info.submittedAt === undefined ? {} : { submittedAt: info.submittedAt }),
            ...(info.timeMs === undefined ? {} : { timeMs: info.timeMs }),
            ...(info.memoryKb === undefined ? {} : { memoryKb: info.memoryKb }),
        },
        pending: info.pending,
    };
}

/** Fetch one submission's current judge status. */
export async function fetchTrackedSubmission(
    reference: ResolvedSubmissionReference,
): Promise<TrackedSubmission> {
    switch (reference.platform) {
        case "atcoder": {
            const client = await createLoggedInAtCoderClient();
            const info = await client.getSubmission(reference.url);
            return toAtCoderOutcome(info, {
                ...(reference.problemUrl === undefined ? {} : { problemUrl: reference.problemUrl }),
                ...(reference.contestUrl === undefined ? {} : { contestUrl: reference.contestUrl }),
            });
        }
        case "mofe": {
            const client = new MofeClient();
            const headers = await tryMofeAuthHeaders(client);
            const info = await client.getSubmission(reference.url, headers);
            return toMofeOutcome(info, {
                ...(reference.problemUrl === undefined ? {} : { problemUrl: reference.problemUrl }),
                ...(reference.contestUrl === undefined ? {} : { contestUrl: reference.contestUrl }),
            });
        }
        case "shareoj": {
            const info = await shareOjWithRetry((token) =>
                new ShareOjClient().getSubmission(token, reference.id),
            );
            return toShareOjOutcome(info, {
                ...(reference.problemUrl === undefined ? {} : { problemUrl: reference.problemUrl }),
                ...(reference.contestUrl === undefined ? {} : { contestUrl: reference.contestUrl }),
            });
        }
        case "yukicoder": {
            const { apiKey, client, statuses } = await createYukicoderResultClient();
            if (apiKey === undefined) {
                throw yukicoderApiKeyError();
            }
            let info: YukicoderSubmissionInfo;
            try {
                info = await client.getSubmission(reference.id, apiKey);
            } catch (error) {
                if (
                    error instanceof YukicoderSubmissionRequestError &&
                    (error.status === 401 || error.status === 403)
                ) {
                    throw new Error(
                        `yukicoder rejected the submission request (${error.status}). The submission API requires a yukicoder supporter API key; check the submission at ${reference.url} or run "neoj login yukicoder --method api-key" with a valid key.`,
                        { cause: error },
                    );
                }
                throw error;
            }
            return toYukicoderOutcome(info, reference.url, await statuses, {
                ...(reference.problemUrl === undefined ? {} : { problemUrl: reference.problemUrl }),
                ...(reference.contestUrl === undefined ? {} : { contestUrl: reference.contestUrl }),
            });
        }
    }
}

function resolveListContext(context: ResultContext): {
    platform: TrackedPlatform;
    metadata: ProblemMetadata & { url: string };
} {
    const { metadata } = context;
    if (metadata === undefined) {
        throw new Error(noRecordedProblemMessage);
    }
    if (metadata.url === undefined) {
        throw new Error(describeNoProblemUrl(metadata));
    }
    const source = findProblemSource(metadata.url);
    if (!isTrackedPlatform(source.name)) {
        throw new Error(unsupportedPlatformMessage(source.displayName));
    }
    return {
        platform: source.name,
        metadata: metadata as ProblemMetadata & { url: string },
    };
}

function shareOjProblemShortId(metadata: ProblemMetadata & { url: string }): string {
    if (metadata.key?.platform === "shareoj") {
        return metadata.key.slug;
    }
    return extractShareOjShortId(parseShareOjProblemUrl(metadata.url));
}

/**
 * List the latest five submissions for the current problem, or for its contest
 * when `contestUrl` is recorded. yukicoder reads the locally recorded entries
 * and enriches them through the official API when possible.
 */
export async function fetchLatestSubmissions(context: ResultContext): Promise<TrackedSubmission[]> {
    const { platform, metadata } = resolveListContext(context);
    const limit = 5;

    switch (platform) {
        case "atcoder": {
            const client = await createLoggedInAtCoderClient();
            const hasContest = metadata.contestUrl !== undefined;
            const contestId = hasContest
                ? parseAtCoderContestUrl(metadata.contestUrl!).id
                : parseAtCoderTask(metadata.url).contestId;
            const taskId = hasContest ? undefined : parseAtCoderTask(metadata.url).taskId;
            const submissions = await client.getMySubmissions(
                { contestId, ...(taskId === undefined ? {} : { taskId }) },
                { limit },
            );
            return submissions.map((submission) =>
                toAtCoderOutcome(
                    submission,
                    hasContest
                        ? { contestUrl: parseAtCoderContestUrl(metadata.contestUrl!).url }
                        : undefined,
                ),
            );
        }
        case "mofe": {
            const client = new MofeClient();
            const headers = await requireMofeAuthHeaders(client);
            const hasContest = metadata.contestUrl !== undefined;
            const route = hasContest
                ? { contestSlug: parseMofeContestUrl(metadata.contestUrl!).id, taskSlug: undefined }
                : parseMofeProblemRoute(metadata.url);
            const submissions = await client.getMySubmissions(route.contestSlug, headers, {
                ...(route.taskSlug === undefined ? {} : { taskSlug: route.taskSlug }),
                limit,
            });
            return submissions.map((submission) =>
                toMofeOutcome(
                    submission,
                    hasContest
                        ? { contestUrl: parseMofeContestUrl(metadata.contestUrl!).url }
                        : undefined,
                ),
            );
        }
        case "shareoj": {
            const hasContest = metadata.contestUrl !== undefined;
            const contestShortId = hasContest
                ? parseShareOjContestUrl(metadata.contestUrl!).id
                : undefined;
            const problemShortId = hasContest ? undefined : shareOjProblemShortId(metadata);
            const submissions = await shareOjWithRetry((token) =>
                new ShareOjClient().getMySubmissions(token, { limit: 50 }),
            );
            const filtered = submissions.filter((submission) => {
                if (contestShortId !== undefined) {
                    if (submission.contestUrl === undefined) {
                        return false;
                    }
                    try {
                        return parseShareOjContestUrl(submission.contestUrl).id === contestShortId;
                    } catch {
                        return false;
                    }
                }
                if (submission.problemId === problemShortId) {
                    return true;
                }
                if (submission.problemUrl === undefined || problemShortId === undefined) {
                    return false;
                }
                try {
                    return extractShareOjShortId(submission.problemUrl) === problemShortId;
                } catch {
                    return false;
                }
            });
            return filtered.slice(0, limit).map((submission) => toShareOjOutcome(submission));
        }
        case "yukicoder": {
            const normalizedUrl = (value: string): string => {
                try {
                    return new URL(value).href.replace(/\/$/u, "");
                } catch {
                    return value.replace(/\/$/u, "");
                }
            };
            const currentContest =
                metadata.contestUrl === undefined ? undefined : normalizedUrl(metadata.contestUrl);
            const currentProblem = normalizedUrl(metadata.url);
            const records = context.records
                .filter((record) => record.platform === "yukicoder")
                .filter((record) => {
                    if (currentContest !== undefined) {
                        return (
                            record.contestUrl !== undefined &&
                            normalizedUrl(record.contestUrl) === currentContest
                        );
                    }
                    return (
                        record.problemUrl !== undefined &&
                        normalizedUrl(record.problemUrl) === currentProblem
                    );
                })
                .slice(0, limit);
            if (records.length === 0) {
                return [];
            }
            const { apiKey, client, statuses } = await createYukicoderResultClient();
            const loadedStatuses = apiKey === undefined ? undefined : await statuses;
            const results: TrackedSubmission[] = [];
            for (const record of records) {
                const fallback: TrackedSubmission = {
                    platform: "yukicoder",
                    ...(record.problemUrl === undefined ? {} : { problemUrl: record.problemUrl }),
                    ...(record.contestUrl === undefined ? {} : { contestUrl: record.contestUrl }),
                    submission: {
                        id: record.id,
                        url: record.url,
                        verdict: "-",
                        ...(record.language === undefined ? {} : { language: record.language }),
                        ...(record.submittedAt === undefined
                            ? {}
                            : { submittedAt: record.submittedAt }),
                    },
                    pending: false,
                };
                if (apiKey === undefined) {
                    results.push(fallback);
                    continue;
                }
                try {
                    const info = await client.getSubmission(record.id, apiKey);
                    results.push(
                        toYukicoderOutcome(info, record.url, loadedStatuses, {
                            ...(record.problemUrl === undefined
                                ? {}
                                : { problemUrl: record.problemUrl }),
                            ...(record.contestUrl === undefined
                                ? {}
                                : { contestUrl: record.contestUrl }),
                            ...(record.language === undefined ? {} : { language: record.language }),
                            ...(record.submittedAt === undefined
                                ? {}
                                : { submittedAt: record.submittedAt }),
                        }),
                    );
                } catch {
                    results.push(fallback);
                }
            }
            return results;
        }
    }
}
