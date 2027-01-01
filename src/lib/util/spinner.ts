import { type OutputStream, Spinner as PicoSpinner } from "picospinner";

import { createAnsiStyles, supportsColor } from "@/lib/util/ansi";
import { createOscProgress, type OscSetting } from "@/lib/util/osc";
import type { ProgressStream } from "@/lib/util/progress";

/** Frames shared by every spinner, including the progress bar's own animation. */
export const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
/** Milliseconds between spinner frame advances. */
export const SPINNER_TICK_MS = 50;

export interface SpinnerOptions {
    /** Message shown next to the animated frame. */
    text: string;
    /** Where the spinner draws; defaults to standard error. */
    stream?: ProgressStream;
    /** Defaults to whether `stream` is an interactive terminal. */
    enabled?: boolean;
    /** Emit an OS 9;4 indeterminate progress report while the spinner runs. */
    osc?: OscSetting;
}

export interface Spinner {
    /** Whether the spinner actually draws anything. */
    readonly enabled: boolean;
    /** Replace the message shown next to the animated frame. */
    setText(text: string): void;
    /** Remove the spinner line and stop animating. */
    stop(): void;
}

/**
 * Start a spinner that removes itself when `stop()` is called.
 *
 * A pipe would receive cursor-movement sequences instead of readable output, so
 * the spinner only draws on an interactive terminal. The caller prints the
 * result itself, which keeps the finished line free of the animation.
 */
export function createSpinner(options: SpinnerOptions): Spinner {
    const stream = options.stream ?? process.stderr;
    const enabled = options.enabled !== false && stream.isTTY === true;
    if (!enabled) {
        return {
            enabled: false,
            setText() {},
            stop() {},
        };
    }

    const styles = createAnsiStyles(supportsColor(stream));
    const spinner = new PicoSpinner(
        {
            text: styles.dim(options.text),
            // Color the animated frame blue instead of picospinner's default cyan.
            symbolFormatter: (symbol: string) => styles.blue(symbol),
            // picospinner types the stream as a Writable; writing is all neoj needs.
            stream: stream as unknown as OutputStream,
        },
        { colors: false, frames: SPINNER_FRAMES },
    );
    const osc = createOscProgress({
        setting: options.osc ?? false,
        stream,
    });
    osc.indeterminate();
    spinner.start();
    let stopped = false;

    return {
        enabled: true,
        setText(text) {
            if (stopped) {
                return;
            }
            spinner.setText(styles.dim(text));
        },
        stop() {
            if (stopped) {
                return;
            }
            stopped = true;
            spinner.stop();
            osc.clear();
        },
    };
}

/** Run `task` with a spinner that is removed whichever way the task settles. */
export async function withSpinner<T>(options: SpinnerOptions, task: () => Promise<T>): Promise<T> {
    const spinner = createSpinner(options);
    try {
        return await task();
    } finally {
        spinner.stop();
    }
}

export interface SpinnerSequence {
    /** Show a spinner with this message, replacing any previous one. */
    start(text: string): void;
    /** Remove the current spinner line. */
    end(): void;
}

/**
 * One spinner reused for sequential steps, such as building several programs.
 *
 * Starting a new step removes the previous line, so a caller that reports each
 * step through `start` never leaves a stale message behind.
 */
export function createSpinnerSequence(
    stream: ProgressStream,
    enabled = true,
    osc: OscSetting = false,
): SpinnerSequence {
    let current: Spinner | undefined;

    return {
        start(text) {
            current?.stop();
            current = createSpinner({ text, stream, enabled, osc });
        },
        end() {
            current?.stop();
            current = undefined;
        },
    };
}
