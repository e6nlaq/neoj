import { Command } from "@commander-js/extra-typings";
import { deriveProblemKey } from "@neoj/api";
import type { Problem, ProblemKey, ProblemSample } from "@neoj/api/problem";
import { consola } from "consola";

import { findProblemSource } from "@/feature/problem-sources";
import { loadConfig, type Config } from "@/lib/project/config";
import {
    blankPlatformName,
    blankWorkspaceDefaultId,
    getProblemKey,
    isStashableProblemKey,
    normalizeProblemTitle,
    parseBlankWorkspaceArgument,
    readProblemMetadata,
    saveProblemMetadata,
    type ProblemMetadata,
} from "@/lib/project/problem-metadata";
import { requireInitializedProject } from "@/lib/project/project";
import { resolveProjectDirectories } from "@/lib/project/project-path";
import {
    applyStash,
    DEFAULT_STASH_NAME,
    EmptyStashError,
    formatStashExpiredMessage,
    formatStashId,
    getStashSnapshotRoots,
    lookupStash,
    saveStash,
} from "@/lib/project/stash";
import { applyProjectTemplate } from "@/lib/project/template-apply";
import {
    clearTestcaseDirectory,
    fetchSamples,
    writeSamples,
    type DownloadedSamples,
} from "@/lib/project/testcase";
import { createAnsiStyles, supportsColor, type AnsiStyles } from "@/lib/util/ansi";
import { snapshotDirectories } from "@/lib/util/directory-snapshot";
import type { ProgressStream } from "@/lib/util/progress";
import { withSpinner } from "@/lib/util/spinner";

export { getProblemWithLoginHint } from "@/feature/problem-sources";

/** Split a sample into display lines, dropping a trailing newline and CRLF. */
function sampleContentLines(content: string): string[] {
    const normalized = content.replace(/\r\n/gu, "\n").replace(/\n+$/u, "");
    return normalized === "" ? [] : normalized.split("\n");
}

export function formatSamples(
    samples: readonly ProblemSample[],
    folder: string,
    filenamePattern: string,
    styles: AnsiStyles,
): string[] {
    const relativeFolder = folder.split(/[\\/]/u).join("/");
    const gutter = styles.dim("│");

    return samples.map((sample, index) => {
        const number = index + 1;
        const fileBase = filenamePattern.replace("{}", String(number));
        const lines = [styles.bold(`Sample ${number}`)];

        for (const [label, content, path] of [
            ["Input", sample.input, `${relativeFolder}/${fileBase}.in`],
            ["Output", sample.output, `${relativeFolder}/${fileBase}.out`],
        ] as const) {
            lines.push(`  ${label.padEnd(6)}  ${styles.dim(path)}`);
            for (const raw of sampleContentLines(content)) {
                const text = raw.trimEnd();
                lines.push(text === "" ? `  ${gutter}` : `  ${gutter} ${text}`);
            }
        }

        return lines.join("\n");
    });
}

function formatKey(key: { platform: string; slug: string }): string {
    return `${key.platform}/${key.slug}`;
}

/** The argument that starts an empty workspace instead of downloading a problem. */
export const blankProblemArgument = blankPlatformName;

async function resolveConfiguredDirectories(
    projectRoot: string,
    config: Config,
): Promise<Map<string, string>> {
    return await resolveProjectDirectories(projectRoot, [
        { folder: config.testcase.folder, name: "testcase.folder" },
        ...(config.source.folder === undefined
            ? []
            : [{ folder: config.source.folder, name: "source.folder" }]),
        ...(config.template.folder === undefined
            ? []
            : [{ folder: config.template.folder, name: "template.folder" }]),
    ]);
}

async function stashWorkingFiles(
    projectRoot: string,
    config: Config,
    previous: ProblemMetadata,
    previousKey: ProblemKey,
): Promise<void> {
    try {
        const saved = await saveStash(
            projectRoot,
            config,
            { url: previous.url, key: previousKey },
            { force: true },
        );
        consola.info(
            `Stashed the working files for "${formatKey(previousKey)}" (${saved.fileCount} file(s)).`,
        );
    } catch (error) {
        if (!(error instanceof EmptyStashError)) {
            throw error;
        }
        consola.info("Skipped the automatic stash: there was nothing to stash.");
    }
}

