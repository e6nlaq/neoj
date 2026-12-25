import { Command } from "@commander-js/extra-typings";
import type { ProblemKey } from "@neoj/api/problem";
import { consola } from "consola";

import type { Config } from "@/lib/project/config";
import { loadConfig } from "@/lib/project/config";
import {
    getProblemKey,
    isStashableProblemKey,
    noRecordedProblemMessage,
    readProblemMetadata,
    unStashableWorkspaceMessage,
} from "@/lib/project/problem-metadata";
import { requireInitializedProject } from "@/lib/project/project";
import {
    applyStash,
    clearStashes,
    countStashes,
    DEFAULT_STASH_NAME,
    dropStash,
    formatStashId,
    formatStashTimestamp,
    listStashes,
    parseStashId,
    saveStash,
    sweepExpiredStashes,
    type ApplyStashResult,
    type SaveStashResult,
    type StashEntry,
    type StashId,
} from "@/lib/project/stash";
import { createAnsiStyles, supportsColor } from "@/lib/util/ansi";

interface CurrentProblem {
    projectRoot: string;
    config: Config;
    key: ProblemKey;
    url?: string;
}

export interface ClearProblemStashesResult {
    /** How many stashes were removed. */
    cleared: number;
    /** Whether the user declined the confirmation prompt. */
    cancelled: boolean;
}

export interface ClearProblemStashesDependencies {
    confirm?: (options: { message: string; default: boolean }) => Promise<boolean>;
}

export interface StashListResult {
    entries: StashEntry[];
    current?: ProblemKey;
    /** How many expired stashes the sweep removed before listing. */
    expired: number;
}

export interface PopStashResult {
    applied: ApplyStashResult;
    dropped: boolean;
}

export async function loadCurrentProblem(): Promise<CurrentProblem> {
    const projectRoot = await requireInitializedProject(process.cwd());
    const config = await loadConfig();
    const metadata = await readProblemMetadata(projectRoot);
    if (metadata === undefined) {
        throw new Error(noRecordedProblemMessage);
    }

    const key = getProblemKey(metadata);
    if (!isStashableProblemKey(key)) {
        throw new Error(unStashableWorkspaceMessage);
    }

    return {
        projectRoot,
        config,
        key,
        url: metadata.url,
    };
}

export async function saveCurrentProblemStash(
    force: boolean,
    name?: string,
): Promise<SaveStashResult> {
    const current = await loadCurrentProblem();
    return saveStash(
        current.projectRoot,
        current.config,
        { url: current.url, key: current.key, name },
        {
            force: force || current.config.stash.force,
            expireDays: current.config.stash.expire_days,
        },
    );
}

export async function applyCurrentProblemStash(name?: string): Promise<ApplyStashResult> {
    const current = await loadCurrentProblem();
    return applyStash(current.projectRoot, current.config, current.key, {
        expireDays: current.config.stash.expire_days,
        name,
    });
}

export async function popCurrentProblemStash(name?: string): Promise<PopStashResult> {
    const current = await loadCurrentProblem();
    const applied = await applyStash(current.projectRoot, current.config, current.key, {
        expireDays: current.config.stash.expire_days,
        name,
    });
    const dropped = await dropStash(current.projectRoot, applied.key, applied.name);
    return { applied, dropped };
}

export async function dropCurrentProblemStash(): Promise<StashId> {
    const current = await loadCurrentProblem();
    const id: StashId = { ...current.key, name: DEFAULT_STASH_NAME };
    const dropped = await dropStash(current.projectRoot, current.key);
    if (!dropped) {
        throw new Error(`No stash found for "${formatStashId(current.key)}".`);
    }

    return id;
}

export async function dropProblemStash(id?: string): Promise<StashId> {
    if (id === undefined) {
        return dropCurrentProblemStash();
    }

    const projectRoot = await requireInitializedProject(process.cwd());
    const stashId = parseStashId(id);
    const dropped = await dropStash(projectRoot, stashId, stashId.name);
    if (!dropped) {
        throw new Error(`No stash found for "${formatStashId(stashId, stashId.name)}".`);
    }

    return stashId;
}

async function confirmClear(options: { message: string; default: boolean }): Promise<boolean> {
    const { confirm } = await import("@inquirer/prompts");
    return confirm(options);
}

export async function clearProblemStashes(
    dependencies: ClearProblemStashesDependencies = {},
): Promise<ClearProblemStashesResult> {
    const projectRoot = await requireInitializedProject(process.cwd());
    const count = await countStashes(projectRoot);
    if (count === 0) {
        return { cleared: 0, cancelled: false };
    }
    if (dependencies.confirm === undefined && !process.stdin.isTTY) {
        throw new Error(
            "neoj stash clear needs an interactive terminal to confirm. It permanently deletes every stash and cannot be skipped.",
        );
    }

    const styles = createAnsiStyles(supportsColor(process.stdout));
    consola.warn(
        styles.paint(
            `DANGER: "neoj stash clear" permanently deletes every stash in this project (${count} stash(es)).`,
            { fg: "red", bold: true },
        ),
    );

    const accepted = await (dependencies.confirm ?? confirmClear)({
        message: `${styles.paint(`Permanently delete all ${count} stash(es)?`, { fg: "red", bold: true })} ${styles.dim("This cannot be undone.")}`,
        default: false,
    });
    if (!accepted) {
        return { cleared: 0, cancelled: true };
    }

    return { cleared: await clearStashes(projectRoot), cancelled: false };
}

