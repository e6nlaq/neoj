import { randomBytes } from "node:crypto";

import { getServeToken } from "@/lib/serve/token";

import {
    bridgeOrigins,
    bridgeProtocolVersion,
    type BridgeJob,
    type BridgePlatform,
    type BridgeResult,
} from "./protocol";
import { createBridgeServer, type BridgeServer } from "./server";
import { renderUserscriptSource, userscriptServeGraceMs } from "./userscript";
import { captureSubmissionBaseline, waitForNewSubmission } from "./verify";

/** How long to wait for the userscript to fetch the job before warning. */
const connectWarningMs = 10_000;

/** How long to wait for the submission ID after the userscript reports success. */
const verifyTimeoutMs = 30_000;

export interface BridgeSubmission {
    /** Missing when the browser submitted but the ID could not be read. */
    submissionId: string | undefined;
    submissionUrl: string;
}

interface RunBridgeSubmissionBase {
    source: string;
    problemUrl: string;
    /** The submission form URL, without the handshake fragment. */
    submitUrl: string;
    languageId: string;
    contestId: string;
    /** Seconds allowed for the whole exchange. */
    timeoutSeconds: number;
    /** The CLI version shown in the page panel. */
    version: string;
    warn: (message: string) => void;
    info: (message: string) => void;
    openInBrowser: (url: string) => Promise<boolean>;
    dependencies?: {
        /** Replace the loopback server in tests. */
        createServer?: (options: Parameters<typeof createBridgeServer>[0]) => BridgeServer;
        script?: string;
        sleep?: (milliseconds: number) => Promise<void>;
        verifyTimeoutMs?: number;
    };
}

export interface RunAtCoderBridgeSubmissionOptions extends RunBridgeSubmissionBase {
    platform: "atcoder";
    taskScreenName: string;
    /** The saved AtCoder session, used only to verify the created submission. */
    session: string | undefined;
}

export interface RunCodeforcesBridgeSubmissionOptions extends RunBridgeSubmissionBase {
    platform: "codeforces";
    problemIndex: string;
}

export type RunBridgeSubmissionOptions =
    | RunAtCoderBridgeSubmissionOptions
    | RunCodeforcesBridgeSubmissionOptions;

function defaultSleep(milliseconds: number): Promise<void> {
    return new Promise((resolve) => {
        const timer = setTimeout(resolve, milliseconds);
        // A pending timeout would otherwise keep the CLI alive after the
        // browser finishes before the deadline.
        timer.unref?.();
    });
}

/** Resolve to `true` when `promise` settles before the timeout, otherwise `false`. */
async function settlesWithin(
    promise: Promise<unknown>,
    milliseconds: number,
    sleep: (milliseconds: number) => Promise<void>,
): Promise<boolean> {
    let settled = false;
    const tracked = promise.then(() => {
        settled = true;
    });

    await Promise.race([tracked, sleep(milliseconds)]);
    return settled;
}

function createJob(options: RunBridgeSubmissionOptions, nonce: string): BridgeJob {
    const base = {
        protocol: bridgeProtocolVersion,
        version: options.version,
        nonce,
        source: options.source,
        languageId: options.languageId,
        problemUrl: options.problemUrl,
        submitUrl: options.submitUrl,
        contestId: options.contestId,
    } as const;

    if (options.platform === "atcoder") {
        return {
            ...base,
            platform: "atcoder",
            taskScreenName: options.taskScreenName,
        };
    }

    return {
        ...base,
        platform: "codeforces",
        problemIndex: options.problemIndex,
    };
}

function describeTimeout(
    options: RunBridgeSubmissionOptions,
    connected: boolean,
    interactionPending: boolean,
): string {
    const seconds = options.timeoutSeconds;
    if (!connected) {
        return `The neoj userscript did not connect within ${seconds} seconds. Install it with "neoj userscript install", or submit from the browser.`;
    }
    if (interactionPending) {
        return `The Turnstile challenge was not completed within ${seconds} seconds. Complete it in the browser and run "neoj submit" again, or submit from the browser.`;
    }
    return `The neoj userscript did not report a submission within ${seconds} seconds. Check the browser tab, or submit from the browser.`;
}

/**
 * Hand one prepared submission to the userscript in the user's browser.
 *
 * The CLI starts a loopback server, opens the submission form with a one-time
 * token in the fragment, and waits for the userscript to fill and post the
 * form. Nothing here solves or bypasses a CAPTCHA: the userscript waits for the
 * token the browser's own Turnstile widget produces.
 */
