import { dirname, resolve } from "node:path";

import { Command } from "@commander-js/extra-typings";
import type { ContestInfo, ContestRoute } from "@neoj/api/contest";
import { parseContestUrl } from "@neoj/api/contest";
import type { Problem } from "@neoj/api/problem";
import { consola } from "consola";

import { contestSources } from "@/feature/contest-sources";
import { resolveOpenUrl } from "@/feature/open";
import { findProblemSource } from "@/feature/problem-sources";
import {
    isBlankProblemKey,
    normalizeProblemTitle,
    readProblemMetadata,
    saveProblemMetadata,
    type ProblemMetadata,
} from "@/lib/project/problem-metadata";
import { findProjectConfig } from "@/lib/project/project";

/** The recorded problem that `neoj pwd` describes. */
export interface PwdProblem {
    url: string;
    /** The title recorded at download time, or fetched once when missing. */
    title?: string;
}

/** The problem's contest, when it has one and the URL can be resolved. */
export interface PwdContest {
    url: string;
    /** The contest name, when it could be recorded or fetched. */
    name?: string;
}

/** The information `neoj pwd` prints after resolving any missing values. */
export interface PwdInfo {
    /** The nearest project root, or the working directory when uninitialized. */
    projectRoot: string;
    /** Whether a `neoj.toml` was found. */
    initialized: boolean;
    /** The recorded blank workspace id, such as `blank/scratch`. */
    workspace?: string;
    /** The recorded problem; omitted for a blank or empty workspace. */
    problem?: PwdProblem;
    /** The problem's contest; omitted when it cannot be determined. */
    contest?: PwdContest;
}

export interface PwdResult {
    info: PwdInfo;
    /** Problems that only degrade the output, such as a failed lookup. */
    warnings: string[];
}

