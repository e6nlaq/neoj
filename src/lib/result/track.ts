import {
    AtCoderClient,
    buildAtCoderContestUrl,
    buildAtCoderSubmissionUrl,
    parseAtCoderContestUrl,
    parseAtCoderSubmissionUrl,
    parseAtCoderTask,
    type AtCoderSubmission,
} from "@neoj/api/atcoder";
import type { ContestInfo, ContestRoute } from "@neoj/api/contest";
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
    buildShareOjContestUrl,
    buildShareOjSubmissionUrl,
    extractShareOjShortId,
    parseShareOjContestProblemUrl,
    parseShareOjContestUrl,
    parseShareOjProblemUrl,
    parseShareOjSubmissionId,
    parseShareOjSubmissionUrl,
    ShareOjApiError,
    ShareOjClient,
    type ShareOjSubmissionInfo,
} from "@neoj/api/shareoj";
import {
    parseYukicoderContestUrl,
    parseYukicoderProblemRoute,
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
import { loadContestProblems, readCachedContest } from "@/lib/cache/contest";
import {
    problemNameKey,
    readProblemTitles,
    rememberProblemTitles,
    type NameCacheOptions,
} from "@/lib/cache/names";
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
import { resolveLanguageLabels } from "@/lib/result/names";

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

/** Whether a submission list covers the current contest or only the current problem. */
export type SubmissionListScope = "contest" | "problem";

/** The latest submissions and the scope they were fetched for. */
export interface LatestSubmissions {
    platform: TrackedPlatform;
    scope: SubmissionListScope;
    /** The contest ID/slug or problem ID/slug used when no display name is known. */
    scopeLabel?: string;
    /** The contest or problem display name shown in the list header. */
    scopeName?: string;
    /** Problem titles keyed by {@link problemNameKey}. */
    problemTitles?: Readonly<Record<string, string>>;
    /** Language display labels keyed by the raw language value. */
    languageLabels?: Readonly<Record<string, string>>;
    submissions: TrackedSubmission[];
}

/** Options for listing the latest submissions. */
export interface FetchLatestSubmissionsOptions {
    /** Restrict the list to the current problem even when it belongs to a contest. */
    problemOnly?: boolean;
    /** Overrides the global name/contest cache directory, mainly for tests. */
    cacheDirectory?: string;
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

function optionalYukicoderContestId(value: string | undefined): string | undefined {
    if (value === undefined) {
        return undefined;
    }
    try {
        return parseYukicoderContestUrl(value).id;
    } catch {
        return undefined;
    }
}

function optionalYukicoderProblemLabel(value: string): string | undefined {
    try {
        return String(parseYukicoderProblemRoute(value).number);
    } catch {
        return undefined;
    }
}

function optionalAtCoderContest(
    value: string | undefined,
): { id: string; url: string } | undefined {
    if (value === undefined) {
        return undefined;
    }
    try {
        return parseAtCoderContestUrl(value);
    } catch {
        return undefined;
    }
}

function optionalMofeContest(value: string | undefined): { id: string; url: string } | undefined {
    if (value === undefined) {
        return undefined;
    }
    try {
        return parseMofeContestUrl(value);
    } catch {
        return undefined;
    }
}

function optionalShareOjContest(
    value: string | undefined,
): { id: string; url: string } | undefined {
    if (value === undefined) {
        return undefined;
    }
    try {
        return parseShareOjContestUrl(value);
    } catch {
        return undefined;
    }
}

function optionalShareOjContestProblemId(value: string): string | undefined {
    try {
        return parseShareOjContestProblemUrl(value).contestShortId;
    } catch {
        return undefined;
    }
}

function cacheOptions(options: FetchLatestSubmissionsOptions): NameCacheOptions {
    return options.cacheDirectory === undefined ? {} : { cacheDirectory: options.cacheDirectory };
}

async function tryLoadContestInfo(
    route: ContestRoute,
    fetchContest: () => Promise<ContestInfo>,
    options: FetchLatestSubmissionsOptions,
): Promise<ContestInfo | undefined> {
    try {
        return await loadContestProblems(route, fetchContest, {
            ...cacheOptions(options),
            onWarning: () => {},
        });
    } catch {
        return undefined;
    }
}

function contestProblemDisplayName(problem: ContestInfo["problems"][number]): string {
    const title = problem.title.trim();
    const label = problem.label.trim();
    if (title === "") {
        return label;
    }
    return label === "" ? title : `${label} - ${title}`;
}

function titlesFromContest(contest: ContestInfo | undefined): Record<string, string> {
    const titles: Record<string, string> = {};
    if (contest === undefined) {
        return titles;
    }
    for (const problem of contest.problems) {
        const title = contestProblemDisplayName(problem);
        if (title !== "") {
            titles[problemNameKey(problem.url)] = title;
        }
    }
    return titles;
}

function labeledTitleFromContest(contest: ContestInfo | undefined, title: string): string {
    const trimmed = title.trim();
    if (trimmed === "" || contest === undefined) {
        return trimmed;
    }
    const match = contest.problems.find((problem) => problem.title.trim() === trimmed);
    return match === undefined ? trimmed : contestProblemDisplayName(match);
}

async function resolveProblemTitles(
    platform: TrackedPlatform,
    discovered: Readonly<Record<string, string>>,
    options: FetchLatestSubmissionsOptions,
): Promise<Record<string, string>> {
    const cached = await readProblemTitles(platform, cacheOptions(options));
    const merged: Record<string, string> = { ...cached };
    const updates: Record<string, string> = {};
    for (const [url, rawTitle] of Object.entries(discovered)) {
        const title = rawTitle.trim();
        if (title === "") {
            continue;
        }
        const key = problemNameKey(url);
        merged[key] = title;
        if (cached[key] !== title) {
            updates[key] = title;
        }
    }
    if (Object.keys(updates).length > 0) {
        await rememberProblemTitles(platform, updates, cacheOptions(options));
    }
    return merged;
}

function problemTitleFromMap(
    titles: Readonly<Record<string, string>>,
    url: string | undefined,
): string | undefined {
    if (url === undefined) {
        return undefined;
    }
    const title = titles[problemNameKey(url)];
    return title === undefined || title === "" ? undefined : title;
}

function recordedProblemName(
    metadata: ProblemMetadata & { url: string },
    titles: Readonly<Record<string, string>>,
): string | undefined {
    const cached = problemTitleFromMap(titles, metadata.url);
    if (cached !== undefined) {
        return cached;
    }
    const recorded = metadata.title?.trim();
    return recorded === undefined || recorded === "" ? undefined : recorded;
}

function contestDisplayName(
    metadata: ProblemMetadata,
    selectedContestId: string | undefined,
    recordedContestId: string | undefined,
    contest: ContestInfo | undefined,
): string | undefined {
    if (recordedContestId !== undefined && recordedContestId === selectedContestId) {
        const recorded = metadata.contestName?.trim();
        if (recorded !== undefined && recorded !== "") {
            return recorded;
        }
    }
    const name = contest?.name?.trim();
    return name === undefined || name === "" ? undefined : name;
}

function withNames(
    scopeName: string | undefined,
    problemTitles: Readonly<Record<string, string>> | undefined,
    languageLabels: Readonly<Record<string, string>> | undefined,
): Pick<LatestSubmissions, "scopeName" | "problemTitles" | "languageLabels"> {
    const normalizedScopeName = scopeName?.trim();
    return {
        ...(normalizedScopeName === undefined || normalizedScopeName === ""
            ? {}
            : { scopeName: normalizedScopeName }),
        ...(problemTitles === undefined || Object.keys(problemTitles).length === 0
            ? {}
            : { problemTitles }),
        ...(languageLabels === undefined || Object.keys(languageLabels).length === 0
            ? {}
            : { languageLabels }),
    };
}

/**
 * List the latest five submissions for the current contest, or for the current
 * problem when `problemOnly` is set or the problem is not part of a contest.
 * yukicoder reads the locally recorded entries and enriches them through the
 * official API when possible.
 */
export async function fetchLatestSubmissions(
    context: ResultContext,
    options: FetchLatestSubmissionsOptions = {},
): Promise<LatestSubmissions> {
    const { platform, metadata } = resolveListContext(context);
    const limit = 5;
    const problemOnly = options.problemOnly === true;

    switch (platform) {
        case "atcoder": {
            const client = await createLoggedInAtCoderClient();
            const route = parseAtCoderTask(metadata.url);
            const recordedContest = optionalAtCoderContest(metadata.contestUrl);
            const contestId = problemOnly
                ? route.contestId
                : (recordedContest?.id ?? route.contestId);
            const taskId = problemOnly ? route.taskId : undefined;
            const contestUrl =
                recordedContest?.id === contestId
                    ? recordedContest.url
                    : buildAtCoderContestUrl(metadata.url).href;
            const submissions = await client.getMySubmissions(
                { contestId, ...(taskId === undefined ? {} : { taskId }) },
                { limit },
            );
            const contestRoute: ContestRoute = {
                platform: "atcoder",
                id: contestId,
                url: contestUrl,
            };
            const contest = await tryLoadContestInfo(
                contestRoute,
                () => client.getContest(contestId),
                options,
            );
            const problemTitles = await resolveProblemTitles(
                platform,
                titlesFromContest(contest),
                options,
            );
            const languageLabels = await resolveLanguageLabels(
                platform,
                submissions.map((submission) => submission.language),
                cacheOptions(options),
            );
            const scopeLabel = problemOnly ? route.taskId : contestId;
            const scopeName = problemOnly
                ? recordedProblemName(metadata, problemTitles)
                : contestDisplayName(metadata, contestId, recordedContest?.id, contest);
            return {
                platform,
                scope: problemOnly ? "problem" : "contest",
                scopeLabel,
                ...withNames(scopeName, problemTitles, languageLabels),
                submissions: submissions.map((submission) =>
                    toAtCoderOutcome(submission, { contestUrl }),
                ),
            };
        }
        case "mofe": {
            const client = new MofeClient();
            const headers = await requireMofeAuthHeaders(client);
            const route = parseMofeProblemRoute(metadata.url);
            const recordedContest = optionalMofeContest(metadata.contestUrl);
            const contestSlug = problemOnly
                ? route.contestSlug
                : (recordedContest?.id ?? route.contestSlug);
            const taskSlug = problemOnly ? route.taskSlug : undefined;
            const contestUrl =
                recordedContest?.id === contestSlug
                    ? recordedContest.url
                    : buildMofeContestUrl(contestSlug).href;
            const submissions = await client.getMySubmissions(contestSlug, headers, {
                ...(taskSlug === undefined ? {} : { taskSlug }),
                limit,
            });
            const contestRoute: ContestRoute = {
                platform: "mofe",
                id: contestSlug,
                url: contestUrl,
            };
            const contest = await tryLoadContestInfo(
                contestRoute,
                () => client.getContest(contestSlug, headers),
                options,
            );
            const problemTitles = await resolveProblemTitles(
                platform,
                titlesFromContest(contest),
                options,
            );
            const languageLabels = await resolveLanguageLabels(
                platform,
                submissions.map((submission) => submission.language),
                cacheOptions(options),
            );
            const scopeLabel = problemOnly ? route.taskSlug : contestSlug;
            const scopeName = problemOnly
                ? recordedProblemName(metadata, problemTitles)
                : contestDisplayName(metadata, contestSlug, recordedContest?.id, contest);
            return {
                platform,
                scope: problemOnly ? "problem" : "contest",
                scopeLabel,
                ...withNames(scopeName, problemTitles, languageLabels),
                submissions: submissions.map((submission) =>
                    toMofeOutcome(submission, { contestUrl }),
                ),
            };
        }
        case "shareoj": {
            const recordedContest = optionalShareOjContest(metadata.contestUrl);
            const derivedContestId = optionalShareOjContestProblemId(metadata.url);
            const knownContestId = recordedContest?.id ?? derivedContestId;
            const contestShortId = problemOnly ? undefined : knownContestId;
            const problemShortId =
                contestShortId === undefined ? shareOjProblemShortId(metadata) : undefined;
            const contestUrl =
                contestShortId === undefined
                    ? undefined
                    : recordedContest?.id === contestShortId
                      ? recordedContest.url
                      : buildShareOjContestUrl(contestShortId).href;
            const titleContestUrl =
                knownContestId === undefined
                    ? undefined
                    : recordedContest?.id === knownContestId
                      ? recordedContest.url
                      : buildShareOjContestUrl(knownContestId).href;
            const client = new ShareOjClient();
            const submissions = await shareOjWithRetry((token) =>
                client.getMySubmissions(token, { limit: 50 }),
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
            const scoped = filtered.slice(0, limit);
            let contest: ContestInfo | undefined;
            if (knownContestId !== undefined && titleContestUrl !== undefined) {
                const contestRoute: ContestRoute = {
                    platform: "shareoj",
                    id: knownContestId,
                    url: titleContestUrl,
                };
                contest = await tryLoadContestInfo(
                    contestRoute,
                    () => client.getContest(knownContestId),
                    options,
                );
            }
            const discovered: Record<string, string> = {
                ...titlesFromContest(contest),
            };
            for (const submission of scoped) {
                if (
                    submission.problemUrl !== undefined &&
                    submission.problemTitle !== undefined &&
                    submission.problemTitle.trim() !== ""
                ) {
                    discovered[submission.problemUrl] = labeledTitleFromContest(
                        contest,
                        submission.problemTitle,
                    );
                }
            }
            const problemTitles = await resolveProblemTitles(platform, discovered, options);
            const languageLabels = await resolveLanguageLabels(
                platform,
                scoped.map((submission) => submission.language),
                cacheOptions(options),
            );
            let scopeName: string | undefined;
            if (contestShortId !== undefined) {
                scopeName = contestDisplayName(
                    metadata,
                    contestShortId,
                    recordedContest?.id,
                    contest,
                );
            } else {
                scopeName = recordedProblemName(metadata, problemTitles);
                if (scopeName === undefined) {
                    const titled = scoped.find(
                        (submission) =>
                            submission.problemTitle !== undefined &&
                            submission.problemTitle.trim() !== "",
                    );
                    if (titled?.problemTitle !== undefined) {
                        scopeName = labeledTitleFromContest(contest, titled.problemTitle);
                    } else if (problemShortId !== undefined) {
                        const suffix = `/problems/${problemShortId}`;
                        scopeName = Object.entries(problemTitles).find(([key]) =>
                            key.endsWith(suffix),
                        )?.[1];
                    }
                }
            }
            return {
                platform,
                scope: contestShortId === undefined ? "problem" : "contest",
                scopeLabel: contestShortId ?? problemShortId,
                ...withNames(scopeName, problemTitles, languageLabels),
                submissions: scoped.map((submission) =>
                    toShareOjOutcome(
                        submission,
                        contestUrl === undefined ? undefined : { contestUrl },
                    ),
                ),
            };
        }
        case "yukicoder": {
            const normalizedUrl = (value: string): string => {
                try {
                    return new URL(value).href.replace(/\/$/u, "");
                } catch {
                    return value.replace(/\/$/u, "");
                }
            };
            const contestSource = problemOnly ? undefined : metadata.contestUrl;
            const currentContest =
                contestSource === undefined ? undefined : normalizedUrl(contestSource);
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
            const scope = currentContest === undefined ? "problem" : "contest";
            const contestId =
                currentContest === undefined
                    ? undefined
                    : optionalYukicoderContestId(contestSource);
            const scopeLabel =
                currentContest === undefined
                    ? optionalYukicoderProblemLabel(metadata.url)
                    : contestId;
            const cachedTitles = await readProblemTitles(platform, cacheOptions(options));
            const labelContestSource =
                contestSource ??
                metadata.contestUrl ??
                records.find((record) => record.contestUrl !== undefined)?.contestUrl;
            const labelContestId = optionalYukicoderContestId(labelContestSource);
            const cachedContest =
                labelContestId === undefined
                    ? undefined
                    : await readCachedContest(
                          { platform: "yukicoder", id: labelContestId },
                          cacheOptions(options),
                      );
            const contestTitles = titlesFromContest(cachedContest);
            let scopeName: string | undefined;
            if (scope === "contest" && contestId !== undefined) {
                scopeName = contestDisplayName(metadata, contestId, contestId, cachedContest);
            }
            if (records.length === 0) {
                if (scope === "problem") {
                    scopeName = recordedProblemName(metadata, {
                        ...cachedTitles,
                        ...contestTitles,
                    });
                }
                return {
                    platform,
                    scope,
                    scopeLabel,
                    ...withNames(scopeName, undefined, undefined),
                    submissions: [],
                };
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
            const titleUrls = new Set<string>();
            for (const outcome of results) {
                if (outcome.problemUrl !== undefined) {
                    titleUrls.add(outcome.problemUrl);
                }
            }
            if (scope === "problem") {
                titleUrls.add(metadata.url);
            }
            const discovered: Record<string, string> = { ...contestTitles };
            if (apiKey !== undefined) {
                const missing = [...titleUrls].filter(
                    (url) =>
                        problemTitleFromMap(cachedTitles, url) === undefined &&
                        problemTitleFromMap(contestTitles, url) === undefined,
                );
                const fetched = await Promise.all(
                    missing.map(async (url) => {
                        try {
                            const summary = await client.getProblemSummary(url, apiKey);
                            return summary.title === undefined
                                ? undefined
                                : ([url, summary.title] as const);
                        } catch {
                            return undefined;
                        }
                    }),
                );
                for (const entry of fetched) {
                    if (entry !== undefined) {
                        discovered[entry[0]] = entry[1];
                    }
                }
            }
            const problemTitles = await resolveProblemTitles(platform, discovered, options);
            const languageLabels = await resolveLanguageLabels(
                platform,
                results.map((outcome) => outcome.submission.language),
                {
                    ...cacheOptions(options),
                    allowNetwork: apiKey !== undefined,
                },
            );
            if (scope === "problem") {
                scopeName = recordedProblemName(metadata, problemTitles);
            }
            return {
                platform,
                scope,
                scopeLabel,
                ...withNames(scopeName, problemTitles, languageLabels),
                submissions: results,
            };
        }
    }
}
