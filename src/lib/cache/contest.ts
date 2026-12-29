import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { ContestInfo, ContestProblem, ContestRoute } from "@neoj/api/contest";
import { consola } from "consola";
import envPaths from "env-paths";

/** A contest's problem list rarely changes, so reuse a fetched copy for a day. */
export const CONTEST_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

const CACHE_DIRECTORY_NAME = "contests";
const CACHE_VERSION = 1;
const CACHE_FILE_MODE = 0o600;

interface CachedContest {
    version: number;
    fetchedAt: number;
    contest: ContestInfo;
}

export interface ContestCacheOptions {
    /** The base cache directory; defaults to the OS cache directory for neoj. */
    cacheDirectory?: string;
    /** How long a cached contest list stays fresh; defaults to 24 hours. */
    ttlMs?: number;
    /** The current time in milliseconds, mainly for tests. */
    now?: () => number;
    /** Fetch the contest again even when a fresh cached list exists. */
    refresh?: boolean;
    /** Receives non-fatal cache warnings. */
    onWarning?: (message: string) => void;
}

export interface ContestCacheReadOptions {
    /** The base cache directory; defaults to the OS cache directory for neoj. */
    cacheDirectory?: string;
}

/**
 * Encode a contest ID as a file name.
 *
 * Dots are escaped so an ID such as ".." cannot leave the platform directory,
 * and the prefix keeps Windows device names such as "con" from being used.
 */
function encodeContestId(id: string): string {
    return `contest-${encodeURIComponent(id).replaceAll(".", "%2E")}`;
}

/** The cache file used for one contest's problem list. */
export function contestCachePath(
    route: Pick<ContestRoute, "platform" | "id">,
    cacheDirectory = envPaths("neoj").cache,
): string {
    return join(
        cacheDirectory,
        CACHE_DIRECTORY_NAME,
        route.platform,
        `${encodeContestId(route.id)}.json`,
    );
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseContestProblem(value: unknown): ContestProblem | undefined {
    if (!isRecord(value)) {
        return undefined;
    }

    const { label, title, url } = value;
    if (
        typeof label !== "string" ||
        label.length === 0 ||
        typeof title !== "string" ||
        typeof url !== "string" ||
        url.length === 0
    ) {
        return undefined;
    }

    return { label, title, url };
}

function parseContestInfo(value: unknown): ContestInfo | undefined {
    if (!isRecord(value)) {
        return undefined;
    }

    const { url, name, problems } = value;
    if (typeof url !== "string" || url.length === 0) {
        return undefined;
    }
    if (name !== undefined && (typeof name !== "string" || name.length === 0)) {
        return undefined;
    }
    if (!Array.isArray(problems) || problems.length === 0) {
        return undefined;
    }

    const parsedProblems: ContestProblem[] = [];
    for (const item of problems) {
        const parsed = parseContestProblem(item);
        if (parsed === undefined) {
            return undefined;
        }
        parsedProblems.push(parsed);
    }

    return {
        url,
        ...(name === undefined ? {} : { name }),
        problems: parsedProblems,
    };
}

async function readCache(path: string): Promise<CachedContest | undefined> {
    try {
        const file = Bun.file(path);
        if (!(await file.exists())) {
            return undefined;
        }

        const parsed: unknown = JSON.parse(await file.text());
        if (
            !isRecord(parsed) ||
            parsed.version !== CACHE_VERSION ||
            typeof parsed.fetchedAt !== "number" ||
            !Number.isFinite(parsed.fetchedAt)
        ) {
            return undefined;
        }

        const contest = parseContestInfo(parsed.contest);
        if (contest === undefined) {
            return undefined;
        }

        return { version: CACHE_VERSION, fetchedAt: parsed.fetchedAt, contest };
    } catch {
        // A missing, unreadable, or corrupt cache is treated as a cache miss.
        return undefined;
    }
}

async function writeCache(path: string, payload: CachedContest): Promise<void> {
    await mkdir(dirname(path), { recursive: true });

    // A temporary file in the same directory keeps an interrupted write from
    // truncating the previous contest list.
    const temporaryPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
    try {
        await writeFile(temporaryPath, `${JSON.stringify(payload)}\n`, {
            mode: CACHE_FILE_MODE,
        });
        await rename(temporaryPath, path);
    } finally {
        await rm(temporaryPath, { force: true }).catch(() => undefined);
    }
}

function isFresh(fetchedAt: number, now: number, ttlMs: number): boolean {
    // A timestamp far in the future usually means a corrupt file or a clock
    // change; refresh it instead of trusting it until the clock catches up.
    if (!Number.isFinite(fetchedAt) || fetchedAt > now + 60_000) {
        return false;
    }

    return now - fetchedAt < ttlMs;
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

export type FetchContest = (route: ContestRoute) => Promise<ContestInfo>;

/**
 * Read a cached contest without checking its age or fetching a fresh copy.
 *
 * Used by commands that must not contact a platform just to display a cached
 * name, such as yukicoder result headers.
 */
export async function readCachedContest(
    route: Pick<ContestRoute, "platform" | "id">,
    options: ContestCacheReadOptions = {},
): Promise<ContestInfo | undefined> {
    const cached = await readCache(contestCachePath(route, options.cacheDirectory));
    return cached?.contest;
}

/**
 * Load a contest's problem list, using the OS cache when possible.
 *
 * A fresh cache avoids the network request unless `refresh` is set. A stale
 * cache is still returned when the fetch fails, so a network problem degrades
 * to a dated list instead of blocking the contest. An empty list is never
 * cached, so a contest that has just started or had a task added is visible on
 * the next run.
 */
export async function loadContestProblems(
    route: ContestRoute,
    fetchContest: FetchContest,
    options: ContestCacheOptions = {},
): Promise<ContestInfo> {
    const now = options.now ?? Date.now;
    const ttlMs = options.ttlMs ?? CONTEST_CACHE_TTL_MS;
    const cachePath = contestCachePath(route, options.cacheDirectory);
    const warn = options.onWarning ?? ((message: string) => consola.warn(message));
    const cached = await readCache(cachePath);
    if (
        cached !== undefined &&
        options.refresh !== true &&
        isFresh(cached.fetchedAt, now(), ttlMs)
    ) {
        return cached.contest;
    }

    let contest: ContestInfo;
    try {
        contest = await fetchContest(route);
    } catch (error) {
        if (cached !== undefined) {
            warn(
                `Could not refresh the contest problem list for "${route.url}"; using cached data from ${new Date(cached.fetchedAt).toISOString()}. ${errorMessage(error)}`,
            );
            return cached.contest;
        }
        throw error;
    }

    if (contest.problems.length > 0) {
        try {
            await writeCache(cachePath, {
                version: CACHE_VERSION,
                fetchedAt: now(),
                contest,
            });
        } catch (error) {
            warn(
                `Could not cache the contest problem list for "${route.url}". ${errorMessage(error)}`,
            );
        }
    }

    return contest;
}
