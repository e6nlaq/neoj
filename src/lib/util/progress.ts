import { createAnsiStyles } from "@/lib/util/ansi";
import { createOscProgress, type OscSetting } from "@/lib/util/osc";
import { SPINNER_FRAMES, SPINNER_TICK_MS } from "@/lib/util/spinner";

/** The subset of a writable stream the progress bar needs. */
export interface ProgressStream {
    write(chunk: string): unknown;
    isTTY?: boolean;
    columns?: number;
}

export interface ProgressBarOptions {
    total: number;
    label?: string;
    stream?: ProgressStream;
    /** Draw the bar even though `--no-progress` was passed. */
    enabled?: boolean;
    /** Emit OSC 9;4 progress reports while the bar is enabled. */
    osc?: OscSetting;
    /** Environment used to detect supported terminals for `osc = "auto"`. */
    env?: NodeJS.ProcessEnv;
    /** Monotonic clock in milliseconds; injectable for deterministic tests. */
    now?: () => number;
}

export interface ProgressBar {
    readonly enabled: boolean;
    /** Redraw the bar with an absolute progress count. */
    update(done: number, detail?: string): void;
    /** Add one to the current progress count. */
    advance(detail?: string): void;
    /** Write a line without breaking the bar; plain output when disabled. */
    line(text: string): void;
    /** Erase the bar so the final report starts on a clean line. */
    finish(): void;
}

const minimumBarWidth = 10;
const maximumBarWidth = 30;

/** Render a remaining duration as `42s`, `1m23s`, or `1h02m`. */
export function formatEta(remainingMs: number): string {
    const totalSeconds = Math.max(0, Math.round(remainingMs / 1000));
    if (totalSeconds < 60) {
        return `${totalSeconds}s`;
    }
    const minutes = Math.floor(totalSeconds / 60);
    if (minutes < 60) {
        return `${minutes}m${String(totalSeconds % 60).padStart(2, "0")}s`;
    }
    const hours = Math.floor(minutes / 60);
    return `${hours}h${String(minutes % 60).padStart(2, "0")}m`;
}

/**
 * A single-line progress bar on stderr. Callers keep their own counters and
 * pass them through `detail`; this helper only knows about `done` and `total`.
 */
export function createProgressBar(options: ProgressBarOptions): ProgressBar {
    const stream = options.stream ?? process.stderr;
    const label = options.label === undefined ? "" : `${options.label} `;
    const total = Math.max(0, options.total);
    const enabled = options.enabled !== false && stream.isTTY === true;
    const osc = createOscProgress({
        setting: enabled ? (options.osc ?? false) : false,
        stream,
        ...(options.env === undefined ? {} : { env: options.env }),
    });
    const styles = createAnsiStyles(enabled);
    const now = options.now ?? (() => performance.now());
    const startedAtMs = now();
    let done = 0;
    let detail: string | undefined;
    let drawn = false;
    let frameIndex = 0;
    let timer: ReturnType<typeof setInterval> | undefined;
    // Fixed at each progress update so the spinner's redraws count down to it
    // instead of recomputing a new finish time on every frame.
    let estimatedFinishAtMs: number | undefined;

    function updateEstimate(): void {
        // The rate estimate needs at least one finished item, and nothing is
        // left to estimate once every item is done.
        if (done > 0 && done < total) {
            const currentMs = now();
            const elapsedMs = currentMs - startedAtMs;
            estimatedFinishAtMs = currentMs + (elapsedMs / done) * (total - done);
        } else {
            estimatedFinishAtMs = undefined;
        }
    }

    function render(): string {
        const columns = stream.columns === undefined ? 80 : Math.max(20, stream.columns);
        const ratio = total === 0 ? 1 : Math.min(1, done / total);
        const counter = `${done}/${total}`;
        const parts: string[] = [];
        if (detail !== undefined && detail !== "") {
            parts.push(detail);
        }
        if (estimatedFinishAtMs !== undefined) {
            parts.push(`eta ${formatEta(estimatedFinishAtMs - now())}`);
        }
        const suffix = parts.length === 0 ? "" : ` ${parts.join(" ")}`;
        // The spinner frame and its trailing space occupy two columns.
        const fixedWidth = 2 + label.length + counter.length + suffix.length + 6;
        const barWidth = Math.max(minimumBarWidth, Math.min(maximumBarWidth, columns - fixedWidth));
        const filled = Math.round(ratio * barWidth);

        const bar = `${styles.green("█".repeat(filled))}${styles.dim("░".repeat(barWidth - filled))}`;
        const frame = styles.blue(SPINNER_FRAMES[frameIndex]!);
        return `\r${frame} ${label}[${bar}] ${counter}${suffix}\u001B[K`;
    }

    function startTimer(): void {
        if (timer !== undefined) {
            return;
        }

        timer = setInterval(() => {
            frameIndex = (frameIndex + 1) % SPINNER_FRAMES.length;
            redraw(false);
        }, SPINNER_TICK_MS);
        timer.unref?.();
    }

    function redraw(reportOsc = true): void {
        if (!enabled) {
            return;
        }

        stream.write(render());
        if (reportOsc) {
            const ratio = total === 0 ? 1 : Math.min(1, done / total);
            osc.percent(ratio * 100);
        }
        drawn = true;
        startTimer();
    }

    return {
        enabled,
        update(nextDone, nextDetail) {
            done = Math.max(0, Math.min(total, nextDone));
            detail = nextDetail;
            updateEstimate();
            redraw();
        },
        advance(nextDetail) {
            done = Math.min(total, done + 1);
            detail = nextDetail;
            updateEstimate();
            redraw();
        },
        line(text) {
            if (!enabled) {
                stream.write(`${text}\n`);
                return;
            }

            stream.write(`\r\u001B[K${text}\n`);
            redraw();
        },
        finish() {
            if (timer !== undefined) {
                clearInterval(timer);
                timer = undefined;
            }
            if (enabled && drawn) {
                stream.write("\r\u001B[K");
            }
            osc.clear();
            drawn = false;
            estimatedFinishAtMs = undefined;
        },
    };
}
