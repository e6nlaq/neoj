import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { join, resolve } from "node:path";

import { parseContestUrl } from "@neoj/api/contest";
import type { ProblemKey } from "@neoj/api/problem";
import { deriveProblemKey } from "@neoj/api/problem-key";

import { hasErrorCode } from "@/lib/util/errors";

/** The error shown by commands that need the problem recorded by `neoj download`. */
export const noRecordedProblemMessage =
    'No problem URL is recorded. Run "neoj download <url>" first, or "neoj download blank" to start without a problem.';

/** The platform name recorded for a blank workspace such as `blank/scratch`. */
export const blankPlatformName = "blank";

/**
 * The id recorded by a plain `neoj download blank`.
 *
 * Recording a key for plain `blank` keeps the workspace distinguishable from a
 * project that has no recorded problem at all. The key needs a non-empty slug,
 * so the reserved `default` id stands in for "no id was given"; it is not a
 * stash id users can select by hand.
 */
export const blankWorkspaceDefaultId = "default";

export interface ProblemMetadata {
    /** The problem URL. Omitted for a blank workspace. */
    url?: string;
    /**
     * The problem key recorded at download time, for platforms whose URL does
     * not map to a key synchronously (ShareOJ contest problem URLs), and for
     * blank workspaces. Omitted when the key can be derived from `url` offline.
     */
    key?: ProblemKey;
    /**
     * The problem title recorded at download time, without the platform
     * suffix a page title carries (such as " - yukicoder").
     */
    title?: string;
    /**
     * The contest the problem was chosen from with `neoj contest`. Direct
     * downloads omit it, so `neoj open --contest` derives the URL again.
     */
    contestUrl?: string;
    /** The contest name recorded with `contestUrl` by `neoj contest`. */
    contestName?: string;
    /** Time limit per test case in seconds recorded at download time, when available. */
    timeLimitSeconds?: number;
    /** Memory limit per test case in MiB recorded at download time, when available. */
    memoryLimitMiB?: number;
    contestrange?: { start: string; end: string };
}

function getMetadataDirectory(projectRoot: string): string {
    return join(resolve(projectRoot), ".neoj");
}

/** The same shape the stash layout accepts for a platform and slug segment. */
const KEY_SEGMENT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

/**
 * Strip the suffix a platform page title carries, such as ` - yukicoder`.
 *
 * The title is recorded once at download time so `neoj pwd` shows the same
 * string offline. A title that is only a suffix is kept as it is.
 */
export function normalizeProblemTitle(title: string): string {
    const trimmed = title.trim();
    const stripped = trimmed.replace(/\s+-\s+(?:AtCoder|yukicoder)$/u, "").trim();
    return stripped === "" ? trimmed : stripped;
}

/** Whether a key belongs to a blank workspace rather than a downloaded problem. */
export function isBlankProblemKey(key: ProblemKey | undefined): boolean {
    return key?.platform === blankPlatformName;
}

/**
 * The id of the blank workspace recorded by the project, or `undefined` when
 * the project records no blank workspace (a downloaded problem or nothing).
 */
export function readBlankWorkspaceId(metadata: ProblemMetadata | undefined): string | undefined {
    if (metadata === undefined || !isBlankProblemKey(metadata.key)) {
        return undefined;
    }
    return metadata.key!.slug;
}

/**
 * The error shown by stash commands in a workspace that cannot own a stash.
 *
 * Plain `blank` records `blank/default` so it stays distinguishable from a
 * project that never ran `neoj download`, but it has no problem identity, so no
 * stash can be attached to it.
 */
export const unStashableWorkspaceMessage =
    '"blank/default" is a plain blank workspace and cannot be stashed. Run "neoj download blank/<id>" to start a stashable blank workspace.';

/**
 * Whether a key can own a stash: any downloaded problem, and `blank/<id>`
 * except the plain `blank` workspace (`blank/default`).
 */
export function isStashableProblemKey(key: ProblemKey | undefined): key is ProblemKey {
    if (key === undefined) {
        return false;
    }
    if (!isBlankProblemKey(key)) {
        return true;
    }
    return key.slug !== blankWorkspaceDefaultId;
}

/**
 * Parse `blank/<id>` into the key of a blank workspace.
 *
 * The id becomes a stash directory name, so it must satisfy the same rule as
 * any other stash segment.
 */
