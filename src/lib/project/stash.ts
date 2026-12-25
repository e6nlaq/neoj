import type { Stats } from "node:fs";
import {
    copyFile,
    lstat,
    mkdir,
    mkdtemp,
    readdir,
    readFile,
    rename,
    rm,
    rmdir,
    writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";

import type { ProblemKey } from "@neoj/api/problem";
import * as v from "valibot";

import type { Config } from "@/lib/project/config";
import { isStashableProblemKey, unStashableWorkspaceMessage } from "@/lib/project/problem-metadata";
import { describeReservedSegment, isWithin } from "@/lib/project/project-path";
import { commitStagedDirectory } from "@/lib/util/directory-replace";
import { snapshotDirectories } from "@/lib/util/directory-snapshot";
import { hasErrorCode } from "@/lib/util/errors";
import { assertNoSymbolicLinkAncestors as assertNoSymbolicLinkAncestorsUnder } from "@/lib/util/symlink";
export interface StashMeta {
    /** Omitted for a blank workspace, which has no problem URL. */
    url?: string;
    platform: string;
    slug: string;
    saved_at: string;
    /** Globs, relative to the project root, that produced `file_count`. */
    include: string[];
    file_count: number;
}

export const DEFAULT_STASH_NAME = "default";

export interface StashEntry {
    key: ProblemKey;
    name: string;
    directory: string;
    meta: StashMeta;
    /** True when the entry uses the legacy single-stash layout directly under the problem directory. */
    legacy?: boolean;
}

export interface StashTarget {
    /** Omitted for a blank workspace, which has no problem URL. */
    url?: string;
    key: ProblemKey;
    /** Defaults to "default". */
    name?: string;
}

export interface StashId extends ProblemKey {
    name: string;
}

export interface SaveStashOptions {
    force: boolean;
    now?: Date;
    expireDays?: number;
}

export interface SaveStashResult {
    key: ProblemKey;
    name: string;
    directory: string;
    fileCount: number;
    replacedAt?: string;
}

export interface ApplyStashResult {
    key: ProblemKey;
    name: string;
    savedAt: string;
    written: number;
    removed: number;
    warnings: string[];
}

export class EmptyStashError extends Error {
    constructor() {
        super('There is nothing to stash: "stash.include" matched no files.');
        this.name = "EmptyStashError";
    }
}

export class ExpiredStashError extends Error {
    constructor(key: ProblemKey, name: string, meta: Pick<StashMeta, "saved_at">) {
        super(formatStashExpiredMessage(key, name, meta));
        this.name = "ExpiredStashError";
    }
}

const stashMetaSchema = v.strictObject({
    url: v.optional(v.pipe(v.string(), v.minLength(1))),
    platform: v.pipe(v.string(), v.minLength(1)),
    slug: v.pipe(v.string(), v.minLength(1)),
    saved_at: v.pipe(v.string(), v.minLength(1)),
    include: v.pipe(v.array(v.pipe(v.string(), v.minLength(1))), v.minLength(1)),
    file_count: v.pipe(v.number(), v.integer(), v.minValue(0)),
});

const SLUG_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const STAGING_PREFIX = ".";

export function getStashRoot(projectRoot: string): string {
    return join(resolve(projectRoot), ".neoj", "stash");
}

function formatKey(key: ProblemKey): string {
    return `${key.platform}/${key.slug}`;
}

/** Format "platform/slug" for the default stash and "platform/slug/name" for a named stash. */
export function formatStashId(key: ProblemKey, name: string = DEFAULT_STASH_NAME): string {
    return name === DEFAULT_STASH_NAME ? formatKey(key) : `${formatKey(key)}/${name}`;
}

/**
 * Reject a workspace that cannot own a stash.
 *
 * Plain `blank` (`blank/default`) is the only such workspace: it has no
 * problem identity, so saving, applying, and dropping stashes for it would
 * create an entry that no later download can address.
 */
function assertStashableKey(key: ProblemKey): void {
    if (!isStashableProblemKey(key)) {
        throw new Error(unStashableWorkspaceMessage);
    }
}

export function formatStashExpiredMessage(
    key: ProblemKey,
    name: string,
    meta: Pick<StashMeta, "saved_at">,
): string {
    return `The stash for "${formatStashId(key, name)}" expired (saved ${formatStashTimestamp(meta.saved_at)}) and was removed.`;
}

/** How many days a stash may stay before it is treated as expired. 0 disables expiration. */
export interface StashExpiryOptions {
    expireDays?: number;
    now?: Date;
}

export function isStashExpired(
    meta: Pick<StashMeta, "saved_at">,
    expireDays: number,
    now: Date,
): boolean {
    if (expireDays <= 0) {
        return false;
    }
    const saved = new Date(meta.saved_at);
    if (Number.isNaN(saved.getTime())) {
        return false;
    }
    return now.getTime() - saved.getTime() >= expireDays * 24 * 60 * 60 * 1000;
}

function normalizeSegment(value: string, description: string): string {
    if (!SLUG_PATTERN.test(value)) {
        throw new Error(`Invalid stash ${description} "${value}".`);
    }

    return value;
}

function normalizeStashName(name: string): string {
    const normalized = normalizeSegment(name, "name");
    const reserved = describeReservedSegment(normalized);
    if (reserved !== undefined) {
        throw new Error(`Invalid stash name "${name}": cannot target ${reserved}.`);
    }
    return normalized;
}

function getProblemStashDirectory(projectRoot: string, key: ProblemKey): string {
    return join(
        getStashRoot(projectRoot),
        normalizeSegment(key.platform, "platform"),
        normalizeSegment(key.slug, "name"),
    );
}

function getStashDirectory(projectRoot: string, key: ProblemKey, name: string): string {
    return join(getProblemStashDirectory(projectRoot, key), normalizeStashName(name));
}

/** Parse a stash id like "atcoder/abc300_a" or "atcoder/abc300_a/dp". */
export function parseStashId(id: string): StashId {
    const parts = id.split("/");
    if (parts.length !== 2 && parts.length !== 3) {
        throw new Error(
            `Invalid stash id "${id}". Expected "platform/slug" or "platform/slug/name", e.g. "atcoder/abc300_a" or "atcoder/abc300_a/dp".`,
        );
    }

    return {
        platform: normalizeSegment(parts[0]!, "platform"),
        slug: normalizeSegment(parts[1]!, "name"),
        name: parts.length === 3 ? normalizeStashName(parts[2]!) : DEFAULT_STASH_NAME,
    };
}

export function formatStashTimestamp(savedAt: string): string {
    const date = new Date(savedAt);
    if (Number.isNaN(date.getTime())) {
        return savedAt;
    }

    const pad = (value: number) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

async function lstatOptional(path: string): Promise<Stats | undefined> {
    try {
        return await lstat(path);
    } catch (error) {
        if (hasErrorCode(error, "ENOENT")) {
            return undefined;
        }
        if (hasErrorCode(error, "ENOTDIR")) {
            throw new Error(`"${dirname(path)}" is not a directory.`, { cause: error });
        }
        throw error;
    }
}

async function ensureDirectory(directory: string): Promise<void> {
    try {
        await mkdir(directory);
    } catch (error) {
        if (!hasErrorCode(error, "EEXIST")) {
            throw error;
        }
    }

    const stats = await lstat(directory);
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
        throw new Error(`Stash path "${directory}" is not a directory.`);
    }
}

async function assertRealDirectory(directory: string, description: string): Promise<void> {
    const stats = await lstatOptional(directory);
    if (stats !== undefined && (stats.isSymbolicLink() || !stats.isDirectory())) {
        throw new Error(`${description} "${directory}" is not a directory.`);
    }
}

async function collectFiles(directory: string, name: string): Promise<string[][]> {
    const files: string[][] = [];
    for (const entry of await readdir(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        const stats = await lstat(path);
        if (stats.isSymbolicLink()) {
            throw new Error(`${name} cannot contain symbolic links ("${path}").`);
        }
        if (stats.isDirectory()) {
            for (const child of await collectFiles(path, name)) {
                files.push([entry.name, ...child]);
            }
        } else if (stats.isFile()) {
            files.push([entry.name]);
        } else {
            throw new Error(`${name} contains an unsupported file type ("${path}").`);
        }
    }

    return files;
}

function fileKey(segments: readonly string[]): string {
    return segments.join("/");
}

function compareSegments(left: readonly string[], right: readonly string[]): number {
    const a = fileKey(left);
    const b = fileKey(right);
    if (a === b) {
        return 0;
    }
    return a < b ? -1 : 1;
}

function formatInclude(patterns: readonly string[]): string {
    return `[${patterns.map((pattern) => JSON.stringify(pattern)).join(", ")}]`;
}

/** Validate the globs in `stash.include` and return them unchanged. */
function validateStashInclude(patterns: readonly string[]): string[] {
    if (patterns.length === 0) {
        throw new Error("stash.include must list at least one glob.");
    }

    for (const pattern of patterns) {
        if (pattern.length === 0) {
            throw new Error("stash.include contains an empty glob.");
        }
        if (isAbsolute(pattern)) {
            throw new Error(
                `stash.include pattern "${pattern}" must be relative to the project root.`,
            );
        }
        for (const segment of pattern.split(/[\\/]/u)) {
            if (segment === "..") {
                throw new Error(`stash.include pattern "${pattern}" must stay inside the project.`);
            }
            const reserved = describeReservedSegment(segment);
            if (reserved !== undefined) {
                throw new Error(`stash.include pattern "${pattern}" cannot target ${reserved}.`);
            }
        }
    }

    return [...patterns];
}

function assertStashPath(segments: readonly string[], description: string): void {
    for (const segment of segments) {
        if (segment === "" || segment === "." || segment === "..") {
            throw new Error(`${description} contains an unsafe path ("${fileKey(segments)}").`);
        }
        const reserved = describeReservedSegment(segment);
        if (reserved !== undefined) {
            throw new Error(`${description} cannot contain ${reserved} ("${fileKey(segments)}").`);
        }
    }
}

async function collectIncludedFiles(
    projectRoot: string,
    include: readonly string[],
): Promise<string[][]> {
    const root = resolve(projectRoot);
    const files = new Map<string, string[]>();
    for (const pattern of include) {
        let matches: string[];
        try {
            matches = [...new Bun.Glob(pattern).scanSync({ cwd: root })];
        } catch (error) {
            throw new Error(`stash.include pattern "${pattern}" could not be read.`, {
                cause: error,
            });
        }
        for (const match of matches) {
            const segments = match.split(/[\\/]/u).filter((segment) => segment !== "");
            const path = fileKey(segments);
            if (files.has(path)) {
                continue;
            }
            assertStashPath(segments, "stash.include");
            await assertNoSymbolicLinkAncestorsUnder(join(root, ...segments), {
                root,
                message: (link) =>
                    `stash.include matched a path under the symbolic link "${link}" ("${path}").`,
            });
            const stats = await lstat(join(root, ...segments));
            if (stats.isSymbolicLink()) {
                throw new Error(`stash.include matched a symbolic link ("${path}").`);
            }
            if (!stats.isFile()) {
                throw new Error(`stash.include matched an unsupported file type ("${path}").`);
            }
            files.set(path, segments);
        }
    }

    return [...files.values()].sort(compareSegments);
}

function ancestorDirectories(projectRoot: string, segments: readonly string[]): string[] {
    const directories: string[] = [];
    let directory = resolve(projectRoot);
    for (const segment of segments.slice(0, -1)) {
        directory = join(directory, segment);
        directories.push(directory);
    }
    return directories;
}

/** Reject a symbolic link anywhere on the way to `segments`, so the restore never writes through it. */
async function assertNoSymbolicLinkAncestors(
    projectRoot: string,
    segments: readonly string[],
): Promise<void> {
    await assertNoSymbolicLinkAncestorsUnder(join(resolve(projectRoot), ...segments), {
        root: projectRoot,
        message: (link) =>
            `Cannot restore "${fileKey(segments)}" because "${link}" is a symbolic link.`,
    });
}

async function pruneEmptyDirectories(
    projectRoot: string,
    directories: readonly string[],
): Promise<void> {
    const root = resolve(projectRoot);
    const ordered = [...new Set(directories)].sort((left, right) => right.length - left.length);
    for (const directory of ordered) {
        if (!isWithin(root, directory) || resolve(directory) === root) {
            continue;
        }
        try {
            await rmdir(directory);
        } catch (error) {
            if (
                !hasErrorCode(error, "ENOTEMPTY") &&
                !hasErrorCode(error, "EEXIST") &&
                !hasErrorCode(error, "ENOENT") &&
                !hasErrorCode(error, "EPERM") &&
                !hasErrorCode(error, "ENOTDIR")
            ) {
                throw error;
            }
        }
    }
}

async function readStashMeta(directory: string): Promise<StashMeta | undefined> {
    const metaPath = join(directory, "meta.json");
    const stats = await lstatOptional(metaPath);
    if (stats === undefined) {
        return undefined;
    }
    if (stats.isSymbolicLink() || !stats.isFile()) {
        throw new Error(`Stash metadata "${metaPath}" is not a regular file.`);
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(await readFile(metaPath, "utf8"));
    } catch (error) {
        throw new Error(`Stash metadata "${metaPath}" is not valid JSON.`, { cause: error });
    }

    const result = v.safeParse(stashMetaSchema, parsed);
    if (!result.success) {
        throw new Error(`Stash metadata "${metaPath}" is invalid.`, { cause: result.issues });
    }

    return result.output;
}

async function rmdirIfEmpty(directory: string): Promise<void> {
    try {
        await rmdir(directory);
    } catch (error) {
        if (
            !hasErrorCode(error, "ENOTEMPTY") &&
            !hasErrorCode(error, "EEXIST") &&
            !hasErrorCode(error, "ENOENT") &&
            !hasErrorCode(error, "EPERM")
        ) {
            throw error;
        }
    }
}

async function removeStashEntry(entry: StashEntry): Promise<void> {
    if (entry.legacy) {
        // A legacy stash shares the problem directory, which may also contain
        // named entries; delete only the legacy files and prune empty parents.
        await rm(join(entry.directory, "meta.json"), { force: true });
        await rm(join(entry.directory, "files"), { recursive: true, force: true });
        await rmdirIfEmpty(entry.directory);
        await rmdirIfEmpty(dirname(entry.directory));
        return;
    }

    await rm(entry.directory, { recursive: true });
    const slugDirectory = dirname(entry.directory);
    await rmdirIfEmpty(slugDirectory);
    await rmdirIfEmpty(dirname(slugDirectory));
}

/**
 * Move a legacy stash (`<platform>/<slug>/{meta.json,files}`) into the named
 * layout (`<platform>/<slug>/default/...`) so it can coexist with named stashes.
 */
async function migrateLegacyStash(projectRoot: string, key: ProblemKey): Promise<void> {
    const slugDirectory = getProblemStashDirectory(projectRoot, key);
    const metaPath = join(slugDirectory, "meta.json");
    const metaStats = await lstatOptional(metaPath);
    if (metaStats === undefined || metaStats.isDirectory()) {
        return;
    }

    const defaultDirectory = join(slugDirectory, DEFAULT_STASH_NAME);
    if ((await lstatOptional(defaultDirectory)) !== undefined) {
        throw new Error(
            `Stash directory "${slugDirectory}" contains both a legacy stash and a "${DEFAULT_STASH_NAME}" stash.`,
        );
    }

    const platformDirectory = dirname(slugDirectory);
    const stagingRoot = await mkdtemp(join(platformDirectory, `.${key.slug}-legacy-`));
    const stagedDefault = join(stagingRoot, DEFAULT_STASH_NAME);
    const filesPath = join(slugDirectory, "files");
    let movedMeta = false;
    let movedFiles = false;
    try {
        await mkdir(stagedDefault);
        await rename(metaPath, join(stagedDefault, "meta.json"));
        movedMeta = true;
        if ((await lstatOptional(filesPath)) !== undefined) {
            await rename(filesPath, join(stagedDefault, "files"));
            movedFiles = true;
        }
        await rename(stagedDefault, defaultDirectory);
    } catch (error) {
        try {
            if (movedFiles) {
                await rename(join(stagedDefault, "files"), filesPath);
            }
            if (movedMeta) {
                await rename(join(stagedDefault, "meta.json"), metaPath);
            }
        } catch (rollbackError) {
            throw new AggregateError(
                [error, rollbackError],
                `Failed to migrate the legacy stash in "${slugDirectory}" and could not restore it.`,
            );
        }
        throw error;
    } finally {
        await rm(stagingRoot, { recursive: true, force: true });
    }
}

async function readStashEntryAt(
    directory: string,
    key: ProblemKey,
    name: string,
    legacy: boolean,
): Promise<StashEntry> {
    const stats = await lstat(directory);
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
        throw new Error(`Stash "${directory}" is not a directory.`);
    }

    const meta = await readStashMeta(directory);
    if (meta === undefined) {
        throw new Error(`Stash "${directory}" is missing meta.json.`);
    }
    if (meta.platform !== key.platform || meta.slug !== key.slug) {
        throw new Error(`Stash metadata in "${directory}" does not describe "${formatKey(key)}".`);
    }

    return legacy ? { key, name, directory, meta, legacy } : { key, name, directory, meta };
}

async function readStashEntry(
    projectRoot: string,
    key: ProblemKey,
    name: string,
): Promise<StashEntry | undefined> {
    const stashRoot = getStashRoot(projectRoot);
    const slugDirectory = getProblemStashDirectory(projectRoot, key);
    await assertRealDirectory(stashRoot, "Stash directory");
    await assertRealDirectory(dirname(slugDirectory), "Stash directory");

    const slugStats = await lstatOptional(slugDirectory);
    if (slugStats === undefined) {
        return undefined;
    }
    if (slugStats.isSymbolicLink() || !slugStats.isDirectory()) {
        throw new Error(`Stash "${slugDirectory}" is not a directory.`);
    }

    const legacyMetaStats = await lstatOptional(join(slugDirectory, "meta.json"));
    const hasLegacy = legacyMetaStats !== undefined && !legacyMetaStats.isDirectory();
    if (name === DEFAULT_STASH_NAME && hasLegacy) {
        return readStashEntryAt(slugDirectory, key, name, true);
    }

    const directory = join(slugDirectory, normalizeStashName(name));
    const stats = await lstatOptional(directory);
    if (stats === undefined) {
        if (name === DEFAULT_STASH_NAME && !hasLegacy) {
            const children = await readdir(slugDirectory, { withFileTypes: true });
            const hasNamedEntries = children.some(
                (entry) => entry.isDirectory() && !entry.name.startsWith(STAGING_PREFIX),
            );
            if (!hasNamedEntries) {
                // Preserve the old error for a malformed legacy problem directory.
                throw new Error(`Stash "${slugDirectory}" is missing meta.json.`);
            }
        }
        return undefined;
    }

    return readStashEntryAt(directory, key, name, false);
}

export interface StashLookupOptions extends StashExpiryOptions {
    name?: string;
}

/** Look up a stash, deleting and ignoring it when it is saved more than `expireDays` days ago. */
export async function findStash(
    projectRoot: string,
    key: ProblemKey,
    options?: StashLookupOptions,
): Promise<StashEntry | undefined> {
    const lookup = await lookupStash(projectRoot, key, options);
    return lookup.entry;
}

export interface StashLookupResult {
    entry?: StashEntry;
    /** Present when an expired stash was found and removed instead of returned. */
    expired?: StashMeta;
    /** Name of the expired stash that was removed. */
    expiredName?: string;
}

/** Look up a stash, reporting whether an expired stash was found and removed instead. */
export async function lookupStash(
    projectRoot: string,
    key: ProblemKey,
    options?: StashLookupOptions,
): Promise<StashLookupResult> {
    const name = normalizeStashName(options?.name ?? DEFAULT_STASH_NAME);
    const entry = await readStashEntry(projectRoot, key, name);
    if (entry === undefined) {
        return {};
    }

    const expireDays = options?.expireDays ?? 0;
    const now = options?.now ?? new Date();
    if (isStashExpired(entry.meta, expireDays, now)) {
        await removeStashEntry(entry);
        return { expired: entry.meta, expiredName: entry.name };
    }
    return { entry };
}

interface StashLocation {
    key: ProblemKey;
    name: string;
    directory: string;
    legacy?: boolean;
}

function compareStashLocations(a: StashLocation, b: StashLocation): number {
    const leftKey = formatKey(a.key);
    const rightKey = formatKey(b.key);
    if (leftKey !== rightKey) {
        return leftKey < rightKey ? -1 : 1;
    }
    const leftName = a.name === DEFAULT_STASH_NAME ? "" : a.name;
    const rightName = b.name === DEFAULT_STASH_NAME ? "" : b.name;
    if (leftName === rightName) {
        return 0;
    }
    return leftName < rightName ? -1 : 1;
}

/** Find stash directories without reading their metadata. */
async function listStashLocations(projectRoot: string): Promise<StashLocation[]> {
    const stashRoot = getStashRoot(projectRoot);
    const rootStats = await lstatOptional(stashRoot);
    if (rootStats === undefined) {
        return [];
    }
    if (rootStats.isSymbolicLink() || !rootStats.isDirectory()) {
        throw new Error(`Stash directory "${stashRoot}" is not a directory.`);
    }

    const locations: StashLocation[] = [];
    for (const platformEntry of await readdir(stashRoot, { withFileTypes: true })) {
        if (!platformEntry.isDirectory() || platformEntry.name.startsWith(STAGING_PREFIX)) {
            continue;
        }

        const platformDirectory = join(stashRoot, platformEntry.name);
        const platformStats = await lstat(platformDirectory);
        if (platformStats.isSymbolicLink()) {
            throw new Error(`Stash path "${platformDirectory}" cannot be a symbolic link.`);
        }

        for (const slugEntry of await readdir(platformDirectory, { withFileTypes: true })) {
            if (!slugEntry.isDirectory() || slugEntry.name.startsWith(STAGING_PREFIX)) {
                continue;
            }

            const slugDirectory = join(platformDirectory, slugEntry.name);
            const slugStats = await lstat(slugDirectory);
            if (slugStats.isSymbolicLink()) {
                throw new Error(`Stash path "${slugDirectory}" cannot be a symbolic link.`);
            }
            const key = { platform: platformEntry.name, slug: slugEntry.name };
            if (!isStashableProblemKey(key)) {
                continue;
            }

            const legacyMetaStats = await lstatOptional(join(slugDirectory, "meta.json"));
            if (legacyMetaStats !== undefined && !legacyMetaStats.isDirectory()) {
                locations.push({
                    key,
                    name: DEFAULT_STASH_NAME,
                    directory: slugDirectory,
                    legacy: true,
                });
                continue;
            }

            let hasNamedEntries = false;
            for (const entry of await readdir(slugDirectory, { withFileTypes: true })) {
                if (!entry.isDirectory() || entry.name.startsWith(STAGING_PREFIX)) {
                    continue;
                }
                const entryDirectory = join(slugDirectory, entry.name);
                const entryStats = await lstat(entryDirectory);
                if (entryStats.isSymbolicLink()) {
                    throw new Error(`Stash path "${entryDirectory}" cannot be a symbolic link.`);
                }
                hasNamedEntries = true;
                locations.push({ key, name: entry.name, directory: entryDirectory });
            }
            if (!hasNamedEntries) {
                // An empty problem directory is a malformed legacy stash.
                locations.push({
                    key,
                    name: DEFAULT_STASH_NAME,
                    directory: slugDirectory,
                    legacy: true,
                });
            }
        }
    }

    return locations.sort(compareStashLocations);
}

export async function listStashes(projectRoot: string): Promise<StashEntry[]> {
    const entries: StashEntry[] = [];
    for (const location of await listStashLocations(projectRoot)) {
        const meta = await readStashMeta(location.directory);
        if (meta === undefined) {
            continue;
        }

        entries.push(location.legacy ? { ...location, meta, legacy: true } : { ...location, meta });
    }
    return entries;
}

/** Count stash directories, including ones whose metadata is invalid or missing. */
export async function countStashes(projectRoot: string): Promise<number> {
    return (await listStashLocations(projectRoot)).length;
}

export async function saveStash(
    projectRoot: string,
    config: Config,
    target: StashTarget,
    options: SaveStashOptions,
): Promise<SaveStashResult> {
    const { key } = target;
    const name = normalizeStashName(target.name ?? DEFAULT_STASH_NAME);
    assertStashableKey(key);
    const include = validateStashInclude(config.stash.include);
    const root = resolve(projectRoot);
    const files = await collectIncludedFiles(root, include);
    const fileCount = files.length;

    if (fileCount === 0) {
        throw new EmptyStashError();
    }

    const metadataDirectory = join(root, ".neoj");
    await ensureDirectory(metadataDirectory);
    const stashRoot = getStashRoot(projectRoot);
    await ensureDirectory(stashRoot);
    const platformDirectory = join(stashRoot, normalizeSegment(key.platform, "platform"));
    await ensureDirectory(platformDirectory);

    await migrateLegacyStash(projectRoot, key);
    const slugDirectory = getProblemStashDirectory(projectRoot, key);
    await ensureDirectory(slugDirectory);
    const directory = getStashDirectory(projectRoot, key, name);
    let existingStats = await lstatOptional(directory);
    let replacedAt: string | undefined;
    if (existingStats !== undefined) {
        if (existingStats.isSymbolicLink() || !existingStats.isDirectory()) {
            throw new Error(`Stash "${directory}" is not a directory.`);
        }

        let previousMeta: StashMeta | undefined;
        try {
            previousMeta = await readStashMeta(directory);
        } catch {
            previousMeta = undefined;
        }

        const now = options.now ?? new Date();
        if (
            previousMeta !== undefined &&
            isStashExpired(previousMeta, options.expireDays ?? 0, now)
        ) {
            // An expired stash does not exist anymore: replace it without "--force".
            await rm(directory, { recursive: true });
            existingStats = undefined;
        } else {
            replacedAt = previousMeta?.saved_at;
            if (!options.force) {
                const previous =
                    replacedAt === undefined ? "" : ` (saved ${formatStashTimestamp(replacedAt)})`;
                throw new Error(
                    `A stash for "${formatStashId(key, name)}" already exists${previous}. Re-run with "--force" or set stash.force = true.`,
                );
            }
        }
    }

    const stagingDirectory = await mkdtemp(join(slugDirectory, `.${name}-stash-`));
    try {
        const filesDirectory = join(stagingDirectory, "files");
        for (const segments of files) {
            const destination = join(filesDirectory, ...segments);
            await mkdir(dirname(destination), { recursive: true });
            await copyFile(join(root, ...segments), destination);
        }

        const meta: StashMeta = {
            url: target.url,
            platform: key.platform,
            slug: key.slug,
            saved_at: (options.now ?? new Date()).toISOString(),
            include,
            file_count: fileCount,
        };
        await writeFile(join(stagingDirectory, "meta.json"), `${JSON.stringify(meta, null, 2)}\n`, {
            encoding: "utf8",
            flag: "wx",
        });

        await commitStagedDirectory(stagingDirectory, directory, existingStats !== undefined);
    } finally {
        await rm(stagingDirectory, { recursive: true, force: true });
    }

    return { key, name, directory, fileCount, replacedAt };
}

export async function applyStash(
    projectRoot: string,
    config: Config,
    key: ProblemKey,
    options?: StashLookupOptions,
): Promise<ApplyStashResult> {
    assertStashableKey(key);
    const name = normalizeStashName(options?.name ?? DEFAULT_STASH_NAME);
    const lookup = await lookupStash(projectRoot, key, { ...options, name });
    if (lookup.expired !== undefined) {
        throw new ExpiredStashError(key, lookup.expiredName ?? name, lookup.expired);
    }
    const entry = lookup.entry;
    if (entry === undefined) {
        throw new Error(`No stash found for "${formatStashId(key, name)}".`);
    }

    const include = validateStashInclude(config.stash.include);
    const root = resolve(projectRoot);
    const warnings: string[] = [];
    const savedInclude = [...entry.meta.include].sort();
    if (JSON.stringify(savedInclude) !== JSON.stringify([...include].sort())) {
        warnings.push(
            `The stash was saved with stash.include = ${formatInclude(entry.meta.include)}, but the current setting is ${formatInclude(include)}.`,
        );
    }

    const filesDirectory = join(entry.directory, "files");
    const filesStats = await lstatOptional(filesDirectory);
    if (filesStats === undefined || filesStats.isSymbolicLink() || !filesStats.isDirectory()) {
        throw new Error(`Stash "${entry.directory}" is missing the "files" directory.`);
    }

    const stashFiles = (await collectFiles(filesDirectory, `Stash "${entry.directory}"`)).sort(
        compareSegments,
    );
    for (const segments of stashFiles) {
        assertStashPath(segments, `Stash "${entry.directory}"`);
    }
    const stashPaths = new Set(stashFiles.map((segments) => fileKey(segments)));

    const existingFiles = await collectIncludedFiles(root, include);
    const removedFiles = existingFiles.filter((segments) => !stashPaths.has(fileKey(segments)));

    const topLevelNames = new Set<string>();
    for (const segments of [...stashFiles, ...removedFiles]) {
        topLevelNames.add(segments[0]!);
    }
    const snapshot = await snapshotDirectories(
        [...topLevelNames].map((name) => ({ path: join(root, name), name })),
    );

    let written = 0;
    let removed = 0;
    try {
        const emptiedDirectories: string[] = [];
        for (const segments of removedFiles) {
            await assertNoSymbolicLinkAncestors(root, segments);
            await rm(join(root, ...segments));
            removed += 1;
            emptiedDirectories.push(...ancestorDirectories(root, segments));
        }
        await pruneEmptyDirectories(root, emptiedDirectories);

        for (const segments of stashFiles) {
            await assertNoSymbolicLinkAncestors(root, segments);
            const destination = join(root, ...segments);
            await mkdir(dirname(destination), { recursive: true });
            const destinationStats = await lstatOptional(destination);
            if (
                destinationStats !== undefined &&
                (destinationStats.isSymbolicLink() || !destinationStats.isFile())
            ) {
                throw new Error(
                    `Cannot restore "${fileKey(segments)}" because a directory or symbolic link exists at that path.`,
                );
            }
            await copyFile(join(filesDirectory, ...segments), destination);
            written += 1;
        }
    } catch (error) {
        try {
            await snapshot.restore();
        } catch (restoreError) {
            throw new AggregateError(
                [error, restoreError],
                "Applying the stash failed and the previous files could not be restored.",
            );
        }
        throw error;
    } finally {
        await snapshot.dispose();
    }

    return { key, name: entry.name, savedAt: entry.meta.saved_at, written, removed, warnings };
}

/** Absolute top-level project paths that `stash.include` can write to. */
export async function getStashSnapshotRoots(
    projectRoot: string,
    include: readonly string[],
): Promise<string[]> {
    const root = resolve(projectRoot);
    const names = new Set<string>();
    for (const segments of await collectIncludedFiles(root, validateStashInclude(include))) {
        names.add(segments[0]!);
    }
    for (const pattern of include) {
        const segments = pattern.split(/[\\/]/u);
        const wildcardIndex = segments.findIndex((segment) => segment.includes("*"));
        const literal = wildcardIndex === -1 ? segments : segments.slice(0, wildcardIndex);
        const name = literal[0];
        if (name !== undefined && name !== "" && name !== ".") {
            names.add(name);
        }
    }
    return [...names].map((name) => join(root, name));
}

export async function dropStash(
    projectRoot: string,
    key: ProblemKey,
    name: string = DEFAULT_STASH_NAME,
): Promise<boolean> {
    assertStashableKey(key);
    const normalizedName = normalizeStashName(name);
    const entry = await findStash(projectRoot, key, { name: normalizedName });
    if (entry === undefined) {
        return false;
    }

    await removeStashEntry(entry);
    return true;
}

export async function clearStashes(projectRoot: string): Promise<number> {
    const stashRoot = getStashRoot(projectRoot);
    const locations = await listStashLocations(projectRoot);
    const stats = await lstatOptional(stashRoot);
    if (stats === undefined) {
        return 0;
    }
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
        throw new Error(`Stash directory "${stashRoot}" is not a directory.`);
    }

    await rm(stashRoot, { recursive: true });
    return locations.length;
}

/** Remove every stash saved more than `expireDays` days ago and return how many were removed. */
export async function sweepExpiredStashes(
    projectRoot: string,
    options?: StashExpiryOptions,
): Promise<number> {
    const expireDays = options?.expireDays ?? 0;
    if (expireDays <= 0) {
        return 0;
    }
    const now = options?.now ?? new Date();
    const entries = await listStashes(projectRoot);

    let removed = 0;
    for (const entry of entries) {
        if (!isStashExpired(entry.meta, expireDays, now)) {
            continue;
        }
        await removeStashEntry(entry);
        removed += 1;
    }
    return removed;
}
