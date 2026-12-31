import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { join, resolve } from "node:path";

import { hasErrorCode } from "@/lib/util/errors";

/** Platforms whose submissions `neoj result` can follow. */
export const trackedSubmissionPlatforms = ["atcoder", "mofe", "shareoj", "yukicoder"] as const;

export type TrackedPlatform = (typeof trackedSubmissionPlatforms)[number];

export function isTrackedPlatform(value: string): value is TrackedPlatform {
    return (trackedSubmissionPlatforms as readonly string[]).includes(value);
}

/** The most recent submission recorded for a platform. */
export interface SubmissionRecord {
    platform: TrackedPlatform;
    /** The platform's submission ID. */
    id: string;
    /** The submission page URL. */
    url: string;
    problemUrl?: string;
    contestUrl?: string;
    /** The submission time as an ISO instant. */
    submittedAt?: string;
    language?: string;
}

interface SubmissionStore {
    version: 1;
    submissions: SubmissionRecord[];
}

/** How many recent submissions are kept per platform. */
export const maxRecordedSubmissionsPerPlatform = 5;

function getRecordPath(projectRoot: string): string {
    return join(resolve(projectRoot), ".neoj", "submissions.json");
}

function getMetadataDirectory(projectRoot: string): string {
    return join(resolve(projectRoot), ".neoj");
}

async function assertMetadataDirectory(directory: string): Promise<void> {
    const stat = await lstat(directory);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw new Error(`Metadata directory "${directory}" is not a directory.`);
    }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseOptionalString(value: unknown, field: string, path: string): string | undefined {
    if (value === undefined) {
        return undefined;
    }
    if (typeof value !== "string" || value.length === 0) {
        throw new Error(`Submission record "${path}" has an invalid ${field}.`);
    }
    return value;
}

function parseSubmissionRecord(value: unknown, path: string): SubmissionRecord {
    if (!isPlainObject(value)) {
        throw new Error(`Submission record "${path}" must contain a JSON object.`);
    }
    const { platform, id, url, problemUrl, contestUrl, submittedAt, language } = value;
    if (typeof platform !== "string" || !isTrackedPlatform(platform)) {
        throw new Error(`Submission record "${path}" has an unsupported platform.`);
    }
    if (typeof id !== "string" || id.trim() === "") {
        throw new Error(`Submission record "${path}" must contain a submission ID.`);
    }
    if (typeof url !== "string" || url.length === 0) {
        throw new Error(`Submission record "${path}" must contain a submission URL.`);
    }

    let normalizedSubmittedAt: string | undefined;
    if (submittedAt !== undefined) {
        if (typeof submittedAt !== "string" || submittedAt.length === 0) {
            throw new Error(`Submission record "${path}" has an invalid submittedAt time.`);
        }
        try {
            normalizedSubmittedAt = Temporal.Instant.from(submittedAt).toString();
        } catch (error) {
            throw new Error(`Submission record "${path}" has an invalid submittedAt time.`, {
                cause: error,
            });
        }
    }

    return {
        platform,
        id: id.trim(),
        url,
        ...(problemUrl === undefined
            ? {}
            : { problemUrl: parseOptionalString(problemUrl, "problem URL", path)! }),
        ...(contestUrl === undefined
            ? {}
            : { contestUrl: parseOptionalString(contestUrl, "contest URL", path)! }),
        ...(normalizedSubmittedAt === undefined ? {} : { submittedAt: normalizedSubmittedAt }),
        ...(language === undefined
            ? {}
            : { language: parseOptionalString(language, "language", path)! }),
    };
}

export function parseSubmissionStore(value: unknown, path: string): SubmissionRecord[] {
    if (!isPlainObject(value)) {
        throw new Error(`Submission records "${path}" must contain a JSON object.`);
    }
    if (value.version !== 1) {
        throw new Error(`Submission records "${path}" have an unsupported version.`);
    }
    if (!Array.isArray(value.submissions)) {
        throw new Error(`Submission records "${path}" must contain a submissions array.`);
    }

    return value.submissions.map((entry, index) =>
        parseSubmissionRecord(entry, `${path}#${index}`),
    );
}

/** Read every recorded submission, newest first. Missing files read as empty. */
export async function readSubmissionRecords(projectRoot: string): Promise<SubmissionRecord[]> {
    const directory = getMetadataDirectory(projectRoot);
    try {
        await assertMetadataDirectory(directory);
    } catch (error) {
        if (hasErrorCode(error, "ENOENT")) {
            return [];
        }
        throw error;
    }

    const path = getRecordPath(projectRoot);
    let stat;
    try {
        stat = await lstat(path);
    } catch (error) {
        if (hasErrorCode(error, "ENOENT")) {
            return [];
        }
        throw error;
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
        throw new Error(`Submission records path "${path}" is not a regular file.`);
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(await readFile(path, "utf8"));
    } catch (error) {
        throw new Error(`Submission records "${path}" are not valid JSON.`, { cause: error });
    }

    return parseSubmissionStore(parsed, path);
}

/**
 * Record a successful submission as the newest entry, keeping at most
 * `maxRecordedSubmissionsPerPlatform` entries per platform.
 *
 * The file is replaced atomically so an interrupted write cannot truncate it.
 */
export async function saveSubmissionRecord(
    projectRoot: string,
    record: SubmissionRecord,
): Promise<void> {
    const path = getRecordPath(projectRoot);
    const validated = parseSubmissionRecord(record, path);
    const existing = await readSubmissionRecords(projectRoot);
    const merged = [
        validated,
        ...existing.filter(
            (entry) => !(entry.platform === validated.platform && entry.id === validated.id),
        ),
    ];

    const kept: SubmissionRecord[] = [];
    const counts = new Map<TrackedPlatform, number>();
    for (const entry of merged) {
        const count = counts.get(entry.platform) ?? 0;
        if (count >= maxRecordedSubmissionsPerPlatform) {
            continue;
        }
        counts.set(entry.platform, count + 1);
        kept.push(entry);
    }

    const directory = getMetadataDirectory(projectRoot);
    try {
        await mkdir(directory);
    } catch (error) {
        if (!hasErrorCode(error, "EEXIST")) {
            throw error;
        }
    }
    await assertMetadataDirectory(directory);

    try {
        const stat = await lstat(path);
        if (stat.isSymbolicLink() || !stat.isFile()) {
            throw new Error(`Submission records path "${path}" is not a regular file.`);
        }
    } catch (error) {
        if (!hasErrorCode(error, "ENOENT")) {
            throw error;
        }
    }

    const store: SubmissionStore = { version: 1, submissions: kept };
    const temporaryPath = join(directory, `.submissions-${randomUUID()}.tmp`);
    let temporaryFileCreated = false;
    try {
        const temporaryFile = await open(temporaryPath, "wx");
        temporaryFileCreated = true;
        try {
            await temporaryFile.writeFile(`${JSON.stringify(store, null, 2)}\n`, "utf8");
        } finally {
            await temporaryFile.close();
        }
        await rename(temporaryPath, path);
    } finally {
        if (temporaryFileCreated) {
            await rm(temporaryPath, { force: true });
        }
    }
}
