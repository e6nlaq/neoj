import { AtCoderClient } from "@neoj/api/atcoder";
import { AtCoderProblemsClient } from "@neoj/api/atcoder-problems";
import { CodeforcesClient } from "@neoj/api/codeforces";
import type { ContestInfo, ContestPlatform, ContestRoute } from "@neoj/api/contest";
import { MofeClient } from "@neoj/api/mofe";
import { ShareOjClient } from "@neoj/api/shareoj";
import { YukicoderClient } from "@neoj/api/yukicoder";

import { getAtCoderSession } from "@/feature/login/atcoder";
import { resolveMofeAuth, toMofeAuthHeaders } from "@/feature/login/mofe";
import { readAuth } from "@/lib/auth";
import { loadAtCoderProblemsProblems } from "@/lib/cache/atcoder-problems";

/** A platform that can list the problems of a contest. */
export interface ContestSource {
    name: ContestPlatform;
    displayName: string;
    fetchContest(route: ContestRoute): Promise<ContestInfo>;
}

/**
 * Fetch an AtCoder contest with the saved session when there is one.
 *
 * Some contests hide their task list from signed-out visitors, so this reuses
 * the same session as `neoj download`. A rejected session falls back to an
 * anonymous request.
 */
async function fetchAtCoderContest(route: ContestRoute): Promise<ContestInfo> {
    const auth = await readAuth();
    const client = new AtCoderClient();
    const savedSession = getAtCoderSession(auth.atcoder);
    if (savedSession !== undefined) {
        await client.login(savedSession);
    }

    return client.getContest(route.id);
}

async function fetchMofeContest(route: ContestRoute): Promise<ContestInfo> {
    const client = new MofeClient();
    const auth = await readAuth();
    const savedAuth = await resolveMofeAuth(auth.mofe, client);
    return client.getContest(
        route.id,
        savedAuth === undefined ? undefined : toMofeAuthHeaders(savedAuth),
    );
}

export const contestSources: Record<ContestPlatform, ContestSource> = {
    atcoder: {
        name: "atcoder",
        displayName: "AtCoder",
        fetchContest: fetchAtCoderContest,
    },
    "atcoder-problems": {
        name: "atcoder-problems",
        displayName: "AtCoder Problems",
        fetchContest: (route) =>
            new AtCoderProblemsClient({
                loadProblems: () => loadAtCoderProblemsProblems(),
            }).getContest(route.id),
    },
    codeforces: {
        name: "codeforces",
        displayName: "Codeforces",
        fetchContest: (route) => new CodeforcesClient().getContest(route.id),
    },
    mofe: {
        name: "mofe",
        displayName: "MOFE",
        fetchContest: fetchMofeContest,
    },
    shareoj: {
        name: "shareoj",
        displayName: "ShareOJ",
        fetchContest: (route) => new ShareOjClient().getContest(route.id),
    },
    yukicoder: {
        name: "yukicoder",
        displayName: "yukicoder",
        fetchContest: (route) => new YukicoderClient().getContest(route.id),
    },
};