export function parseBlankWorkspaceArgument(value: string): ProblemKey {
    const prefix = `${blankPlatformName}/`;
    const slug = value.startsWith(prefix) ? value.slice(prefix.length) : "";
    if (!KEY_SEGMENT_PATTERN.test(slug)) {
        throw new Error(
            `Invalid blank workspace id "${slug}". Use letters, digits, ".", "_", or "-", and start with a letter or digit.`,
        );
    }

    return { platform: blankPlatformName, slug };
}

/** The key recorded for a problem, or one derived from its URL. */
export function getProblemKey(metadata: ProblemMetadata): ProblemKey {
    if (metadata.key !== undefined) {
        return metadata.key;
    }
    if (metadata.url === undefined) {
        throw new Error("Problem metadata has neither a URL nor a key.");
    }

    return deriveProblemKey(metadata.url);
}

/** Why a command that needs a problem URL cannot continue in this workspace. */
export function describeNoProblemUrl(metadata: ProblemMetadata): string {
    const key = metadata.key;
    if (key !== undefined && isBlankProblemKey(key)) {
        return `"${key.platform}/${key.slug}" is a blank workspace with no problem URL. Run "neoj download <url>" to work on a problem.`;
    }

    return noRecordedProblemMessage;
}

async function assertMetadataDirectory(directory: string): Promise<void> {
    const metadataDirectoryStat = await lstat(directory);
    if (metadataDirectoryStat.isSymbolicLink() || !metadataDirectoryStat.isDirectory()) {
        throw new Error(`Metadata directory "${directory}" is not a directory.`);
    }
}

export function parseProblemMetadata(value: unknown, path: string): ProblemMetadata {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new Error(`Problem metadata "${path}" must contain a JSON object.`);
    }

    const {
        url,
        key,
        title,
        contestUrl,
        contestName,
        timeLimitSeconds,
        memoryLimitMiB,
        contestrange,
    } = value as Record<string, unknown>;
    if (url !== undefined && (typeof url !== "string" || url.length === 0)) {
        throw new Error(`Problem metadata "${path}" must contain a problem URL.`);
    }

    let problemKey: ProblemKey | undefined;
    if (key !== undefined) {
        if (typeof key !== "object" || key === null) {
            throw new Error(`Problem metadata "${path}" has an invalid key.`);
        }
        const { platform, slug } = key as Record<string, unknown>;
        // The key becomes a stash path, so reject what the stash layout rejects.
        if (
            typeof platform !== "string" ||
            typeof slug !== "string" ||
            !KEY_SEGMENT_PATTERN.test(platform) ||
            !KEY_SEGMENT_PATTERN.test(slug)
        ) {
            throw new Error(`Problem metadata "${path}" has an invalid key.`);
        }
        problemKey = { platform, slug };
    }

    // Only a blank workspace may omit the URL; every real problem needs one.
    if (url === undefined && !isBlankProblemKey(problemKey)) {
        throw new Error(`Problem metadata "${path}" must contain a problem URL.`);
    }

    let storedTitle: string | undefined;
    if (title !== undefined) {
        if (typeof title !== "string" || title.length === 0) {
            throw new Error(`Problem metadata "${path}" must contain a problem title.`);
        }
        if (url === undefined) {
            throw new Error(
                `Problem metadata "${path}" cannot record a problem title without a problem URL.`,
            );
        }
        storedTitle = title;
    }

    let storedContestUrl: string | undefined;
    if (contestUrl !== undefined) {
        if (typeof contestUrl !== "string" || contestUrl.length === 0) {
            throw new Error(`Problem metadata "${path}" must contain a contest URL.`);
        }
        if (url === undefined) {
            throw new Error(
                `Problem metadata "${path}" cannot record a contest URL without a problem URL.`,
            );
        }
        try {
            storedContestUrl = parseContestUrl(contestUrl).url;
        } catch (error) {
            throw new Error(`Problem metadata "${path}" has an invalid contest URL.`, {
                cause: error,
            });
        }
    }

    let storedContestName: string | undefined;
    if (contestName !== undefined) {
        if (typeof contestName !== "string" || contestName.length === 0) {
            throw new Error(`Problem metadata "${path}" must contain a contest name.`);
        }
        if (storedContestUrl === undefined) {
            throw new Error(
                `Problem metadata "${path}" cannot record a contest name without a contest URL.`,
            );
        }
        storedContestName = contestName;
    }

    let storedTimeLimitSeconds: number | undefined;
    if (timeLimitSeconds !== undefined) {
        if (
            typeof timeLimitSeconds !== "number" ||
            !Number.isFinite(timeLimitSeconds) ||
            timeLimitSeconds <= 0
        ) {
            throw new Error(`Problem metadata "${path}" has an invalid time limit.`);
        }
        if (url === undefined) {
            throw new Error(
                `Problem metadata "${path}" cannot record a time limit without a problem URL.`,
            );
        }
        storedTimeLimitSeconds = timeLimitSeconds;
    }

    let storedMemoryLimitMiB: number | undefined;
    if (memoryLimitMiB !== undefined) {
        if (
            typeof memoryLimitMiB !== "number" ||
            !Number.isFinite(memoryLimitMiB) ||
            memoryLimitMiB <= 0
        ) {
            throw new Error(`Problem metadata "${path}" has an invalid memory limit.`);
        }
        if (url === undefined) {
            throw new Error(
                `Problem metadata "${path}" cannot record a memory limit without a problem URL.`,
            );
        }
        storedMemoryLimitMiB = memoryLimitMiB;
    }

    let range: { start: string; end: string } | undefined;
    if (contestrange !== undefined) {
        if (
            typeof contestrange !== "object" ||
            contestrange === null ||
            Array.isArray(contestrange)
        ) {
            throw new Error(`Problem metadata "${path}" has an invalid contest range.`);
        }

        const { start, end } = contestrange as Record<string, unknown>;
        if (typeof start !== "string" || typeof end !== "string") {
            throw new Error(`Problem metadata "${path}" has an invalid contest range.`);
        }
        if (url === undefined) {
            throw new Error(
                `Problem metadata "${path}" cannot record a contest range without a problem URL.`,
            );
        }
        range = { start, end };
    }

    const metadata: ProblemMetadata = {};
    if (url !== undefined) {
        metadata.url = url;
    }
    if (problemKey !== undefined) {
        metadata.key = problemKey;
    }
    if (storedTitle !== undefined) {
        metadata.title = storedTitle;
    }
    if (storedContestUrl !== undefined) {
        metadata.contestUrl = storedContestUrl;
    }
    if (storedContestName !== undefined) {
        metadata.contestName = storedContestName;
    }
    if (storedTimeLimitSeconds !== undefined) {
        metadata.timeLimitSeconds = storedTimeLimitSeconds;
    }
    if (storedMemoryLimitMiB !== undefined) {
        metadata.memoryLimitMiB = storedMemoryLimitMiB;
    }
    if (range !== undefined) {
        metadata.contestrange = range;
    }

    return metadata;
}

