import { Command } from "@commander-js/extra-typings";
import type { ContestInfo, ContestProblem, ContestRoute } from "@neoj/api/contest";
import { parseContestUrl } from "@neoj/api/contest";
import { deriveProblemKey } from "@neoj/api/problem-key";
import { parseShareOjContestProblemUrl } from "@neoj/api/shareoj";
import { consola } from "consola";

import { contestSources } from "@/feature/contest-sources";
import { downloadProblem, type DownloadProblemOptions } from "@/feature/download";
import { resolveOpenUrl } from "@/feature/open";
import { findProblemSource, type ProblemSource } from "@/feature/problem-sources";
import { loadContestProblems, type ContestCacheOptions } from "@/lib/cache/contest";
import {
    describeNoProblemUrl,
    readProblemMetadata,
    type ProblemMetadata,
} from "@/lib/project/problem-metadata";
import { requireInitializedProject } from "@/lib/project/project";
import type { ProgressStream } from "@/lib/util/progress";
import { withSpinner } from "@/lib/util/spinner";

/** The error shown when neither a contest nor a problem URL is supported. */
const unsupportedContestMessage =
    '"neoj contest" supports AtCoder, AtCoder Problems, Codeforces, MOFE, ShareOJ, and yukicoder contest or problem URLs.';

/** A contest URL and the problem that should start selected, when known. */
export interface ContestResolution {
    route: ContestRoute;
    /** The problem URL to preselect in the prompt. */
    currentProblemUrl?: string;
}

export interface ContestResolutionOptions {
    /** The metadata read from the current project. */
    metadata?: ProblemMetadata;
    /** Replaces the yukicoder API call used to resolve a problem's contest. */
    fetchContestUrl?: (problemUrl: string) => Promise<URL>;
}

function tryParseContestUrl(value: string): ContestRoute | undefined {
    try {
        return parseContestUrl(value);
    } catch {
        return undefined;
    }
}

function isProblemUrl(value: string): boolean {
    try {
        findProblemSource(value);
        return true;
    } catch {
        return false;
    }
}

function isCodeforcesGymOrGroupUrl(value: string): boolean {
    try {
        const url = new URL(value);
        if (url.origin !== "https://codeforces.com") {
            return false;
        }

        const [section] = url.pathname.split("/").filter((segment) => segment.length > 0);
        return section === "gym" || section === "group";
    } catch {
        return false;
    }
}

/** Resolve a problem URL to its contest, with messages specific to the platform. */
async function resolveProblemContest(
    url: string,
    options: ContestResolutionOptions,
): Promise<string> {
    let source: ProblemSource;
    try {
        source = findProblemSource(url);
    } catch {
        throw new Error(unsupportedContestMessage);
    }

    try {
        return await resolveOpenUrl("contest", url, {
            fetchContestUrl: options.fetchContestUrl,
        });
    } catch (error) {
        switch (source.name) {
            case "shareoj":
                throw new Error(
                    `ShareOJ problem "${url}" does not belong to a contest. Run "neoj download ${url}" to download it directly.`,
                    { cause: error },
                );
            case "aoj":
                throw new Error('Aizu Online Judge does not support "neoj contest".', {
                    cause: error,
                });
            case "yukicoder":
                if (
                    error instanceof Error &&
                    error.message.includes("does not belong to a contest")
                ) {
                    throw new Error(
                        `${error.message} Run "neoj download ${url}" to download it directly.`,
                        { cause: error },
                    );
                }
                throw error;
            default:
                throw error;
        }
    }
}

/**
 * Resolve the contest to list.
 *
 * Priority: an explicit problem URL's contest (which is preselected), an
 * explicit contest URL, the recorded contest URL, then the recorded problem
 * URL's contest.
 */
