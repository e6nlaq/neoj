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
     * The contest the problem was chosen from with `neoj contest`. Direct
     * downloads omit it, so `neoj open --contest` derives the URL again.
     */
    contestUrl?: string;
    contestrange?: { start: string; end: string };
}

function getMetadataDirectory(projectRoot: string): string {
    return join(resolve(projectRoot), ".neoj");
}

/** The same shape the stash layout accepts for a platform and slug segment. */
const KEY_SEGMENT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

/** Whether a key belongs to a blank workspace rather than a downloaded problem. */
export function isBlankProblemKey(key: ProblemKey | undefined): boolean {
    return key?.platform === blankPlatformName;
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

    const { url, key, contestUrl, contestrange } = value as Record<string, unknown>;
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
    if (storedContestUrl !== undefined) {
        metadata.contestUrl = storedContestUrl;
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

/**
 * Remove the recorded problem so the project no longer has a submission URL.
 *
 * A missing metadata directory or file is already the desired state, so both
 * are ignored. Anything else at those paths is rejected instead of deleted.
 */
export async function removeProblemMetadata(projectRoot: string): Promise<void> {
    const metadataDirectory = getMetadataDirectory(projectRoot);
    try {
        await assertMetadataDirectory(metadataDirectory);
    } catch (error) {
        if (hasErrorCode(error, "ENOENT")) {
            return;
        }
        throw error;
    }

    const metadataPath = join(metadataDirectory, "problem.json");
    try {
        const metadataStat = await lstat(metadataPath);
        if (metadataStat.isSymbolicLink() || !metadataStat.isFile()) {
            throw new Error(`Problem metadata path "${metadataPath}" is not a regular file.`);
        }
    } catch (error) {
        if (hasErrorCode(error, "ENOENT")) {
            return;
        }
        throw error;
    }

    await rm(metadataPath);
}

export interface ProblemMetadataInput {
    url?: string;
    key?: ProblemKey;
    /** The contest URL to record for `neoj contest`; omitted by direct downloads. */
    contestUrl?: string;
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
    if (contestUrl !== undefined) {
        metadata.contestUrl = contestUrl;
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