export async function readProblemMetadata(
    projectRoot: string,
): Promise<ProblemMetadata | undefined> {
    const metadataDirectory = getMetadataDirectory(projectRoot);
    try {
        await assertMetadataDirectory(metadataDirectory);
    } catch (error) {
        if (hasErrorCode(error, "ENOENT")) {
            return undefined;
        }
        throw error;
    }

    const metadataPath = join(metadataDirectory, "problem.json");
    let metadataStat;
    try {
        metadataStat = await lstat(metadataPath);
    } catch (error) {
        if (hasErrorCode(error, "ENOENT")) {
            return undefined;
        }
        throw error;
    }

    if (metadataStat.isSymbolicLink() || !metadataStat.isFile()) {
        throw new Error(`Problem metadata path "${metadataPath}" is not a regular file.`);
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(await readFile(metadataPath, "utf8"));
    } catch (error) {
        throw new Error(`Problem metadata "${metadataPath}" is not valid JSON.`, { cause: error });
    }

    return parseProblemMetadata(parsed, metadataPath);
}

export interface ProblemMetadataInput {
    url?: string;
    key?: ProblemKey;
    /** The problem title; the platform suffix is removed before it is stored. */
    title?: string;
    /** The contest URL to record for `neoj contest`; omitted by direct downloads. */
    contestUrl?: string;
    /** The contest name recorded with `contestUrl`. */
    contestName?: string;
    /** Time limit per test case in seconds, when the platform reports one. */
    timeLimitSeconds?: number;
    /** Memory limit per test case in MiB, when the platform reports one. */
    memoryLimitMiB?: number;
    startTime?: Temporal.Instant;
    endTime?: Temporal.Instant;
}

