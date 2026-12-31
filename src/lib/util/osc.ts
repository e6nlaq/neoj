import type { ProgressStream } from "@/lib/util/progress";

/** How `[progress].osc` decides whether to emit OSC 9;4 progress reports. */
export type OscSetting = "auto" | boolean;

/** The OSC 9;4 state: 0 clears, 1 is determinate, 3 is indeterminate. */
export type OscState = 0 | 1 | 3;

/**
 * Whether the terminal advertised by `env` is known to support OSC 9;4.
 *
 * ANSI environments cannot be probed reliably, so `"auto"` only enables the
 * sequence for terminals whose environment variables identify them. Other
 * terminals can opt in with `[progress].osc = true`.
 */
export function isOscSupportedTerminal(
    env: NodeJS.ProcessEnv = process.env,
    platform: NodeJS.Platform = process.platform,
): boolean {
    if (env.WT_SESSION !== undefined && env.WT_SESSION !== "") {
        return true;
    }
    if (
        (env.WEZTERM_PANE !== undefined && env.WEZTERM_PANE !== "") ||
        (env.WEZTERM_UNIX_SOCKET !== undefined && env.WEZTERM_UNIX_SOCKET !== "")
    ) {
        return true;
    }
    if (
        (env.GHOSTTY_RESOURCES_DIR !== undefined && env.GHOSTTY_RESOURCES_DIR !== "") ||
        (env.GHOSTTY_BIN_DIR !== undefined && env.GHOSTTY_BIN_DIR !== "")
    ) {
        return true;
    }
    if (env.KONSOLE_VERSION !== undefined && env.KONSOLE_VERSION !== "") {
        return true;
    }

    const termProgram = env.TERM_PROGRAM?.trim().toLowerCase();
    if (
        termProgram === "wezterm" ||
        termProgram === "ghostty" ||
        termProgram === "iterm.app" ||
        termProgram === "vscode"
    ) {
        return true;
    }
    if (env.VSCODE_INJECTION !== undefined && env.VSCODE_INJECTION !== "") {
        return true;
    }

    const term = env.TERM?.trim().toLowerCase() ?? "";
    if (term.includes("wezterm") || term.includes("ghostty") || term.includes("konsole")) {
        return true;
    }

    return platform === "win32" && termProgram === "windows_terminal";
}

/** Resolve whether OSC 9;4 should be written for a stream. */
export function shouldEmitOscProgress(
    setting: OscSetting,
    stream: Pick<ProgressStream, "isTTY">,
    env: NodeJS.ProcessEnv = process.env,
): boolean {
    if (setting === false) {
        return false;
    }
    if (stream.isTTY !== true) {
        return false;
    }
    if (setting === true) {
        return true;
    }

    return isOscSupportedTerminal(env);
}

export interface OscProgressOptions {
    setting?: OscSetting;
    stream?: ProgressStream;
    env?: NodeJS.ProcessEnv;
}

export interface OscProgress {
    readonly enabled: boolean;
    /** Show the indeterminate state (state 3), such as while compiling. */
    indeterminate(): void;
    /** Show a determinate percentage (state 1, 0-100). */
    percent(percent: number): void;
    /** Clear the terminal progress indicator (state 0). */
    clear(): void;
}

interface ActiveOscProgress {
    clear(): void;
}

const activeControllers = new Set<ActiveOscProgress>();
let signalHooksInstalled = false;

function clearAllActiveProgress(): void {
    for (const controller of activeControllers) {
        controller.clear();
    }
}

function installSignalHooks(): void {
    if (signalHooksInstalled) {
        return;
    }
    signalHooksInstalled = true;

    process.on("exit", clearAllActiveProgress);
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
        const handler = (): void => {
            clearAllActiveProgress();
            // When the command installed its own listener, leave the exit code
            // and cleanup to it. Otherwise restore the default behavior.
            if (process.listenerCount(signal) > 1) {
                return;
            }
            process.off(signal, handler);
            if (process.platform !== "win32") {
                process.kill(process.pid, signal);
            } else {
                process.exit(signal === "SIGINT" ? 130 : 143);
            }
        };
        process.on(signal, handler);
    }
}

function formatOscSequence(state: OscState, percent?: number): string {
    if (state === 0) {
        return "\u001B]9;4;0\u0007";
    }
    if (state === 1) {
        const value = Math.max(0, Math.min(100, Math.round(percent ?? 0)));
        return `\u001B]9;4;1;${value}\u0007`;
    }

    return "\u001B]9;4;3\u0007";
}

/**
 * Create an OSC 9;4 progress reporter on `stream`.
 *
 * Nothing is written unless the setting, the TTY check, and (for `"auto"`) the
 * terminal check all allow it. A clear is always emitted when the controller
 * had previously reported progress, and active controllers are cleared on
 * process exit or interrupt signals.
 */
export function createOscProgress(options: OscProgressOptions = {}): OscProgress {
    const stream = options.stream ?? process.stderr;
    const env = options.env ?? process.env;
    const setting = options.setting ?? false;
    const enabled = shouldEmitOscProgress(setting, stream, env);
    let drawnState: OscState = 0;
    let lastSequence = "";

    const clear = (): void => {
        activeControllers.delete(controller);
        if (!enabled || drawnState === 0) {
            drawnState = 0;
            return;
        }
        drawnState = 0;
        lastSequence = formatOscSequence(0);
        stream.write(lastSequence);
    };

    const controller: OscProgress = {
        enabled,
        indeterminate() {
            if (!enabled) {
                return;
            }
            activeControllers.add(controller);
            const sequence = formatOscSequence(3);
            drawnState = 3;
            lastSequence = sequence;
            stream.write(sequence);
        },
        percent(percent) {
            if (!enabled) {
                return;
            }
            activeControllers.add(controller);
            const sequence = formatOscSequence(1, percent);
            if (sequence === lastSequence) {
                return;
            }
            drawnState = 1;
            lastSequence = sequence;
            stream.write(sequence);
        },
        clear,
    };

    if (enabled) {
        installSignalHooks();
    }

    return controller;
}
