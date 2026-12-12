/**
 * The wire format between the neoj CLI and the userscript that runs on
 * AtCoder. Keeping the paths platform-scoped leaves room for other platforms
 * without changing the shared parts: the token, single-use job, and CORS rules.
 */

/** Bumped when the job or result shape changes incompatibly. */
export const bridgeProtocolVersion = 1;

/** Platforms that can hand a submission to a userscript. */
export const bridgePlatforms = ["atcoder"] as const;

export type BridgePlatform = (typeof bridgePlatforms)[number];

import { version } from "../../../package.json";

/**
 * The header the userscript uses to announce its version.
 *
 * The script is released with the CLI, so it announces the CLI version and the
 * server rejects a script installed by another release.
 */
export const userscriptHeader = "x-neoj-userscript";

/** The header the CLI uses to reject an outdated userscript. */
export const expectedUserscriptVersion = version;

/** One submission the browser should perform. */
export interface AtCoderBridgeJob {
    protocol: typeof bridgeProtocolVersion;
    platform: "atcoder";
    /** The neoj version, shown in the page panel. */
    version: string;
    /** Random value the userscript must echo back with its result. */
    nonce: string;
    source: string;
    /** The `data.LanguageId` value to select on the form. */
    languageId: string;
    problemUrl: string;
    /** The submission form URL, without the handshake fragment. */
    submitUrl: string;
    contestId: string;
    taskScreenName: string;
}

export type BridgeResultStatus = "submitted" | "needs-interaction" | "failed";

/** What the userscript reports after acting on a job. */
export interface BridgeResult {
    nonce: string;
    status: BridgeResultStatus;
    /** The submission page the browser ended up on, when known. */
    submissionUrl?: string;
    message?: string;
}

/** The fragment that carries the loopback port and the one-time token. */
const fragmentPattern = /^#neoj=(\d{1,5})\.([0-9a-f]{32})$/u;

/** Parse the handshake fragment; anything unexpected is left alone. */
export function parseBridgeFragment(fragment: string): { port: number; token: string } | undefined {
    const match = fragmentPattern.exec(fragment);
    if (match === null) {
        return undefined;
    }

    const port = Number(match[1]);
    if (!Number.isInteger(port) || port < 1 || port > 65_535) {
        return undefined;
    }

    return { port, token: match[2] as string };
}

/** Append the handshake to a submission form URL. */
export function appendBridgeFragment(url: string, port: number, token: string): string {
    const parsed = new URL(url);
    parsed.hash = `#neoj=${port}.${token}`;
    return parsed.href;
}

/** The URL the browser opens for the job. */
export function bridgeJobPath(platform: BridgePlatform): string {
    return `/v1/${platform}/job`;
}

/** The URL the userscript posts its result to. */
export function bridgeResultPath(platform: BridgePlatform): string {
    return `/v1/${platform}/result`;
}

/**
 * The URL that serves the userscript.
 *
 * One script serves every platform with a bridge, so the path is not scoped by
 * platform. The `.user.js` suffix is part of the path because Tampermonkey only
 * offers an install from a URL ending in it.
 */
export const bridgeUserscriptPath = "/v1/userscript.user.js";
