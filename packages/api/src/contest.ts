import { parseAtCoderProblemsContestUrl } from "./atcoder-problems.js";
import { parseAtCoderContestUrl } from "./atcoder.js";
import { parseCodeforcesContestUrl } from "./codeforces.js";
import { parseMofeContestUrl } from "./mofe.js";
import { parseShareOjContestUrl } from "./shareoj.js";
import { parseYukicoderContestUrl } from "./yukicoder.js";

/** One problem in a contest's problem list. */
export interface ContestProblem {
    /** The label the platform displays, such as `A`, `B1`, or `Ex`. */
    label: string;
    /** The problem title as the platform displays it. */
    title: string;
    /** The canonical problem URL. */
    url: string;
}

/** A contest and its problems, in contest order. */
export interface ContestInfo {
    /** The canonical contest page URL. */
    url: string;
    /** The contest title, when the platform publishes one. */
    name?: string;
    /** The problems in contest order. */
    problems: ContestProblem[];
}

/** The platforms whose contests `neoj contest` can list. */
export type ContestPlatform =
    | "atcoder"
    | "atcoder-problems"
    | "codeforces"
    | "mofe"
    | "yukicoder"
    | "shareoj";

/** A validated contest URL, canonicalized for storage. */
export interface ContestRoute {
    platform: ContestPlatform;
    /** The platform-specific contest ID (yukicoder number, ShareOJ short ID, ...). */
    id: string;
    /** The canonical contest page URL. */
    url: string;
}

interface ParsedContestUrl {
    id: string;
    url: string;
}

const CONTEST_PARSERS: ReadonlyArray<
    readonly [ContestPlatform, (value: string) => ParsedContestUrl]
> = [
    ["atcoder", parseAtCoderContestUrl],
    ["atcoder-problems", parseAtCoderProblemsContestUrl],
    ["codeforces", parseCodeforcesContestUrl],
    ["mofe", parseMofeContestUrl],
    ["shareoj", parseShareOjContestUrl],
    ["yukicoder", parseYukicoderContestUrl],
];

/**
 * Parse a contest page URL from a supported platform.
 *
 * Codeforces problem URLs are accepted because they name a regular contest;
 * other platforms resolve a problem URL to its contest page first. The returned
 * URL is canonical, so it can be recorded as is.
 */
export function parseContestUrl(value: string): ContestRoute {
    for (const [platform, parse] of CONTEST_PARSERS) {
        try {
            const parsed = parse(value);
            return { platform, id: parsed.id, url: parsed.url };
        } catch {
            // Try the next platform; origins and path shapes do not overlap.
        }
    }

    throw new TypeError(
        "Expected a contest URL from AtCoder, AtCoder Problems, Codeforces, MOFE, ShareOJ, or yukicoder.",
    );
}