async function applyConfiguredTemplate(projectRoot: string, config: Config): Promise<void> {
    const templateFolder = config.template.folder;
    const sourcePath = config.source.folder;
    if (templateFolder === undefined || sourcePath === undefined) {
        throw new Error(
            "Configuration requires source.folder and template.folder when template.enable is true.",
        );
    }
    await applyProjectTemplate(
        projectRoot,
        templateFolder,
        sourcePath,
        config.template.mode,
        config.template.exclude,
    );
}

export interface DownloadProblemOptions {
    /** Where the download spinner draws; defaults to standard error. */
    stderr?: ProgressStream;
    /**
     * The contest the problem was chosen from with `neoj contest`. Direct
     * downloads omit it, which clears any previously recorded contest URL.
     */
    contestUrl?: string;
    /** The contest name recorded with `contestUrl`; omitted when unknown. */
    contestName?: string;
    /**
     * Problem page HTML already loaded in a browser. HTML-based platforms
     * parse it instead of making another HTTP request; API-based platforms
     * still fetch from their API.
     */
    problemHtml?: string;
    /** Project directory to modify; defaults to the current initialized project. */
    projectRoot?: string;
}

/** Format the problem's time and memory limits for display, or undefined when neither is known. */
export function formatProblemLimits(
    problem: Pick<Problem, "timeLimitSeconds" | "memoryLimitMiB">,
): string | undefined {
    const parts: string[] = [];
    if (problem.timeLimitSeconds !== undefined) {
        parts.push(`TL ${String(problem.timeLimitSeconds)}s`);
    }
    if (problem.memoryLimitMiB !== undefined) {
        parts.push(`ML ${String(problem.memoryLimitMiB)} MiB`);
    }
    return parts.length === 0 ? undefined : parts.join(" / ");
}

/** Format the completion message shown after a download, including the problem name. */
export function formatDownloadSummary(
    title: string,
    count: number,
    directory: string,
    limits?: string,
): string {
    const details = [`${count} sample(s)`, ...(limits === undefined ? [] : [limits])].join(", ");
    return `Downloaded "${normalizeProblemTitle(title)}" (${details}) to "${directory}".`;
}

/** Format the message shown when a problem has no samples. */
export function formatNoSamplesSummary(title: string, directory: string, limits?: string): string {
    const limitsSuffix = limits === undefined ? "" : ` (${limits})`;
    return `No samples found for "${normalizeProblemTitle(title)}"${limitsSuffix}. Recreated "${directory}" as an empty directory.`;
}

/** The problem written by `downloadProblem`, for callers that display it. */
export interface DownloadProblemResult {
    key: ProblemKey;
    title: string;
    count: number;
    directory: string;
}

