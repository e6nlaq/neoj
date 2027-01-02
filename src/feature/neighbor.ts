import { Command } from "@commander-js/extra-typings";
import type { ContestInfo, ContestRoute } from "@neoj/api/contest";
import { consola } from "consola";

import { isSameProblem, resolveContestUrl } from "@/feature/contest";
import { contestSources } from "@/feature/contest-sources";
import { downloadProblem, type DownloadProblemOptions } from "@/feature/download";
import { loadContestProblems, type ContestCacheOptions } from "@/lib/cache/contest";
import {
    describeNoProblemUrl,
    readProblemMetadata,
    type ProblemMetadata,
} from "@/lib/project/problem-metadata";
import { requireInitializedProject } from "@/lib/project/project";
import type { ProgressStream } from "@/lib/util/progress";
import { withSpinner } from "@/lib/util/spinner";

export type NeighborDirection = "next" | "prev";

/** Parse the optional problem count; omitted means one problem. */
export function parseNeighborCount(value: string | undefined): number {
    if (value === undefined) {
        return 1;
    }
    if (!/^[1-9]\d*$/u.test(value)) {
        throw new Error(`Invalid count "${value}". Pass a positive integer.`);
    }

    const count = Number(value);
    if (!Number.isSafeInteger(count)) {
        throw new Error(`Invalid count "${value}". The number is too large.`);
    }

    return count;
}

export interface NeighborRunOptions {
    direction: NeighborDirection;
    /** How many problems to move; omitted means one. */
    count?: string;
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
}

function describeContest(contest: ContestInfo): string {
    return `"${contest.name ?? contest.url}"`;
}

function outOfRangeMessage(
    direction: NeighborDirection,
    count: number,
    contest: ContestInfo,
    currentLabel: string,
    currentIndex: number,
): string {
    const available =
        direction === "next" ? contest.problems.length - 1 - currentIndex : currentIndex;
    const noun = count === 1 ? "problem" : "problems";
    const word = direction === "next" ? "ahead" : "back";
    const remaining = direction === "next" ? `${available} left` : `${available} before it`;
    return `Cannot move ${count} ${noun} ${word}: "${currentLabel}" is at position ${currentIndex + 1} of ${contest.problems.length} in ${describeContest(contest)}, with ${remaining}.`;
}

/** Download the problem `count` places after (or before) the current one. */
export async function runNeighborProblem(options: NeighborRunOptions): Promise<void> {
    const count = parseNeighborCount(options.count);
    const projectRoot = await requireInitializedProject(process.cwd());
    const metadata: ProblemMetadata | undefined = await readProblemMetadata(projectRoot);
    const currentProblemUrl = metadata?.url;
    if (metadata === undefined || currentProblemUrl === undefined) {
        throw new Error(describeNoProblemUrl(metadata ?? {}));
    }

    const resolution = await resolveContestUrl(undefined, {
        metadata,
        fetchContestUrl: options.fetchContestUrl,
    });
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
        throw new Error(`The contest ${describeContest(contest)} has no problems.`);
    }

    const currentIndex = contest.problems.findIndex((problem) =>
        isSameProblem(currentProblemUrl, problem.url),
    );
    if (currentIndex === -1) {
        throw new Error(
            `The current problem "${currentProblemUrl}" was not found in the contest ${describeContest(contest)}. Run "neoj contest <url>" to choose a problem from a contest.`,
        );
    }

    const step = options.direction === "next" ? 1 : -1;
    const targetIndex = currentIndex + step * count;
    if (targetIndex < 0 || targetIndex >= contest.problems.length) {
        throw new Error(
            outOfRangeMessage(
                options.direction,
                count,
                contest,
                contest.problems[currentIndex]!.label,
                currentIndex,
            ),
        );
    }

    const selected = contest.problems[targetIndex]!;
    await (options.download ?? downloadProblem)(selected.url, {
        contestUrl: resolution.route.url,
        ...(contest.name === undefined ? {} : { contestName: contest.name }),
        ...(options.stderr === undefined ? {} : { stderr: options.stderr }),
    });
}

function createNeighborCommand(direction: NeighborDirection): Command<[string | undefined]> {
    const name = direction;
    const description =
        direction === "next"
            ? "Download the next problem in the current contest"
            : "Download the previous problem in the current contest";
    return new Command(name)
        .alias(direction === "next" ? "n" : "p")
        .description(description)
        .argument("[count]", "number of problems to move (default: 1)")
        .option("--refresh", "fetch the contest problem list again and update the cache")
        .action(async (count, options) => {
            try {
                await runNeighborProblem({
                    direction,
                    count,
                    refresh: options.refresh,
                });
            } catch (error) {
                consola.error(error instanceof Error ? error.message : String(error));
                process.exitCode = 1;
            }
        });
}

export function createNextCommand(): Command<[string | undefined]> {
    return createNeighborCommand("next");
}

export function createPrevCommand(): Command<[string | undefined]> {
    return createNeighborCommand("prev");
}