export interface PwdOptions {
    /** Where to look for the project; defaults to the working directory. */
    cwd?: string;
    /** Use recorded values only and make no network requests. */
    offline?: boolean;
    /** Replaces the problem page request, mainly for tests. */
    fetchProblem?: (url: string) => Promise<Pick<Problem, "title">>;
    /** Replaces the contest page request, mainly for tests. */
    fetchContest?: (route: ContestRoute) => Promise<ContestInfo>;
    /** Replaces the network-dependent contest URL resolution, mainly for tests. */
    resolveContestUrl?: (problemUrl: string) => Promise<string>;
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** Whether a lookup failed because the problem simply has no contest. */
function isNoContestError(error: unknown): boolean {
    return error instanceof Error && error.message.includes("does not belong to a contest");
}

function fetchProblemTitle(url: string): Promise<Pick<Problem, "title">> {
    return findProblemSource(url).fetchProblem(url);
}

function fetchContestInfo(route: ContestRoute): Promise<ContestInfo> {
    return contestSources[route.platform].fetchContest(route);
}

function resolveContestUrlForProblem(problemUrl: string): Promise<string> {
    return resolveOpenUrl("contest", problemUrl);
}

/**
 * Resolve a problem's contest without asking the user.
 *
 * A contest recorded by `neoj contest` needs no request. Otherwise the URL is
 * derived from the problem URL, which only yukicoder resolves over the
 * network, and the name is fetched once when it is still unknown.
 */
async function resolveContest(
    url: string,
    metadata: ProblemMetadata,
    options: PwdOptions,
    warnings: string[],
): Promise<PwdContest | undefined> {
    const offline = options.offline ?? false;
    let route: ContestRoute | undefined;
    if (metadata.contestUrl !== undefined) {
        route = parseContestUrl(metadata.contestUrl);
    } else {
        route = await deriveContestRoute(url, options, warnings, offline);
        if (route === undefined) {
            return undefined;
        }
    }

    let name = metadata.contestUrl === undefined ? undefined : metadata.contestName;
    if (name === undefined && offline) {
        warnings.push("The contest name is not recorded. Drop --offline to fetch it.");
    }
    if (name === undefined && !offline) {
        try {
            const contest = await (options.fetchContest ?? fetchContestInfo)(route);
            name = contest.name;
        } catch (error) {
            // The URL came from the problem or the metadata, but without the
            // name the contest is incomplete; warn and omit it.
            warnings.push(`Could not read the contest name: ${errorMessage(error)}`);
            return undefined;
        }
    }

    return { url: route.url, ...(name === undefined ? {} : { name }) };
}

async function deriveContestRoute(
    problemUrl: string,
    options: PwdOptions,
    warnings: string[],
    offline: boolean,
): Promise<ContestRoute | undefined> {
    let platform: string;
    try {
        platform = findProblemSource(problemUrl).name;
    } catch {
        return undefined;
    }

    // Only yukicoder resolves the contest through an API request; the other
    // platforms derive the URL offline.
    if (offline && platform === "yukicoder") {
        return undefined;
    }

    try {
        const value = await (options.resolveContestUrl ?? resolveContestUrlForProblem)(problemUrl);
        return parseContestUrl(value);
    } catch (error) {
        // AOJ, a standalone ShareOJ problem, and a yukicoder problem outside a
        // contest have no contest page. That is a normal answer, not a failure.
        if (!(error instanceof TypeError) && !isNoContestError(error)) {
            warnings.push(`Could not find the contest: ${errorMessage(error)}`);
        }
        return undefined;
    }
}

async function describeProblem(
    projectRoot: string,
    url: string,
    metadata: ProblemMetadata,
    options: PwdOptions,
    warnings: string[],
): Promise<PwdResult> {
    const offline = options.offline ?? false;
    let { title, contestUrl, contestName } = metadata;
    let changed = false;

    if (title === undefined) {
        if (offline) {
            warnings.push(
                `The problem title is not recorded. Run "neoj download ${url}" or drop --offline to record it.`,
            );
        } else {
            try {
                const problem = await (options.fetchProblem ?? fetchProblemTitle)(url);
                title = normalizeProblemTitle(problem.title);
                changed = true;
            } catch (error) {
                warnings.push(`Could not read the problem title: ${errorMessage(error)}`);
            }
        }
    }

    const contest = await resolveContest(url, metadata, options, warnings);
    if (contest !== undefined) {
        if (contestUrl !== contest.url) {
            contestUrl = contest.url;
            changed = true;
        }
        if (contest.name !== undefined && contestName !== contest.name) {
            contestName = contest.name;
            changed = true;
        }
    }

    if (changed) {
        try {
            await saveProblemMetadata(projectRoot, {
                url,
                ...(metadata.key === undefined ? {} : { key: metadata.key }),
                ...(title === undefined || title === "" ? {} : { title }),
                ...(contestUrl === undefined ? {} : { contestUrl }),
                ...(contestName === undefined ? {} : { contestName }),
                ...(metadata.contestrange === undefined
                    ? {}
                    : {
                          startTime: Temporal.Instant.from(metadata.contestrange.start),
                          endTime: Temporal.Instant.from(metadata.contestrange.end),
                      }),
            });
        } catch (error) {
            warnings.push(`Could not record the problem details: ${errorMessage(error)}`);
        }
    }

    const info: PwdInfo = {
        projectRoot,
        initialized: true,
        problem: {
            url,
            ...(title === undefined || title === "" ? {} : { title }),
        },
    };
    if (contestUrl !== undefined) {
        info.contest = {
            url: contestUrl,
            ...(contestName === undefined ? {} : { name: contestName }),
        };
    }

    return { info, warnings };
}

/** Read the current problem, its contest, and the project location. */
export async function readPwd(options: PwdOptions = {}): Promise<PwdResult> {
    const cwd = options.cwd ?? process.cwd();
    const warnings: string[] = [];
    const configPath = await findProjectConfig(cwd);
    if (configPath === undefined) {
        return { info: { projectRoot: resolve(cwd), initialized: false }, warnings };
    }

    const projectRoot = dirname(configPath);
    const metadata = await readProblemMetadata(projectRoot);
    if (metadata?.url === undefined) {
        const info: PwdInfo = { projectRoot, initialized: true };
        if (metadata?.key !== undefined && isBlankProblemKey(metadata.key)) {
            info.workspace = `${metadata.key.platform}/${metadata.key.slug}`;
        }
        return { info, warnings };
    }

    return await describeProblem(projectRoot, metadata.url, metadata, options, warnings);
}

/** Format the resolved information as the lines `neoj pwd` prints. */
export function formatPwd(info: PwdInfo): string[] {
    if (!info.initialized) {
        return [
            `Project: ${info.projectRoot}`,
            "Problem: (none)",
            '(run "neoj init" to start a project)',
        ];
    }

    if (info.problem === undefined) {
        const lines = [`Project: ${info.projectRoot}`];
        if (info.workspace !== undefined) {
            lines.push(`Workspace: ${info.workspace}`);
        }
        lines.push("Problem: (none)");
        return lines;
    }

    const lines = [`Problem: ${info.problem.title ?? "(unknown)"}`, `URL: ${info.problem.url}`];
    if (info.contest?.name !== undefined) {
        lines.push(`Contest: ${info.contest.name}`);
    }
    if (info.contest?.url !== undefined) {
        lines.push(`Contest URL: ${info.contest.url}`);
    }
    return lines;
}

export function createPwdCommand(): Command {
    return new Command("pwd")
        .description("Show the current problem, its URL, and its contest")
        .option("--offline", "Use recorded information without contacting the platforms")
        .action(async ({ offline }) => {
            try {
                const { info, warnings } = await readPwd({ offline });
                for (const warning of warnings) {
                    consola.warn(warning);
                }
                for (const line of formatPwd(info)) {
                    process.stdout.write(`${line}\n`);
                }
            } catch (error) {
                consola.error(error instanceof Error ? error.message : String(error));
                process.exitCode = 1;
            }
        });
}
