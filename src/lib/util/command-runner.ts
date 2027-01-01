/** Default cap for a single output stream; a runaway program is stopped instead of buffered forever. */
export const defaultOutputLimitBytes = 8 * 1024 * 1024;

export interface CommandOptions {
    argv: readonly string[];
    cwd: string;
    /** File whose contents are piped to the program's stdin. */
    stdinFile?: string;
    /** Text piped to the program's stdin when `stdinFile` is not set. */
    stdinText?: string;
    /** Wall-clock limit. `0` or `undefined` runs without a limit. */
    timeoutMs?: number;
    outputLimitBytes?: number;
    env?: Record<string, string | undefined>;
    /** Kills the process when aborted. */
    signal?: AbortSignal;
}

export interface CommandResult {
    argv: readonly string[];
    exitCode: number | null;
    signal: string | null;
    stdout: string;
    stderr: string;
    durationMs: number;
    maxRssBytes: number | undefined;
    timedOut: boolean;
    outputLimitExceeded: boolean;
}

/** The command could not be started at all, e.g. the executable is missing. */
export class CommandStartError extends Error {
    override name = "CommandStartError";
}

/** One line of an interactive session, already split from the raw stream. */
export interface InteractiveLine {
    direction: "judge" | "solution";
    text: string;
}

export interface InteractiveCommandOptions {
    solution: { argv: readonly string[]; cwd: string };
    interactor: { argv: readonly string[]; cwd: string };
    /** Wall-clock limit for the solution process alone. */
    solutionTimeoutMs?: number;
    /** Wall-clock limit for the whole session; both processes are killed when it expires. */
    sessionTimeoutMs: number;
    outputLimitBytes?: number;
    env?: Record<string, string | undefined>;
    /** Kills both processes when aborted. */
    signal?: AbortSignal;
}

export interface InteractiveCommandResult {
    solution: {
        exitCode: number | null;
        signal: string | null;
        timedOut: boolean;
        outputLimitExceeded: boolean;
        maxRssBytes: number | undefined;
        durationMs: number;
        stderr: string;
    };
    interactor: {
        exitCode: number | null;
        signal: string | null;
        outputLimitExceeded: boolean;
        stderr: string;
    };
    /** The whole session hit `sessionTimeoutMs` and both processes were stopped. */
    sessionTimedOut: boolean;
    transcript: readonly InteractiveLine[];
    /** Lines dropped after the transcript cap. */
    transcriptOmitted: number;
}

/** Upper bound on stored transcript lines; the byte cap already bounds each line. */
const defaultTranscriptLineLimit = 10_000;

interface WritablePipe {
    write(chunk: string): unknown;
    flush(): Promise<number>;
    end(): unknown;
}

interface KillableProcess {
    readonly pid: number;
    readonly exitCode: number | null;
    kill(signal?: number): void;
}

function killDirectly(process_: KillableProcess): void {
    try {
        process_.kill(9);
    } catch {
        // The process already exited.
    }
}

/**
 * Kill a process and its descendants.
 *
 * On Windows a command can be a launcher (for example a Python wrapper) that
 * starts the real program as a child. Killing only the launcher can leave the
 * child behind holding the output pipes open, so the run never finishes.
 */
function killProcessTree(process_: KillableProcess): void {
    if (process_.exitCode !== null) {
        return;
    }
    if (process.platform !== "win32") {
        killDirectly(process_);
        return;
    }

    let taskkill: Bun.Subprocess<"ignore", "ignore", "ignore">;
    try {
        taskkill = Bun.spawn(["taskkill", "/PID", String(process_.pid), "/T", "/F"], {
            stdin: "ignore",
            stdout: "ignore",
            stderr: "ignore",
        });
    } catch {
        killDirectly(process_);
        return;
    }
    void taskkill.exited.then(
        (exitCode) => {
            if (exitCode !== 0) {
                killDirectly(process_);
            }
        },
        () => killDirectly(process_),
    );
}

/** Exit status Bun reports when it terminates a process with SIGKILL. */
const sigkillExitCode = 137;

function endQuietly(pipe: WritablePipe | undefined): void {
    if (pipe === undefined) {
        return;
    }
    try {
        pipe.end();
    } catch {
        // The pipe is already closed.
    }
}

class Transcript {
    readonly lines: InteractiveLine[] = [];
    omitted = 0;

    constructor(private readonly limit: number) {}

    push(direction: InteractiveLine["direction"], text: string): void {
        if (this.lines.length < this.limit) {
            this.lines.push({ direction, text });
        } else {
            this.omitted += 1;
        }
    }
}

