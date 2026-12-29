import { MofeClient } from "@neoj/api/mofe";
import { ShareOjClient } from "@neoj/api/shareoj";
import { YukicoderClient } from "@neoj/api/yukicoder";

import {
    formatLanguageName,
    readLanguageNames,
    rememberLanguageNames,
    type CachedLanguageName,
    type NameCacheOptions,
} from "@/lib/cache/names";
import type { TrackedPlatform } from "@/lib/project/submission-record";

export interface LanguageNameResolutionOptions extends NameCacheOptions {
    /** Fetch the platform's language list when an entry is missing. Defaults to true. */
    allowNetwork?: boolean;
}

async function fetchPlatformLanguages(
    platform: TrackedPlatform,
): Promise<Record<string, CachedLanguageName> | undefined> {
    switch (platform) {
        case "mofe": {
            const languages = await new MofeClient().getLanguages();
            return Object.fromEntries(
                languages.map((language) => [
                    language.key,
                    {
                        name: language.name,
                        ...(language.legacy ? { detail: "legacy" } : {}),
                    },
                ]),
            );
        }
        case "shareoj": {
            const status = await new ShareOjClient().getRuntimeStatus();
            if (status.runtimes.length === 0 && status.maintenance) {
                return undefined;
            }
            return Object.fromEntries(
                status.runtimes.map((runtime) => [runtime.id, { name: runtime.label }]),
            );
        }
        case "yukicoder": {
            const languages = await new YukicoderClient().getLanguages();
            return Object.fromEntries(
                languages.map((language) => [
                    language.id,
                    {
                        name: language.name,
                        ...(language.version === undefined || language.version === ""
                            ? {}
                            : { detail: language.version }),
                    },
                ]),
            );
        }
        case "atcoder":
            // AtCoder submissions already report the display name, not an ID.
            return undefined;
    }
}

/**
 * Map raw language values to the same display labels that `neoj languages`
 * prints. Cache hits avoid the network; missing values are fetched once when
 * allowed, and anything unresolved falls back to the raw value in the caller.
 */
export async function resolveLanguageLabels(
    platform: TrackedPlatform,
    rawValues: readonly (string | undefined)[],
    options: LanguageNameResolutionOptions = {},
): Promise<Record<string, string>> {
    const unique = [
        ...new Set(
            rawValues.filter((value): value is string => value !== undefined && value !== ""),
        ),
    ];
    if (unique.length === 0) {
        return {};
    }

    const cached = await readLanguageNames(platform, options);
    const labels: Record<string, string> = {};
    const missing: string[] = [];
    for (const value of unique) {
        const entry = cached[value];
        if (entry === undefined) {
            missing.push(value);
        } else {
            labels[value] = formatLanguageName(entry);
        }
    }
    if (missing.length === 0 || options.allowNetwork === false || platform === "atcoder") {
        return labels;
    }

    let fetched: Record<string, CachedLanguageName> | undefined;
    try {
        fetched = await fetchPlatformLanguages(platform);
    } catch {
        fetched = undefined;
    }
    if (fetched === undefined) {
        return labels;
    }
    await rememberLanguageNames(platform, fetched, options);
    for (const value of missing) {
        const entry = fetched[value];
        if (entry !== undefined) {
            labels[value] = formatLanguageName(entry);
        }
    }
    return labels;
}
