import { describe, expect, it } from "bun:test";

import { createOscProgress, isOscSupportedTerminal, shouldEmitOscProgress } from "@/lib/util/osc";

function createStream(isTTY: boolean) {
    let text = "";
    return {
        stream: {
            isTTY,
            write(chunk: string) {
                text += chunk;
                return true;
            },
        },
        text: () => text,
    };
}

describe("isOscSupportedTerminal", () => {
    it("recognizes the terminals listed in the configuration reference", () => {
        expect(isOscSupportedTerminal({ WT_SESSION: "abc" })).toBe(true);
        expect(isOscSupportedTerminal({ WEZTERM_PANE: "0" })).toBe(true);
        expect(isOscSupportedTerminal({ WEZTERM_UNIX_SOCKET: "sock" })).toBe(true);
        expect(isOscSupportedTerminal({ GHOSTTY_RESOURCES_DIR: "dir" })).toBe(true);
        expect(isOscSupportedTerminal({ GHOSTTY_BIN_DIR: "dir" })).toBe(true);
        expect(isOscSupportedTerminal({ KONSOLE_VERSION: "240000" })).toBe(true);
        expect(isOscSupportedTerminal({ TERM_PROGRAM: "WezTerm" })).toBe(true);
        expect(isOscSupportedTerminal({ TERM_PROGRAM: "ghostty" })).toBe(true);
        expect(isOscSupportedTerminal({ TERM_PROGRAM: "iTerm.app" })).toBe(true);
        expect(isOscSupportedTerminal({ TERM_PROGRAM: "vscode" })).toBe(true);
        expect(isOscSupportedTerminal({ VSCODE_INJECTION: "1" })).toBe(true);
        expect(isOscSupportedTerminal({ TERM: "xterm-wezterm" })).toBe(true);
        expect(isOscSupportedTerminal({ TERM: "xterm-ghostty" })).toBe(true);
        expect(isOscSupportedTerminal({ TERM: "konsole-256color" })).toBe(true);
        expect(isOscSupportedTerminal({ TERM_PROGRAM: "Windows_Terminal" }, "win32")).toBe(true);
    });

    it("does not guess for unknown terminals or empty variables", () => {
        expect(isOscSupportedTerminal({})).toBe(false);
        expect(isOscSupportedTerminal({ WT_SESSION: "" })).toBe(false);
        expect(isOscSupportedTerminal({ TERM_PROGRAM: "Apple_Terminal" })).toBe(false);
        expect(isOscSupportedTerminal({ TERM: "xterm-256color" })).toBe(false);
        expect(isOscSupportedTerminal({ TERM_PROGRAM: "Windows_Terminal" }, "linux")).toBe(false);
    });
});

describe("shouldEmitOscProgress", () => {
    const tty = { isTTY: true };
    const pipe = { isTTY: false };

    it("never emits on a pipe, even when the setting is true", () => {
        expect(shouldEmitOscProgress(true, pipe, { WT_SESSION: "abc" })).toBe(false);
        expect(shouldEmitOscProgress("auto", pipe, { WT_SESSION: "abc" })).toBe(false);
        expect(shouldEmitOscProgress(false, pipe, { WT_SESSION: "abc" })).toBe(false);
    });

    it("requires a supported terminal for auto and allows any TTY for true", () => {
        expect(shouldEmitOscProgress("auto", tty, {})).toBe(false);
        expect(shouldEmitOscProgress("auto", tty, { WT_SESSION: "abc" })).toBe(true);
        expect(shouldEmitOscProgress(true, tty, {})).toBe(true);
        expect(shouldEmitOscProgress(false, tty, { WT_SESSION: "abc" })).toBe(false);
    });
});

describe("createOscProgress", () => {
    it("writes nothing when disabled or on a non-terminal", () => {
        const disabled = createStream(true);
        const controller = createOscProgress({ setting: false, stream: disabled.stream });
        controller.percent(50);
        controller.indeterminate();
        controller.clear();
        expect(controller.enabled).toBe(false);
        expect(disabled.text()).toBe("");

        const pipe = createStream(false);
        const piped = createOscProgress({ setting: true, stream: pipe.stream });
        piped.percent(50);
        piped.clear();
        expect(piped.enabled).toBe(false);
        expect(pipe.text()).toBe("");
    });

    it("reports determinate, indeterminate, and clear states", () => {
        const capture = createStream(true);
        const controller = createOscProgress({
            setting: true,
            stream: capture.stream,
        });

        controller.percent(50);
        expect(capture.text()).toBe("\u001B]9;4;1;50\u0007");
        // The same percentage is not written twice in a row.
        controller.percent(50);
        expect(capture.text()).toBe("\u001B]9;4;1;50\u0007");
        controller.percent(120);
        expect(capture.text()).toBe("\u001B]9;4;1;50\u0007\u001B]9;4;1;100\u0007");
        controller.indeterminate();
        expect(capture.text()).toBe(
            "\u001B]9;4;1;50\u0007\u001B]9;4;1;100\u0007\u001B]9;4;3\u0007",
        );
        controller.clear();
        const cleared =
            "\u001B]9;4;1;50\u0007\u001B]9;4;1;100\u0007\u001B]9;4;3\u0007\u001B]9;4;0\u0007";
        expect(capture.text()).toBe(cleared);
        // Clearing again does not write another state 0.
        controller.clear();
        expect(capture.text()).toBe(cleared);
    });

    it("clears only when progress was drawn", () => {
        const capture = createStream(true);
        const controller = createOscProgress({ setting: true, stream: capture.stream });
        controller.clear();
        expect(capture.text()).toBe("");
    });

    it("uses auto detection with the injected environment", () => {
        const unsupported = createStream(true);
        const auto = createOscProgress({
            setting: "auto",
            stream: unsupported.stream,
            env: {},
        });
        auto.percent(25);
        expect(auto.enabled).toBe(false);
        expect(unsupported.text()).toBe("");

        const supported = createStream(true);
        const detected = createOscProgress({
            setting: "auto",
            stream: supported.stream,
            env: { WT_SESSION: "abc" },
        });
        detected.percent(25);
        expect(detected.enabled).toBe(true);
        expect(supported.text()).toBe("\u001B]9;4;1;25\u0007");
        detected.clear();
        expect(supported.text()).toBe("\u001B]9;4;1;25\u0007\u001B]9;4;0\u0007");
    });
});
