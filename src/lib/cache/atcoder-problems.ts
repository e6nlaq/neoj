import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { AtCoderProblemsProblemResource } from "@neoj/api/atcoder-problems";
import {
    fetchAtCoderProblemsProblems,
    parseAtCoderProblemsProblems,
} from "@neoj/api/atcoder-problems";
import { consola } from "consola";
import envPaths from "env-paths";

/** The catalog changes once a day, so a day-old copy is still useful. */
export const ATCODER_PROBLEMS_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

const CACHE_DIRECTORY_NAME = "atcoder-problems";
const CACHE_FILE_NAME = "problems.json";
const CACHE_VERSION = 1;
const CACHE_FILE_MODE = 0o600;

interface CachedProblems {
    version: number;
    fetchedAt: number;
    problems: readonly AtCoderProblemsProblemResource[];
}

export interface LoadAtCoderProblemsOptions {
    /** The base cache directory; defaults to the OS cache directory for neoj. */
    cacheDirectory?: string;
    /** How long a cached catalog stays fresh; defaults to 24 hours. */
    ttlMs?: number;
    /** The current time in milliseconds, mainly for tests. */
    now?: () => number;
    /** Replaces the network request, mainly for tests. */
    fetchProblems?: () => Promise<readonly AtCoderProblemsProblemResource[]>;
    /** Receives non-fatal cache warnings. */
    onWarning?: (message: string) => void;
}

/** The cache file used for the AtCoder Problems problem catalog. */
export function atCoderProblemsCachePath(cacheDirectory = envPaths("neoj").cache): string {
    return join(cacheDirectory, CACHE_DIRECTORY_NAME, CACHE_FILE_NAME);
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readCache(path: string): Promise<CachedProblems | undefined> {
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

        return {
            version: CACHE_VERSION,
            fetchedAt: parsed.fetchedAt,
            problems: parseAtCoderProblemsProblems(parsed.problems),
        };
    } catch {
        // A missing, unreadable, or corrupt cache is treated as a cache miss.
        return undefined;
    }
}

async function writeCache(path: string, payload: CachedProblems): Promise<void> {
    await mkdir(dirname(path), { recursive: true });

    // A temporary file in the same directory keeps an interrupted write from
    // truncating the previous catalog.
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

/**
 * Load the AtCoder Problems problem catalog, using the OS cache when possible.
 *
 * A fresh cache avoids the download. A stale cache is still returned when the
 * refresh fails, so a network problem degrades to dated data instead of
 * blocking the contest.
 */
export async function loadAtCoderProblemsProblems(
    options: LoadAtCoderProblemsOptions = {},
): Promise<readonly AtCoderProblemsProblemResource[]> {
    const now = options.now ?? Date.now;
    const ttlMs = options.ttlMs ?? ATCODER_PROBLEMS_CACHE_TTL_MS;
    const cachePath = atCoderProblemsCachePath(options.cacheDirectory);
    const warn = options.onWarning ?? ((message: string) => consola.warn(message));
    const cached = await readCache(cachePath);
    if (cached !== undefined && isFresh(cached.fetchedAt, now(), ttlMs)) {
        return cached.problems;
    }

    let problems: readonly AtCoderProblemsProblemResource[];
    try {
        problems = await (options.fetchProblems ?? fetchAtCoderProblemsProblems)();
    } catch (error) {
        if (cached !== undefined) {
            warn(
                `Could not refresh the AtCoder Problems problem list; using cached data from ${new Date(cached.fetchedAt).toISOString()}. ${errorMessage(error)}`,
            );
            return cached.problems;
        }
        throw error;
    }

    try {
        await writeCache(cachePath, {
            version: CACHE_VERSION,
            fetchedAt: now(),
            problems,
        });
    } catch (error) {
        warn(`Could not cache the AtCoder Problems problem list. ${errorMessage(error)}`);
    }

    return problems;
}