export async function runBridgeSubmission(
    options: RunBridgeSubmissionOptions,
): Promise<BridgeSubmission> {
    const sleep = options.dependencies?.sleep ?? defaultSleep;
    const createServer = options.dependencies?.createServer ?? createBridgeServer;
    const script = options.dependencies?.script ?? renderUserscriptSource(await getServeToken());
    const job = createJob(options, randomBytes(16).toString("hex"));

    let interactionPending = false;
    const server = createServer({
        script,
        job,
        onResult: (result: BridgeResult) => {
            if (result.status === "needs-interaction") {
                interactionPending = true;
                options.info("Waiting for the Turnstile challenge in the browser…");
            }
        },
    });

    try {
        // The baseline must be read before the browser can create a submission,
        // otherwise polling would compare against the submission itself. Only
        // AtCoder keeps a session the CLI can read the submission with.
        let baseline;
        if (options.platform === "atcoder") {
            try {
                baseline = await captureSubmissionBaseline({
                    problemUrl: options.problemUrl,
                    session: options.session,
                });
            } catch {
                baseline = undefined;
            }
        }

        const deadline = Date.now() + options.timeoutSeconds * 1000;
        const url = server.authorize(options.submitUrl);
        const opened = await options.openInBrowser(url);
        if (!opened) {
            // Keep serving: the URL is still valid for this run, so the user
            // can paste it into a browser while the CLI waits.
            options.warn(
                `Could not open the browser automatically. Open this URL to finish the submission (the token works once):\n${url}`,
            );
        }

        const connectWait = Math.min(connectWarningMs, Math.max(0, deadline - Date.now()));
        const connected = await settlesWithin(server.jobRequested, connectWait, sleep);
        if (!connected && Date.now() < deadline) {
            options.warn(
                'The neoj userscript has not connected yet. If it is not installed, run "neoj userscript install".',
            );
        }

        const remaining = Math.max(1, deadline - Date.now());
        const outcome = await Promise.race([
            server.result.then((value) => ({ kind: "result", value }) as const),
            server.outdatedUserscript.then(() => ({ kind: "outdated" }) as const),
            sleep(remaining).then(() => ({ kind: "timeout" }) as const),
        ]);
        if (outcome.kind === "outdated") {
            // The userscript opens this server's install page, so keep serving
            // until that download has certainly finished.
            await sleep(userscriptServeGraceMs);
            throw new Error(
                'The neoj userscript is out of date. Update it in the browser, then run "neoj submit" again.',
            );
        }
        if (outcome.kind === "timeout") {
            throw new Error(describeTimeout(options, connected, interactionPending));
        }
        const result = outcome.value;
        if (result.status === "failed") {
            throw new Error(result.message ?? "The neoj userscript could not submit the source.");
        }

        const reportedUrl =
            result.submissionUrl !== undefined &&
            isBridgeSubmissionUrl(result.submissionUrl, options.platform)
                ? result.submissionUrl
                : undefined;
        const fallbackUrl = reportedUrl ?? submissionsFallbackUrl(options);

        if (baseline === undefined) {
            return { submissionId: undefined, submissionUrl: fallbackUrl };
        }

        const verified = await waitForNewSubmission({
            baseline,
            problemUrl: options.problemUrl,
            timeoutMs: options.dependencies?.verifyTimeoutMs ?? verifyTimeoutMs,
            sleep,
        });
        return verified ?? { submissionId: undefined, submissionUrl: fallbackUrl };
    } finally {
        server.stop();
    }
}

/** Whether a reported URL belongs to the platform the job was prepared for. */
export function isBridgeSubmissionUrl(value: string, platform: BridgePlatform): boolean {
    try {
        return new URL(value).origin === bridgeOrigins[platform];
    } catch {
        return false;
    }
}

/** The platform page that lists the task's submissions, used when no URL is reported. */
function submissionsFallbackUrl(options: RunBridgeSubmissionOptions): string {
    const origin = bridgeOrigins[options.platform];
    if (options.platform === "atcoder") {
        return `${origin}/contests/${options.contestId}/submissions/me?f.Task=${options.taskScreenName}`;
    }

    return `${origin}/contest/${options.contestId}/my`;
}