export async function downloadProblem(
    url: string,
    options: DownloadProblemOptions = {},
): Promise<DownloadProblemResult | undefined> {
    if (url === blankProblemArgument) {
        await createBlankWorkspace(
            parseBlankWorkspaceArgument(`${blankPlatformName}/${blankWorkspaceDefaultId}`),
        );
        return;
    }
    if (url.startsWith(`${blankPlatformName}/`)) {
        await createBlankWorkspace(parseBlankWorkspaceArgument(url));
        return;
    }

    const stderr = options.stderr ?? process.stderr;
    const source = findProblemSource(url);
    const projectRoot = options.projectRoot ?? (await requireInitializedProject(process.cwd()));
    const config = await loadConfig(projectRoot);

    // Reject unsafe or overlapping destinations before the network request or
    // any file replacement.
    const projectDirectories = await resolveConfiguredDirectories(projectRoot, config);

    const previous = await readProblemMetadata(projectRoot);
    const problemHtml = options.problemHtml;
    const fetched = await withSpinner(
        {
            text:
                problemHtml === undefined
                    ? `Downloading the problem from ${source.displayName}…`
                    : `Importing the problem from ${source.displayName}…`,
            stream: stderr,
        },
        () =>
            fetchSamples(
                url,
                projectRoot,
                config.testcase,
                {
                    getProblem: async (problemUrl) => {
                        if (problemHtml !== undefined && source.parseProblemHtml !== undefined) {
                            return source.parseProblemHtml(problemUrl, problemHtml);
                        }
                        return source.fetchProblem(problemUrl);
                    },
                },
                config.source.folder,
            ),
    );

    const currentKey = fetched.problem.key ?? deriveProblemKey(fetched.problem.url);
    const previousKey = previous === undefined ? undefined : getProblemKey(previous);
    const problemChanged =
        previousKey === undefined ||
        previousKey.platform !== currentKey.platform ||
        previousKey.slug !== currentKey.slug;

    if (
        config.stash.auto_stash &&
        problemChanged &&
        previous !== undefined &&
        isStashableProblemKey(previousKey)
    ) {
        await stashWorkingFiles(projectRoot, config, previous, previousKey);
    }

    const sourceDirectory = projectDirectories.get("source.folder");
    const snapshot = await snapshotDirectories([
        { path: fetched.directory, name: "testcase.folder" },
        ...(sourceDirectory !== undefined && (config.template.enable || config.stash.auto_apply)
            ? [{ path: sourceDirectory, name: "source.folder" }]
            : []),
        ...(config.stash.auto_apply
            ? (await getStashSnapshotRoots(projectRoot, config.stash.include)).map((path) => ({
                  path,
                  name: "stash.include",
              }))
            : []),
    ]);

    let result: DownloadedSamples;
    try {
        result = await writeSamples(fetched.directory, fetched.problem, config.testcase);

        if (config.template.enable) {
            await applyConfiguredTemplate(projectRoot, config);
            if (!problemChanged) {
                consola.warn(
                    `Re-applied the template to "${config.source.folder}" (mode: ${config.template.mode}) because the same problem was downloaded again; working files in "source.folder" may have been overwritten or removed.`,
                );
            }
        }

        if (config.stash.auto_apply && problemChanged) {
            const lookup = await lookupStash(projectRoot, currentKey, {
                expireDays: config.stash.expire_days,
            });
            if (lookup.expired !== undefined) {
                consola.warn(
                    formatStashExpiredMessage(
                        currentKey,
                        lookup.expiredName ?? DEFAULT_STASH_NAME,
                        lookup.expired,
                    ),
                );
            }
            if (lookup.entry !== undefined) {
                const applied = await applyStash(projectRoot, config, currentKey, {
                    expireDays: config.stash.expire_days,
                });
                for (const warning of applied.warnings) {
                    consola.warn(warning);
                }
                consola.info(
                    `Applied the stash for "${formatStashId(currentKey, applied.name)}" (${applied.written} file(s) written, ${applied.removed} removed).`,
                );
            }
        }

        // Save the metadata only after every file operation succeeded, so a
        // failure cannot leave new samples paired with the previous problem.
        await saveProblemMetadata(projectRoot, {
            ...result.problem,
            ...(options.contestUrl === undefined ? {} : { contestUrl: options.contestUrl }),
            ...(options.contestName === undefined ? {} : { contestName: options.contestName }),
        });
    } catch (error) {
        try {
            await snapshot.restore();
        } catch (restoreError) {
            throw new AggregateError(
                [error, restoreError],
                "The download failed and the previous files could not be restored.",
            );
        }
        throw error;
    } finally {
        await snapshot.dispose();
    }

    const summary: DownloadProblemResult = {
        key: currentKey,
        title: result.problem.title,
        count: result.count,
        directory: result.directory,
    };
    const limits = formatProblemLimits(result.problem);
    if (result.count === 0) {
        consola.info(formatNoSamplesSummary(result.problem.title, result.directory, limits));
        return summary;
    }

    if (config.download.show_sample) {
        const blocks = formatSamples(
            result.samples,
            config.testcase.folder,
            config.testcase.filename,
            createAnsiStyles(supportsColor(process.stdout)),
        );
        consola.log(`\n${blocks.join("\n\n")}\n`);
    }

    consola.success(
        formatDownloadSummary(result.problem.title, result.count, result.directory, limits),
    );
    return summary;
}

/**
 * Start an empty workspace: clear the test-case directory, apply the template,
 * and record the workspace so it can own a stash.
 *
 * `key` is the blank workspace key (`blank/<id>`), or `blank/default` for a
 * plain `blank`. The key is always recorded, so the workspace stays
 * distinguishable from a project that never ran `neoj download`, and it
 * participates in `stash.auto_stash` and `stash.auto_apply` like a downloaded
 * problem.
 */