export async function resolveContestUrl(
    argument: string | undefined,
    options: ContestResolutionOptions = {},
): Promise<ContestResolution> {
    if (argument !== undefined) {
        // A problem URL wins over a bare contest URL: Codeforces accepts both
        // shapes, and only the problem form has a task to preselect.
        if (isProblemUrl(argument)) {
            return {
                route: parseContestUrl(await resolveProblemContest(argument, options)),
                currentProblemUrl: argument,
            };
        }

        if (isCodeforcesGymOrGroupUrl(argument)) {
            throw new Error(
                'Codeforces gym and group contests are not supported by "neoj contest". Use "neoj download <problem URL>" to download a problem directly.',
            );
        }

        const direct = tryParseContestUrl(argument);
        if (direct !== undefined) {
            return { route: direct };
        }

        throw new Error(unsupportedContestMessage);
    }

    const metadata = options.metadata;
    if (metadata === undefined) {
        throw new Error(describeNoProblemUrl({}));
    }

    if (metadata.contestUrl !== undefined) {
        try {
            return {
                route: parseContestUrl(metadata.contestUrl),
                ...(metadata.url === undefined ? {} : { currentProblemUrl: metadata.url }),
            };
        } catch (error) {
            throw new Error(
                `The recorded contest URL "${metadata.contestUrl}" is not supported. Run "neoj contest <url>" to choose another contest.`,
                { cause: error },
            );
        }
    }

    if (metadata.url === undefined) {
        throw new Error(describeNoProblemUrl(metadata));
    }

    return {
        route: parseContestUrl(await resolveProblemContest(metadata.url, options)),
        currentProblemUrl: metadata.url,
    };
}

/** Whether two problem URLs identify the same problem. */
export function isSameProblem(left: string, right: string): boolean {
    if (left === right) {
        return true;
    }

    // A ShareOJ contest problem URL needs its label, which deriveProblemKey
    // cannot read offline.
    try {
        const a = parseShareOjContestProblemUrl(left);
        const b = parseShareOjContestProblemUrl(right);
        if (a.contestShortId === b.contestShortId && a.label === b.label) {
            return true;
        }
    } catch {
        // Not a ShareOJ contest problem URL.
    }

    try {
        const a = deriveProblemKey(left);
        const b = deriveProblemKey(right);
        if (a.platform === b.platform && a.slug === b.slug) {
            return true;
        }
    } catch {
        // Platforms with URL forms that cannot be compared offline.
    }

    return false;
}

/** The prompt state used to choose a problem. */
export interface ContestPromptOptions {
    /** A problem URL to start on when it appears in the contest. */
    initialUrl?: string;
    /** The problem URL of the current workspace, marked `(current)`. */
    currentUrl?: string;
}

function formatChoice(problem: ContestProblem, currentUrl: string | undefined): string {
    const current =
        currentUrl !== undefined && isSameProblem(currentUrl, problem.url) ? " (current)" : "";
    return `${problem.label} - ${problem.title}${current}`;
}

/** The problem a selector should start on, when it belongs to the contest. */
export function findInitialProblem(
    contest: ContestInfo,
    options: ContestPromptOptions,
): ContestProblem | undefined {
    const initialUrl = options.initialUrl;
    return initialUrl === undefined
        ? undefined
        : contest.problems.find((problem) => isSameProblem(initialUrl, problem.url));
}

async function promptForProblem(
    contest: ContestInfo,
    platformName: string,
    options: ContestPromptOptions,
): Promise<string | undefined> {
    const initial = findInitialProblem(contest, options);
    const defaultUrl = initial?.url ?? contest.problems[0]?.url;

    try {
        // Load the prompt library only when the selector is actually needed;
        // command construction and completion generation must not require it.
        const { select } = await import("@inquirer/prompts");
        return await select<string>({
            message: `Select a problem in "${contest.name ?? contest.url}" (${platformName})`,
            choices: contest.problems.map((problem) => ({
                name: formatChoice(problem, options.currentUrl),
                value: problem.url,
            })),
            default: defaultUrl,
            pageSize: 15,
        });
    } catch (error) {
        if (error instanceof Error && error.name === "ExitPromptError") {
            return undefined;
        }
        throw error;
    }
}

/** Find a problem by its displayed label, ignoring case. */
export function findProblemByLabel(contest: ContestInfo, label: string): ContestProblem {
    const wanted = label.trim().toUpperCase();
    const problem = contest.problems.find((candidate) => candidate.label.toUpperCase() === wanted);
    if (problem === undefined) {
        const labels = contest.problems.map((candidate) => candidate.label).join(", ");
        throw new Error(
            `Problem "${label}" was not found in this contest. Available labels: ${labels}.`,
        );
    }

    return problem;
}