export async function listProblemStashes(): Promise<StashListResult> {
    const projectRoot = await requireInitializedProject(process.cwd());
    const config = await loadConfig();
    const metadata = await readProblemMetadata(projectRoot);

    let current: ProblemKey | undefined;
    if (metadata !== undefined) {
        try {
            const key = getProblemKey(metadata);
            current = isStashableProblemKey(key) ? key : undefined;
        } catch {
            current = undefined;
        }
    }

    const expired = await sweepExpiredStashes(projectRoot, {
        expireDays: config.stash.expire_days,
    });
    return { entries: await listStashes(projectRoot), current, expired };
}

function reportSave(result: SaveStashResult): void {
    const id = formatStashId(result.key, result.name);
    if (result.replacedAt === undefined) {
        consola.success(`Saved the stash for "${id}" (${result.fileCount} file(s)).`);
        return;
    }

    consola.success(
        `Replaced the stash for "${id}" (${result.fileCount} file(s), previous: ${formatStashTimestamp(result.replacedAt)}).`,
    );
}

function reportApply(result: ApplyStashResult): void {
    for (const warning of result.warnings) {
        consola.warn(warning);
    }
    consola.success(
        `Applied the stash for "${formatStashId(result.key, result.name)}" (${result.written} file(s) written, ${result.removed} removed).`,
    );
}

async function run(action: () => Promise<void>): Promise<void> {
    try {
        await action();
    } catch (error) {
        consola.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
    }
}

export function createStashCommand(): Command {
    const command = new Command("stash").description(
        "Save and restore the working files of the current problem",
    );

    command.addCommand(
        new Command("save")
            .description("Save source.folder and the test-case directory of the current problem")
            .argument("[name]", 'Stash name (defaults to "default")')
            .option("-f, --force", "Replace an existing stash with the same name")
            .action((name, { force }) =>
                run(async () => {
                    reportSave(await saveCurrentProblemStash(force === true, name));
                }),
            ),
    );

    command.addCommand(
        new Command("list").description("List saved stashes").action(() =>
            run(async () => {
                const { entries, current, expired } = await listProblemStashes();
                if (entries.length === 0) {
                    consola.info("No stashes.");
                }
                if (expired > 0) {
                    consola.info(
                        `Expired ${expired} stash(es) and removed ${expired === 1 ? "it" : "them"}.`,
                    );
                }
                if (entries.length === 0) {
                    return;
                }

                for (const entry of entries) {
                    const isCurrent =
                        current !== undefined &&
                        current.platform === entry.key.platform &&
                        current.slug === entry.key.slug;
                    const marker = isCurrent ? "* " : "  ";
                    consola.info(
                        `${marker}${formatStashId(entry.key, entry.name)}  saved ${formatStashTimestamp(entry.meta.saved_at)}  (${entry.meta.file_count} file(s))`,
                    );
                }
            }),
        ),
    );

    command.addCommand(
        new Command("apply")
            .description("Restore a stash of the current problem")
            .argument("[name]", 'Stash name (defaults to "default")')
            .action((name) =>
                run(async () => {
                    reportApply(await applyCurrentProblemStash(name));
                }),
            ),
    );

    command.addCommand(
        new Command("pop")
            .description("Restore a stash of the current problem and remove it")
            .argument("[name]", 'Stash name (defaults to "default")')
            .action((name) =>
                run(async () => {
                    const { applied, dropped } = await popCurrentProblemStash(name);
                    reportApply(applied);
                    if (dropped) {
                        consola.success(
                            `Dropped the stash for "${formatStashId(applied.key, applied.name)}".`,
                        );
                    }
                }),
            ),
    );

    command.addCommand(
        new Command("drop")
            .description(
                "Remove the current problem's default stash, or the stash with the given id",
            )
            .argument(
                "[id]",
                'Stash id shown by "stash list", e.g. "atcoder/abc300_a" or "atcoder/abc300_a/dp"',
            )
            .action((id) =>
                run(async () => {
                    const dropped = await dropProblemStash(id);
                    consola.success(
                        `Dropped the stash for "${formatStashId(dropped, dropped.name)}".`,
                    );
                }),
            ),
    );

    command.addCommand(
        new Command("clear").description("Remove every stash").action(() =>
            run(async () => {
                const result = await clearProblemStashes();
                if (result.cancelled) {
                    consola.info("Clear cancelled. No stashes were removed.");
                    return;
                }
                if (result.cleared === 0) {
                    consola.info("No stashes to clear.");
                    return;
                }
                consola.success(`Cleared ${result.cleared} stash(es).`);
            }),
        ),
    );

    command.action(() =>
        run(async () => {
            reportSave(await saveCurrentProblemStash(false));
        }),
    );

    return command;
}