export async function saveProblemMetadata(
    projectRoot: string,
    problem: ProblemMetadataInput,
): Promise<void> {
    if (problem.url === undefined && !isBlankProblemKey(problem.key)) {
        throw new Error("Problem metadata requires a URL or a blank problem key.");
    }
    if (
        problem.url === undefined &&
        (problem.startTime !== undefined || problem.endTime !== undefined)
    ) {
        throw new Error("A blank workspace cannot record a contest range.");
    }

    let title: string | undefined;
    if (problem.title !== undefined) {
        if (problem.url === undefined) {
            throw new Error("A blank workspace cannot record a problem title.");
        }
        const normalized = normalizeProblemTitle(problem.title);
        if (normalized !== "") {
            title = normalized;
        }
    }

    let contestUrl: string | undefined;
    if (problem.contestUrl !== undefined) {
        if (problem.url === undefined) {
            throw new Error("A blank workspace cannot record a contest URL.");
        }
        try {
            contestUrl = parseContestUrl(problem.contestUrl).url;
        } catch (error) {
            throw new Error(`Invalid contest URL "${problem.contestUrl}".`, { cause: error });
        }
    }

    let contestName: string | undefined;
    if (problem.contestName !== undefined) {
        if (contestUrl === undefined) {
            throw new Error("A contest name requires a contest URL.");
        }
        contestName = problem.contestName;
    }

    let timeLimitSeconds: number | undefined;
    if (problem.timeLimitSeconds !== undefined) {
        if (problem.url === undefined) {
            throw new Error("A blank workspace cannot record a time limit.");
        }
        if (!Number.isFinite(problem.timeLimitSeconds) || problem.timeLimitSeconds <= 0) {
            throw new Error(`Invalid time limit "${problem.timeLimitSeconds}".`);
        }
        timeLimitSeconds = problem.timeLimitSeconds;
    }

    let memoryLimitMiB: number | undefined;
    if (problem.memoryLimitMiB !== undefined) {
        if (problem.url === undefined) {
            throw new Error("A blank workspace cannot record a memory limit.");
        }
        if (!Number.isFinite(problem.memoryLimitMiB) || problem.memoryLimitMiB <= 0) {
            throw new Error(`Invalid memory limit "${problem.memoryLimitMiB}".`);
        }
        memoryLimitMiB = problem.memoryLimitMiB;
    }

    const metadataDirectory = getMetadataDirectory(projectRoot);

    try {
        await mkdir(metadataDirectory);
    } catch (error) {
        if (!hasErrorCode(error, "EEXIST")) {
            throw error;
        }
    }

    await assertMetadataDirectory(metadataDirectory);

    const metadataPath = join(metadataDirectory, "problem.json");
    try {
        const metadataStat = await lstat(metadataPath);
        if (metadataStat.isSymbolicLink() || !metadataStat.isFile()) {
            throw new Error(`Problem metadata path "${metadataPath}" is not a regular file.`);
        }
    } catch (error) {
        if (!hasErrorCode(error, "ENOENT")) {
            throw error;
        }
    }

    const temporaryPath = join(metadataDirectory, `.problem-${randomUUID()}.tmp`);
    const metadata: ProblemMetadata = {};
    if (problem.url !== undefined) {
        metadata.url = problem.url;
    }
    if (problem.key !== undefined) {
        metadata.key = problem.key;
    }
    if (title !== undefined) {
        metadata.title = title;
    }
    if (contestUrl !== undefined) {
        metadata.contestUrl = contestUrl;
    }
    if (contestName !== undefined) {
        metadata.contestName = contestName;
    }
    if (timeLimitSeconds !== undefined) {
        metadata.timeLimitSeconds = timeLimitSeconds;
    }
    if (memoryLimitMiB !== undefined) {
        metadata.memoryLimitMiB = memoryLimitMiB;
    }
    if ((problem.startTime === undefined) !== (problem.endTime === undefined)) {
        throw new Error("Problem contest range requires both a start and an end time.");
    }
    if (problem.startTime !== undefined && problem.endTime !== undefined) {
        metadata.contestrange = {
            start: problem.startTime.toString(),
            end: problem.endTime.toString(),
        };
    }

    let temporaryFileCreated = false;
    try {
        const temporaryFile = await open(temporaryPath, "wx");
        temporaryFileCreated = true;
        try {
            await temporaryFile.writeFile(`${JSON.stringify(metadata, null, 2)}\n`, "utf8");
        } finally {
            await temporaryFile.close();
        }
        await rename(temporaryPath, metadataPath);
    } finally {
        if (temporaryFileCreated) {
            await rm(temporaryPath, { force: true });
        }
    }
}