interface PumpOptions {
    limit: number;
    destinationExit: Promise<unknown>;
    isDestinationClosed: () => boolean;
    onOverflow: () => void;
    transcript: Transcript;
    direction: InteractiveLine["direction"];
}

/** Relay one stream into the other process, closing it at EOF. */
async function pumpStream(
    from: ReadableStream<Uint8Array> | undefined,
    to: WritablePipe | undefined,
    options: PumpOptions,
): Promise<void> {
    if (from === undefined || to === undefined) {
        return;
    }

    const reader = from.getReader();
    const decoder = new TextDecoder();
    let pending = "";
    let size = 0;
    let overflow = false;
    // Once the other program exits, the relay stops but the stream keeps being
    // drained: cancelling it would hand the writer an EPIPE it cannot handle.
    let relaying = true;

    const flushLines = (final: boolean) => {
        while (true) {
            const index = pending.indexOf("\n");
            if (index < 0) {
                break;
            }
            options.transcript.push(options.direction, pending.slice(0, index).replace(/\r$/u, ""));
            pending = pending.slice(index + 1);
        }
        if (final && pending !== "") {
            options.transcript.push(options.direction, pending.replace(/\r$/u, ""));
            pending = "";
        }
    };

    const relay = async (text: string): Promise<void> => {
        if (!relaying || options.isDestinationClosed()) {
            relaying = false;
            return;
        }

        try {
            // Bun returns a promise when its write buffer is full; that promise
            // rejects with EPIPE once the reader has exited, and an unhandled
            // rejection would abort the whole run instead of just this relay.
            await Promise.race([to.write(text) as unknown, options.destinationExit]);
            await Promise.race([to.flush(), options.destinationExit]);
        } catch {
            relaying = false;
            return;
        }

        if (options.isDestinationClosed()) {
            relaying = false;
        }
    };

    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) {
                break;
            }

            const nextSize = size + value.byteLength;
            if (nextSize > options.limit) {
                const allowed = Math.max(0, options.limit - size);
                pending += decoder.decode(value.subarray(0, allowed), { stream: true });
                flushLines(false);
                overflow = true;
                options.onOverflow();
                break;
            }

            size = nextSize;
            const text = decoder.decode(value, { stream: true });
            pending += text;
            flushLines(false);

            if (text !== "") {
                await relay(text);
            }
        }

        pending += decoder.decode();
        flushLines(true);
    } catch {
        // A cancelled stream or a closed pipe ends the relay. The verdict comes
        // from the exit codes, so this must not surface as an unhandled error.
        relaying = false;
    } finally {
        try {
            await reader.cancel();
        } catch {
            // The stream is already closed.
        }
        if (relaying && !overflow) {
            endQuietly(to);
        }
    }
}

/**
 * Run a solution and an interactor at the same time, relaying each one's
 * standard output into the other's standard input.
 *
 * Both sides are stopped when the session limit expires, when either output
 * stream floods the cap, or when the solution hits its own time limit.
 */