export async function createBlankWorkspace(key: ProblemKey): Promise<void> {
    const projectRoot = await requireInitializedProject(process.cwd());
    const config = await loadConfig();

    // Reject unsafe or overlapping destinations before any file replacement.
    const projectDirectories = await resolveConfiguredDirectories(projectRoot, config);
    const testcaseDirectory = projectDirectories.get("testcase.folder");
    if (testcaseDirectory === undefined) {
        throw new Error("testcase.folder is not configured.");
    }

    const previous = await readProblemMetadata(projectRoot);
    const previousKey = previous === undefined ? undefined : getProblemKey(previous);
    const problemChanged =
        previousKey === undefined ||
        previousKey.platform !== key.platform ||
        previousKey.slug !== key.slug;

    if (
        config.stash.auto_stash &&
        problemChanged &&
        previous !== undefined &&
        isStashableProblemKey(previousKey)
    ) {
        await stashWorkingFiles(projectRoot, config, previous, previousKey);
    }
    // Plain "blank" records "blank/default", which has no problem identity and
    // therefore cannot own a stash.
    const stashable = isStashableProblemKey(key);

    const sourceDirectory = projectDirectories.get("source.folder");
    const snapshot = await snapshotDirectories([
        { path: testcaseDirectory, name: "testcase.folder" },
        ...(sourceDirectory !== undefined && (config.template.enable || config.stash.auto_apply)
            ? [{ path: sourceDirectory, name: "source.folder" }]
            : []),
        ...(stashable && config.stash.auto_apply
            ? (await getStashSnapshotRoots(projectRoot, config.stash.include)).map((path) => ({
                  path,
                  name: "stash.include",
              }))
            : []),
    ]);

    try {
        await clearTestcaseDirectory(testcaseDirectory);

        if (config.template.enable) {
            await applyConfiguredTemplate(projectRoot, config);
            if (!problemChanged) {
                consola.warn(
                    `Re-applied the template to "${config.source.folder}" (mode: ${config.template.mode}) because the same blank workspace was downloaded again; working files in "source.folder" may have been overwritten or removed.`,
                );
            }
        }

        if (stashable && config.stash.auto_apply && problemChanged) {
            const lookup = await lookupStash(projectRoot, key, {
                expireDays: config.stash.expire_days,
            });
            if (lookup.expired !== undefined) {
                consola.warn(
                    formatStashExpiredMessage(
                        key,
                        lookup.expiredName ?? DEFAULT_STASH_NAME,
                        lookup.expired,
                    ),
                );
            }
            if (lookup.entry !== undefined) {
                const applied = await applyStash(projectRoot, config, key, {
                    expireDays: config.stash.expire_days,
                });
                for (const warning of applied.warnings) {
                    consola.warn(warning);
                }
                consola.info(
                    `Applied the stash for "${formatStashId(key, applied.name)}" (${applied.written} file(s) written, ${applied.removed} removed).`,
                );
            }
        }

        // Record the workspace only after every file operation succeeded, so a
        // failure cannot pair a new workspace with the previous problem.
        await saveProblemMetadata(projectRoot, { key });
    } catch (error) {
        try {
            await snapshot.restore();
        } catch (restoreError) {
            throw new AggregateError(
                [error, restoreError],
                "The blank workspace could not be created and the previous files could not be restored.",
            );
        }
        throw error;
    } finally {
        await snapshot.dispose();
    }

    const label =
        key.slug === blankWorkspaceDefaultId
            ? "a blank workspace"
            : `the blank workspace "${formatKey(key)}"`;
    consola.success(
        `Created ${label}: "${config.testcase.folder}" is empty and no problem URL is recorded.`,
    );
}

export function createDownloadCommand(): Command<[string]> {
    return new Command("download")
        .alias("d")
        .description('Download problem samples, or create an empty workspace with "blank"')
        .argument("<url>", 'Problem URL from a supported platform, or "blank" / "blank/<id>"')
        .action(async (url) => {
            try {
                await downloadProblem(url);
            } catch (error) {
                consola.error(error instanceof Error ? error.message : String(error));
                process.exitCode = 1;
            }
        });
}
