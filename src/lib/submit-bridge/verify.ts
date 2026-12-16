import { AtCoderClient } from "@neoj/api/atcoder";

export interface SubmissionBaseline {
    client: AtCoderClient;
    /**
     * The newest submission before the browser started, or `undefined` when
     * the history was read and confirmed empty.
     */
    submissionId: string | undefined;
}

/**
 * Read the newest submission before the browser takes over.
 *
 * Returns `undefined` when the saved session is not usable or the history
 * cannot be read, so verification is skipped instead of risking an old
 * submission being mistaken for a new one.
 */
export async function captureSubmissionBaseline(options: {
    problemUrl: string;
    session: string | undefined;
}): Promise<SubmissionBaseline | undefined> {
    if (options.session === undefined) {
        return undefined;
    }

    const client = new AtCoderClient();
    if (!(await client.login(options.session))) {
        return undefined;
    }

    try {
        const latest = await client.getLatestSubmissionStrict(options.problemUrl);
        return { client, submissionId: latest?.submissionId };
    } catch {
        return undefined;
    }
}

/** Poll the task's submissions until an ID other than the baseline appears. */
export async function waitForNewSubmission(options: {
    baseline: SubmissionBaseline;
    problemUrl: string;
    timeoutMs: number;
    intervalMs?: number;
    sleep?: (milliseconds: number) => Promise<void>;
}): Promise<{ submissionId: string; submissionUrl: string } | undefined> {
    const intervalMs = options.intervalMs ?? 3000;
    const sleep =
        options.sleep ??
        ((milliseconds: number) =>
            new Promise<void>((resolve) => {
                setTimeout(resolve, milliseconds);
            }));
    const deadline = Date.now() + options.timeoutMs;

    for (;;) {
        try {
            const latest = await options.baseline.client.getLatestSubmissionStrict(
                options.problemUrl,
            );
            if (
                latest?.submissionId !== undefined &&
                latest.submissionId !== options.baseline.submissionId
            ) {
                return { submissionId: latest.submissionId, submissionUrl: latest.submissionUrl };
            }
        } catch {
            // A transient network/HTTP error while the browser already made the
            // submission must not fail verification; keep polling until the
            // deadline and let the caller fall back to the reported URL.
        }

        if (Date.now() + intervalMs > deadline) {
            return undefined;
        }
        await sleep(intervalMs);
    }
}