export async function runInteractiveCommand(
    options: InteractiveCommandOptions,
): Promise<InteractiveCommandResult> {
    if (options.solution.argv.length === 0 || options.interactor.argv.length === 0) {
        throw new CommandStartError("Cannot run an empty command.");
    }

    const limit = options.outputLimitBytes ?? defaultOutputLimitBytes;
    const startedAt = performance.now();
    let solutionTimedOut = false;
    let sessionTimedOut = false;
    let solutionOutputLimitExceeded = false;
    let interactorOutputLimitExceeded = false;

    const spawn = (
        argv: readonly string[],
        cwd: string,
    ): Bun.Subprocess<"pipe", "pipe", "pipe"> => {
        try {
            return Bun.spawn([...argv], {
                cwd,
                stdin: "pipe",
                stdout: "pipe",
                stderr: "pipe",
                env: options.env ?? process.env,
            });
        } catch (error) {
            throw new CommandStartError(
                `Failed to start "${argv[0]}": ${error instanceof Error ? error.message : String(error)}`,
                { cause: error },
            );
        }
    };

    const solution = spawn(options.solution.argv, options.solution.cwd);
    let interactor: Bun.Subprocess<"pipe", "pipe", "pipe">;
    try {
        interactor = spawn(options.interactor.argv, options.interactor.cwd);
    } catch (error) {
        killProcessTree(solution);
        throw error;
    }

    let solutionClosed = false;
    let interactorClosed = false;
    let solutionDurationMs = 0;
    let solutionTimer: ReturnType<typeof setTimeout> | undefined;
    // The pumps close the other stdin at EOF, after the last buffered bytes.
    // These promises only mark a dead destination so a write cannot hang.
    const solutionExit = solution.exited.then((code) => {
        solutionClosed = true;
        solutionDurationMs = performance.now() - startedAt;
        // The solution's own limit only covers the solution, so stop it as soon
        // as the process is gone; the interactor may legitimately run longer
        // while it drains the last output.
        if (solutionTimer !== undefined) {
            clearTimeout(solutionTimer);
            solutionTimer = undefined;
        }
        return code;
    });
    const interactorExit = interactor.exited.then((code) => {
        interactorClosed = true;
        return code;
    });

    let solutionKilled = false;
    let interactorKilled = false;
    const killBoth = () => {
        if (!solutionKilled && !solutionClosed) {
            solutionKilled = true;
            killProcessTree(solution);
        }
        if (!interactorKilled && !interactorClosed) {
            interactorKilled = true;
            killProcessTree(interactor);
        }
    };

    const onAbort = () => killBoth();
    if (options.signal !== undefined) {
        if (options.signal.aborted) {
            killBoth();
        } else {
            options.signal.addEventListener("abort", onAbort, { once: true });
        }
    }

    const solutionTimerValue =
        options.solutionTimeoutMs !== undefined && options.solutionTimeoutMs > 0
            ? setTimeout(() => {
                  solutionTimedOut = true;
                  // Stop the interactor too: it would otherwise wait for input
                  // that can no longer arrive until the session limit expires.
                  killBoth();
              }, options.solutionTimeoutMs)
            : undefined;
    solutionTimer = solutionTimerValue;
    // The solution may already be gone by the time the timer was created.
    if (solutionClosed && solutionTimerValue !== undefined) {
        clearTimeout(solutionTimerValue);
        solutionTimer = undefined;
    }
    const sessionTimer =
        options.sessionTimeoutMs > 0
            ? setTimeout(() => {
                  sessionTimedOut = true;
                  killBoth();
              }, options.sessionTimeoutMs)
            : undefined;

    const transcript = new Transcript(defaultTranscriptLineLimit);
    const onSolutionOverflow = () => {
        solutionOutputLimitExceeded = true;
        killBoth();
    };
    const onInteractorOverflow = () => {
        interactorOutputLimitExceeded = true;
        killBoth();
    };

    const solutionStderr = captureStream(solution.stderr, limit, onSolutionOverflow);
    const interactorStderr = captureStream(interactor.stderr, limit, onInteractorOverflow);
    const solutionToInteractor = pumpStream(
        solution.stdout,
        interactor.stdin as unknown as WritablePipe,
        {
            limit,
            destinationExit: interactorExit,
            isDestinationClosed: () => interactorClosed,
            onOverflow: onSolutionOverflow,
            transcript,
            direction: "solution",
        },
    );
    const interactorToSolution = pumpStream(
        interactor.stdout,
        solution.stdin as unknown as WritablePipe,
        {
            limit,
            destinationExit: solutionExit,
            isDestinationClosed: () => solutionClosed,
            onOverflow: onInteractorOverflow,
            transcript,
            direction: "judge",
        },
    );

    let solutionExitCode: number | null = null;
    let interactorExitCode: number | null = null;
    try {
        [, , solutionExitCode, interactorExitCode] = await Promise.all([
            solutionToInteractor,
            interactorToSolution,
            solutionExit,
            interactorExit,
        ]);
    } finally {
        options.signal?.removeEventListener("abort", onAbort);
        if (solutionTimer !== undefined) {
            clearTimeout(solutionTimer);
        }
        if (sessionTimer !== undefined) {
            clearTimeout(sessionTimer);
        }
        // Never leave a child behind: a leaked process keeps its working
        // directory open, which makes the caller's cleanup fail on Windows.
        killBoth();
        await Promise.allSettled([solutionExit, interactorExit]);
    }

    const durationMs = solutionDurationMs > 0 ? solutionDurationMs : performance.now() - startedAt;
    const [solutionStderrResult, interactorStderrResult] = await Promise.all([
        solutionStderr,
        interactorStderr,
    ]);

    let maxRssBytes: number | undefined;
    try {
        const usage = solution.resourceUsage();
        if (usage !== undefined && typeof usage.maxRSS === "number" && usage.maxRSS > 0) {
            maxRssBytes = usage.maxRSS;
        }
    } catch {
        // Resource usage is unavailable on some platforms; the limit is skipped.
    }

    return {
        solution: {
            exitCode: solutionKilled ? sigkillExitCode : solutionExitCode,
            signal: solutionKilled
                ? "SIGKILL"
                : solution.signalCode === null
                  ? null
                  : String(solution.signalCode),
            timedOut: solutionTimedOut,
            outputLimitExceeded: solutionOutputLimitExceeded || solutionStderrResult.overflow,
            maxRssBytes,
            durationMs,
            stderr: solutionStderrResult.text,
        },
        interactor: {
            exitCode: interactorKilled ? sigkillExitCode : interactorExitCode,
            signal: interactorKilled
                ? "SIGKILL"
                : interactor.signalCode === null
                  ? null
                  : String(interactor.signalCode),
            outputLimitExceeded: interactorOutputLimitExceeded || interactorStderrResult.overflow,
            stderr: interactorStderrResult.text,
        },
        sessionTimedOut,
        transcript: transcript.lines,
        transcriptOmitted: transcript.omitted,
    };
}

