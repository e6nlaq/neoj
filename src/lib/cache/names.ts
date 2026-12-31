import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import envPaths from "env-paths";

const CACHE_FILE_NAME = "names.json";
const CACHE_VERSION = 1;
const CACHE_FILE_MODE = 0o600;

/** A language display name cached for one platform language ID. */
export interface CachedLanguageName {
    /** The platform's display name for the language. */
    name: string;
    /** Extra context such as a version or `legacy`, when available. */
    detail?: string;
}

export interface NameCacheOptions {
    /** Base cache directory; defaults to the OS cache directory for neoj. */
    cacheDirectory?: string;
}

interface NameCacheData {
    version: number;
    problems: Record<string, Record<string, string>>;
    languages: Record<string, Record<string, CachedLanguageName>>;
}

function emptyCache(): NameCacheData {
    return { version: CACHE_VERSION, problems: {}, languages: {} };
}

/** Path of the global problem-title and language-name cache. */
export function nameCachePath(cacheDirectory = envPaths("neoj").cache): string {
    return join(cacheDirectory, CACHE_FILE_NAME);
}

/** Normalize a problem URL so equivalent forms share one cache entry. */
export function problemNameKey(value: string): string {
    const trimmed = value.trim();
    try {
        const url = new URL(trimmed);
        if (url.hostname.toLowerCase() === "yukicoder.me") {
            const match = /^\/problems\/(?:no\/)?(\d+)\/?$/u.exec(url.pathname);
            if (match?.[1] !== undefined) {
                return `https://yukicoder.me/problems/no/${match[1]}`;
            }
        }
        return url.href.replace(/\/+$/u, "");
    } catch {
        return trimmed.replace(/\/+$/u, "");
    }
}

/** The user-facing label for a language, matching `neoj languages`. */
export function formatLanguageName(language: CachedLanguageName): string {
    return language.detail === undefined || language.detail === ""
        ? language.name
        : `${language.name} (${language.detail})`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseProblemMap(value: unknown): Record<string, Record<string, string>> {
    const result: Record<string, Record<string, string>> = {};
    if (!isRecord(value)) {
        return result;
    }
    for (const [platform, entries] of Object.entries(value)) {
        if (!isRecord(entries)) {
            continue;
        }
        const titles: Record<string, string> = {};
        for (const [url, title] of Object.entries(entries)) {
            if (typeof title === "string" && title.trim() !== "") {
                titles[problemNameKey(url)] = title.trim();
            }
        }
        if (Object.keys(titles).length > 0) {
            result[platform] = titles;
        }
    }
    return result;
}

function parseLanguageMap(value: unknown): Record<string, Record<string, CachedLanguageName>> {
    const result: Record<string, Record<string, CachedLanguageName>> = {};
    if (!isRecord(value)) {
        return result;
    }
    for (const [platform, entries] of Object.entries(value)) {
        if (!isRecord(entries)) {
            continue;
        }
        const languages: Record<string, CachedLanguageName> = {};
        for (const [id, entry] of Object.entries(entries)) {
            if (id === "" || !isRecord(entry)) {
                continue;
            }
            const name = typeof entry.name === "string" ? entry.name.trim() : "";
            if (name === "") {
                continue;
            }
            const detail = typeof entry.detail === "string" ? entry.detail.trim() : "";
            languages[id] = {
                name,
                ...(detail === "" ? {} : { detail }),
            };
        }
        if (Object.keys(languages).length > 0) {
            result[platform] = languages;
        }
    }
    return result;
}

async function readCache(path: string): Promise<NameCacheData> {
    try {
        const file = Bun.file(path);
        if (!(await file.exists())) {
            return emptyCache();
        }
        const parsed: unknown = JSON.parse(await file.text());
        if (
            !isRecord(parsed) ||
            parsed.version !== CACHE_VERSION ||
            !isRecord(parsed.problems) ||
            !isRecord(parsed.languages)
        ) {
            return emptyCache();
        }
        return {
            version: CACHE_VERSION,
            problems: parseProblemMap(parsed.problems),
            languages: parseLanguageMap(parsed.languages),
        };
    } catch {
        // A missing, unreadable, or corrupt cache is ignored and rebuilt.
        return emptyCache();
    }
}

async function writeCache(path: string, data: NameCacheData): Promise<void> {
    await mkdir(dirname(path), { recursive: true });
    const temporaryPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
    try {
        await writeFile(temporaryPath, `${JSON.stringify(data)}\n`, {
            mode: CACHE_FILE_MODE,
        });
        await rename(temporaryPath, path);
    } finally {
        await rm(temporaryPath, { force: true }).catch(() => undefined);
    }
}

/** Read cached problem titles for a platform, keyed by {@link problemNameKey}. */
export async function readProblemTitles(
    platform: string,
    options: NameCacheOptions = {},
): Promise<Record<string, string>> {
    const cache = await readCache(nameCachePath(options.cacheDirectory));
    return { ...cache.problems[platform] };
}

/** Merge problem titles into the global cache; write failures are ignored. */
export async function rememberProblemTitles(
    platform: string,
    titles: Readonly<Record<string, string>>,
    options: NameCacheOptions = {},
): Promise<void> {
    const entries = Object.entries(titles)
        .map(([url, title]) => [problemNameKey(url), title.trim()] as const)
        .filter(([, title]) => title !== "");
    if (entries.length === 0) {
        return;
    }
    const path = nameCachePath(options.cacheDirectory);
    const cache = await readCache(path);
    const platformTitles = (cache.problems[platform] ??= {});
    let changed = false;
    for (const [key, title] of entries) {
        if (platformTitles[key] !== title) {
            platformTitles[key] = title;
            changed = true;
        }
    }
    if (!changed) {
        return;
    }
    try {
        await writeCache(path, cache);
    } catch {
        // Cache writes are best-effort; the command's main output still succeeds.
    }
}

/** Read cached language display names for a platform, keyed by language ID. */
export async function readLanguageNames(
    platform: string,
    options: NameCacheOptions = {},
): Promise<Record<string, CachedLanguageName>> {
    const cache = await readCache(nameCachePath(options.cacheDirectory));
    return { ...cache.languages[platform] };
}

/** Merge language display names into the global cache; write failures are ignored. */
export async function rememberLanguageNames(
    platform: string,
    languages: Readonly<Record<string, CachedLanguageName>>,
    options: NameCacheOptions = {},
): Promise<void> {
    const entries = Object.entries(languages)
        .map(([id, entry]) => {
            const name = entry.name.trim();
            const detail = entry.detail?.trim() ?? "";
            return [id, { name, ...(detail === "" ? {} : { detail }) }] as const;
        })
        .filter(([id, entry]) => id !== "" && entry.name !== "");
    if (entries.length === 0) {
        return;
    }
    const path = nameCachePath(options.cacheDirectory);
    const cache = await readCache(path);
    const platformLanguages = (cache.languages[platform] ??= {});
    let changed = false;
    for (const [id, entry] of entries) {
        const existing = platformLanguages[id];
        if (existing?.name !== entry.name || existing?.detail !== entry.detail) {
            platformLanguages[id] = entry;
            changed = true;
        }
    }
    if (!changed) {
        return;
    }
    try {
        await writeCache(path, cache);
    } catch {
        // Cache writes are best-effort; the command's main output still succeeds.
    }
}
