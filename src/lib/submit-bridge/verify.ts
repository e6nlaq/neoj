import { AtCoderClient } from "@neoj/api/atcoder";

export interface SubmissionBaseline {
    client: AtCoderClient;
    /** The newest submission before the browser started, when known. */
    submissionId: string | undefined;
}

/**
 * Read the newest submission before the browser takes over.
 *
 * Returns `undefined` when the saved session is not usable, so verification is
 * skipped instead of failing the submission the browser already made.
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

    const latest = await client.getLatestSubmission(options.problemUrl);
    return { client, submissionId: latest?.submissionId };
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
        const latest = await options.baseline.client.getLatestSubmission(options.problemUrl);
        if (
            latest?.submissionId !== undefined &&
            latest.submissionId !== options.baseline.submissionId
        ) {
            return { submissionId: latest.submissionId, submissionUrl: latest.submissionUrl };
        }

        if (Date.now() + intervalMs > deadline) {
            return undefined;
        }
        await sleep(intervalMs);
    }
}
