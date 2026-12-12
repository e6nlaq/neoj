import { randomBytes } from "node:crypto";

import { bridgeProtocolVersion, type AtCoderBridgeJob, type BridgeResult } from "./protocol";
import { createBridgeServer, type BridgeServer } from "./server";
import { userscriptSource } from "./userscript-asset";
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

export interface RunBridgeSubmissionOptions {
    source: string;
    problemUrl: string;
    /** The submission form URL, without the handshake fragment. */
    submitUrl: string;
    contestId: string;
    taskScreenName: string;
    languageId: string;
    /** Seconds allowed for the whole exchange. */
    timeoutSeconds: number;
    /** The saved AtCoder session, used only to verify the created submission. */
    session: string | undefined;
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
    const script = options.dependencies?.script ?? userscriptSource;
    const job: AtCoderBridgeJob = {
        protocol: bridgeProtocolVersion,
        platform: "atcoder",
        version: options.version,
        nonce: randomBytes(16).toString("hex"),
        source: options.source,
        languageId: options.languageId,
        problemUrl: options.problemUrl,
        submitUrl: options.submitUrl,
        contestId: options.contestId,
        taskScreenName: options.taskScreenName,
    };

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
        // otherwise polling would compare against the submission itself.
        let baseline;
        try {
            baseline = await captureSubmissionBaseline({
                problemUrl: options.problemUrl,
                session: options.session,
            });
        } catch {
            baseline = undefined;
        }

        const deadline = Date.now() + options.timeoutSeconds * 1000;
        const url = server.authorize(options.submitUrl);
        const opened = await options.openInBrowser(url);
        if (!opened) {
            throw new Error(
                `Could not open the browser. Open this URL to finish the submission (the token works once):\n${url}`,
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
        const result = await Promise.race([server.result, sleep(remaining).then(() => undefined)]);
        if (result === undefined) {
            throw new Error(describeTimeout(options, connected, interactionPending));
        }
        if (result.status === "failed") {
            throw new Error(result.message ?? "The neoj userscript could not submit the source.");
        }

        const reportedUrl =
            result.submissionUrl !== undefined && isAtCoderUrl(result.submissionUrl)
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

function isAtCoderUrl(value: string): boolean {
    try {
        return new URL(value).hostname === "atcoder.jp";
    } catch {
        return false;
    }
}

/** The task's submissions list, used when the userscript reports no URL. */
function submissionsFallbackUrl(options: RunBridgeSubmissionOptions): string {
    return `https://atcoder.jp/contests/${options.contestId}/submissions/me?f.Task=${options.taskScreenName}`;
}