export interface ContestRunOptions {
    /** The contest or problem URL passed on the command line. */
    url?: string;
    /** The label passed with `--problem`; skips the prompt. */
    problem?: string;
    /** Replaces the interactive prompt, mainly for tests. */
    chooseProblem?: (
        contest: ContestInfo,
        options: ContestPromptOptions,
    ) => Promise<string | undefined>;
    /** Replaces the platform request, mainly for tests. */
    fetchContest?: (route: ContestRoute) => Promise<ContestInfo>;
    /** Fetch the contest problem list again even when a fresh cache exists. */
    refresh?: boolean;
    /**
     * Overrides the contest-list cache location and clock, mainly for tests.
     * A test that replaces `fetchContest` bypasses the cache unless this is set.
     */
    cache?: Omit<ContestCacheOptions, "refresh" | "onWarning">;
    /** Replaces the download, mainly for tests. */
    download?: (url: string, options?: DownloadProblemOptions) => Promise<void>;
    /** Replaces the yukicoder API call used to resolve a problem's contest. */
    fetchContestUrl?: (problemUrl: string) => Promise<URL>;
    /** Where the fetch spinner draws; defaults to standard error. */
    stderr?: ProgressStream;
    /** Overrides the terminal check, mainly for tests. */
    isInteractive?: boolean;
}

/** Select a problem from a contest and download it. */
export async function runContest(options: ContestRunOptions = {}): Promise<void> {
    const projectRoot = await requireInitializedProject(process.cwd());
    const metadata = await readProblemMetadata(projectRoot);
    const resolution = await resolveContestUrl(options.url, {
        metadata,
        fetchContestUrl: options.fetchContestUrl,
    });

    if (options.problem === undefined && !(options.isInteractive ?? process.stdin.isTTY === true)) {
        throw new Error(
            "neoj contest needs an interactive terminal to choose a problem. Run it from a terminal, or pass --problem <label>.",
        );
    }

    const source = contestSources[resolution.route.platform];
    const fetchContest = options.fetchContest ?? source.fetchContest;
    const contest = await withSpinner(
        {
            text: `Fetching contest problems from ${source.displayName}…`,
            stream: options.stderr ?? process.stderr,
        },
        () => {
            // A test that replaces the request stays deterministic, so the
            // shared cache only wraps the request when the test opts in.
            if (options.fetchContest !== undefined && options.cache === undefined) {
                return options.fetchContest(resolution.route);
            }

            return loadContestProblems(resolution.route, fetchContest, {
                ...options.cache,
                ...(options.refresh === undefined ? {} : { refresh: options.refresh }),
            });
        },
    );

    if (contest.problems.length === 0) {
        throw new Error(`The contest "${contest.name ?? contest.url}" has no problems.`);
    }

    // Start on the current problem when it belongs to the listed contest,
    // even if the contest was passed explicitly. The prompt falls back to the
    // first problem when the current one is not in the list.
    const initialUrl = resolution.currentProblemUrl ?? metadata?.url;

    let selected: ContestProblem;
    if (options.problem !== undefined) {
        selected = findProblemByLabel(contest, options.problem);
    } else {
        const choose =
            options.chooseProblem ??
            ((target, promptOptions) =>
                promptForProblem(target, source.displayName, promptOptions));
        const selectedUrl = await choose(contest, {
            ...(initialUrl === undefined ? {} : { initialUrl }),
            ...(metadata?.url === undefined ? {} : { currentUrl: metadata.url }),
        });
        if (selectedUrl === undefined) {
            consola.info("Cancelled.");
            return;
        }

        const found = contest.problems.find((candidate) => candidate.url === selectedUrl);
        if (found === undefined) {
            throw new Error("The selected problem is not part of this contest.");
        }
        selected = found;
    }

    await (options.download ?? downloadProblem)(selected.url, {
        contestUrl: resolution.route.url,
        ...(contest.name === undefined ? {} : { contestName: contest.name }),
        ...(options.stderr === undefined ? {} : { stderr: options.stderr }),
    });
}

export function createContestCommand(): Command<[string | undefined]> {
    return new Command("contest")
        .alias("c")
        .description("Download a problem chosen from a contest's problem list")
        .argument("[url]", "contest or problem URL")
        .option("-p, --problem <label>", "download this problem label without prompting")
        .option("--refresh", "fetch the contest problem list again and update the cache")
        .action(async (url, options) => {
            try {
                await runContest({
                    url,
                    problem: options.problem,
                    refresh: options.refresh,
                });
            } catch (error) {
                consola.error(error instanceof Error ? error.message : String(error));
                process.exitCode = 1;
            }
        });
}
