import {
    AojClient,
    extractAojProblemId,
    fetchAojProblemLimits,
    parseAojProblem,
    parseAojProblemUrl,
} from "@neoj/api/aoj";
import {
    AtCoderClient,
    AtCoderProblemRequestError,
    parseAtCoderProblem,
    parseAtCoderProblemUrl,
} from "@neoj/api/atcoder";
import {
    CodeforcesClient,
    parseCodeforcesProblem,
    parseCodeforcesProblemUrl,
} from "@neoj/api/codeforces";
import { MofeClient, parseMofeProblemUrl } from "@neoj/api/mofe";
import type { Problem } from "@neoj/api/problem";
import {
    parseShareOjContestProblemUrl,
    parseShareOjProblemUrl,
    ShareOjClient,
} from "@neoj/api/shareoj";
import { parseYukicoderProblemUrl, YukicoderClient } from "@neoj/api/yukicoder";

import { getAtCoderSession } from "@/feature/login/atcoder";
import { resolveMofeAuth, toMofeAuthHeaders } from "@/feature/login/mofe";
import { readYukicoderApiKey } from "@/feature/login/yukicoder";
import { readAuth } from "@/lib/auth";

export interface ProblemSource {
    name: string;
    displayName: string;
    matches(url: string): boolean;
    fetchProblem(url: string): Promise<Problem>;
    /**
     * Parse a problem page the browser already loaded, without another HTTP
     * request. Platforms whose client uses a JSON API leave this undefined.
     */
    parseProblemHtml?(url: string, html: string): Problem | Promise<Problem>;
}

export async function getProblemWithLoginHint(
    url: string,
    client: Pick<AtCoderClient, "getProblem">,
    loggedIn: boolean,
) {
    try {
        return await client.getProblem(url);
    } catch (error) {
        if (error instanceof AtCoderProblemRequestError && error.status === 404 && !loggedIn) {
            throw new Error(
                `${error.message} If the problem requires an account, try "neoj login atcoder".`,
                { cause: error },
            );
        }
        throw error;
    }
}

async function fetchAtCoderProblem(url: string): Promise<Problem> {
    const auth = await readAuth();
    const client = new AtCoderClient();
    const savedSession = getAtCoderSession(auth.atcoder);
    const loggedIn = savedSession === undefined ? false : await client.login(savedSession);

    return getProblemWithLoginHint(url, client, loggedIn);
}

async function fetchYukicoderProblem(url: string): Promise<Problem> {
    const apiKey = await readYukicoderApiKey();
    return new YukicoderClient().getProblem(url, apiKey);
}

async function fetchAojProblem(url: string): Promise<Problem> {
    return new AojClient().getProblem(url);
}

async function fetchCodeforcesProblem(url: string): Promise<Problem> {
    return new CodeforcesClient().getProblem(url);
}

async function fetchShareOjProblem(url: string): Promise<Problem> {
    return new ShareOjClient().getProblem(url);
}

async function fetchMofeProblem(url: string): Promise<Problem> {
    const client = new MofeClient();
    const auth = await readAuth();
    const savedAuth = await resolveMofeAuth(auth.mofe, client);
    return client.getProblem(
        url,
        savedAuth === undefined ? undefined : toMofeAuthHeaders(savedAuth),
    );
}

function parseAtCoderProblemHtml(url: string, html: string): Problem {
    const problemUrl = parseAtCoderProblemUrl(url);
    return parseAtCoderProblem(html, problemUrl.href);
}

async function parseAojProblemHtml(url: string, html: string): Promise<Problem> {
    const problemUrl = parseAojProblemUrl(url);
    // The v2 pages render the statement on the client, so only the v1 page
    // carries samples in its HTML. Fall back to fetching the v1 page for v2.
    if (problemUrl.pathname === "/onlinejudge/description.jsp") {
        const problem = parseAojProblem(html, problemUrl.href);
        const limits = await fetchAojProblemLimits(extractAojProblemId(problemUrl));
        return { ...problem, ...limits };
    }
    return new AojClient().getProblem(problemUrl.href);
}

function parseCodeforcesProblemHtml(url: string, html: string): Problem {
    const problemUrl = parseCodeforcesProblemUrl(url);
    return parseCodeforcesProblem(html, problemUrl.href);
}

function matchesAtCoderProblem(url: string): boolean {
    return matchesUrl(parseAtCoderProblemUrl, url);
}

function matchesYukicoderProblem(url: string): boolean {
    return matchesUrl(parseYukicoderProblemUrl, url);
}

function matchesAojProblem(url: string): boolean {
    return matchesUrl(parseAojProblemUrl, url);
}

function matchesCodeforcesProblem(url: string): boolean {
    return matchesUrl(parseCodeforcesProblemUrl, url);
}

function matchesMofeProblem(url: string): boolean {
    return matchesUrl(parseMofeProblemUrl, url);
}

function matchesShareOjProblem(url: string): boolean {
    return (
        matchesUrl(parseShareOjProblemUrl, url) || matchesUrl(parseShareOjContestProblemUrl, url)
    );
}

function matchesUrl(parse: (value: string) => unknown, url: string): boolean {
    try {
        parse(url);
        return true;
    } catch {
        return false;
    }
}

export const problemSources: ProblemSource[] = [
    {
        name: "aoj",
        displayName: "Aizu Online Judge",
        matches: matchesAojProblem,
        fetchProblem: fetchAojProblem,
        parseProblemHtml: parseAojProblemHtml,
    },
    {
        name: "atcoder",
        displayName: "AtCoder",
        matches: matchesAtCoderProblem,
        fetchProblem: fetchAtCoderProblem,
        parseProblemHtml: parseAtCoderProblemHtml,
    },
    {
        name: "codeforces",
        displayName: "Codeforces",
        matches: matchesCodeforcesProblem,
        fetchProblem: fetchCodeforcesProblem,
        parseProblemHtml: parseCodeforcesProblemHtml,
    },
    {
        name: "mofe",
        displayName: "MOFE",
        matches: matchesMofeProblem,
        fetchProblem: fetchMofeProblem,
    },
    {
        name: "shareoj",
        displayName: "ShareOJ",
        matches: matchesShareOjProblem,
        fetchProblem: fetchShareOjProblem,
    },
    {
        name: "yukicoder",
        displayName: "yukicoder",
        matches: matchesYukicoderProblem,
        fetchProblem: fetchYukicoderProblem,
    },
];

export function findProblemSource(url: string): ProblemSource {
    const source = problemSources.find((candidate) => candidate.matches(url));
    if (source === undefined) {
        throw new TypeError(
            "Expected a problem URL from a supported platform (Aizu Online Judge, AtCoder, Codeforces, MOFE, ShareOJ, yukicoder).",
        );
    }

    return source;
}