interface CapturedStream {
    text: string;
    overflow: boolean;
}

async function captureStream(
    stream: ReadableStream<Uint8Array> | undefined,
    limit: number,
    onOverflow: () => void,
): Promise<CapturedStream> {
    if (stream === undefined) {
        return { text: "", overflow: false };
    }

    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let text = "";
    let size = 0;
    let overflow = false;

    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) {
                break;
            }

            const nextSize = size + value.byteLength;
            if (nextSize > limit) {
                const allowed = Math.max(0, limit - size);
                text += decoder.decode(value.subarray(0, allowed), { stream: true });
                overflow = true;
                onOverflow();
                await reader.cancel();
                break;
            }

            size = nextSize;
            text += decoder.decode(value, { stream: true });
        }
    } finally {
        text += decoder.decode();
    }

    return { text, overflow };
}

/**
 * Run one command without a shell, capturing both output streams.
 *
 * The process is killed when it exceeds the time limit or floods an output
 * stream, so a single test case cannot stall or exhaust the CLI.
 */
export async function runCommand(options: CommandOptions): Promise<CommandResult> {
    if (options.argv.length === 0) {
        throw new CommandStartError("Cannot run an empty command.");
    }

    const limit = options.outputLimitBytes ?? defaultOutputLimitBytes;
    const startedAt = performance.now();
    let timedOut = false;
    let outputLimitExceeded = false;

    const stdin =
        options.stdinFile !== undefined
            ? Bun.file(options.stdinFile)
            : options.stdinText === undefined
              ? "ignore"
              : new Blob([options.stdinText]);

    let process_: Bun.Subprocess<"ignore", "pipe", "pipe">;
    try {
        process_ = Bun.spawn([...options.argv], {
            cwd: options.cwd,
            stdin,
            stdout: "pipe",
            stderr: "pipe",
            env: options.env ?? process.env,
        });
    } catch (error) {
        throw new CommandStartError(
            `Failed to start "${options.argv[0]}": ${error instanceof Error ? error.message : String(error)}`,
            { cause: error },
        );
    }

    let killedByUs = false;
    const terminate = () => {
        if (killedByUs || process_.exitCode !== null) {
            return;
        }
        killedByUs = true;
        killProcessTree(process_);
    };

    const onAbort = () => terminate();
    if (options.signal !== undefined) {
        if (options.signal.aborted) {
            terminate();
        } else {
            options.signal.addEventListener("abort", onAbort, { once: true });
        }
    }

    const timer =
        options.timeoutMs !== undefined && options.timeoutMs > 0
            ? setTimeout(() => {
                  timedOut = true;
                  terminate();
              }, options.timeoutMs)
            : undefined;

    const onOverflow = () => {
        outputLimitExceeded = true;
        terminate();
    };

    const stdout = captureStream(process_.stdout, limit, onOverflow);
    const stderr = captureStream(process_.stderr, limit, onOverflow);

    let exitCode: number | null;
    try {
        exitCode = await process_.exited;
    } finally {
        if (timer !== undefined) {
            clearTimeout(timer);
        }
        options.signal?.removeEventListener("abort", onAbort);
    }

    const [stdoutResult, stderrResult] = await Promise.all([stdout, stderr]);
    const durationMs = performance.now() - startedAt;

    let maxRssBytes: number | undefined;
    try {
        const usage = process_.resourceUsage();
        if (usage !== undefined && typeof usage.maxRSS === "number" && usage.maxRSS > 0) {
            maxRssBytes = usage.maxRSS;
        }
    } catch {
        // Resource usage is unavailable on some platforms; the limit is skipped.
    }

    return {
        argv: options.argv,
        exitCode: killedByUs ? sigkillExitCode : exitCode,
        signal: killedByUs
            ? "SIGKILL"
            : process_.signalCode === null
              ? null
              : String(process_.signalCode),
        stdout: stdoutResult.text,
        stderr: stderrResult.text,
        durationMs,
        maxRssBytes,
        timedOut,
        outputLimitExceeded: outputLimitExceeded || stdoutResult.overflow || stderrResult.overflow,
    };
}
