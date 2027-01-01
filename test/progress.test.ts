import { describe, expect, it } from "bun:test";

import { createProgressBar, formatEta } from "@/lib/util/progress";

function createStream(options: { isTTY?: boolean; columns?: number } = {}) {
    let text = "";
    return {
        stream: {
            write(chunk: string) {
                text += chunk;
                return true;
            },
            ...options,
        },
        text: () => text,
    };
}

interface MockInterval {
    callback: () => void;
    cleared: boolean;
    unrefed: boolean;
    unref(): void;
}

function withMockIntervals(run: (intervals: MockInterval[]) => void): void {
    const intervals: MockInterval[] = [];
    const originalSetInterval = globalThis.setInterval;
    const originalClearInterval = globalThis.clearInterval;
    globalThis.setInterval = ((callback: () => void) => {
        const handle: MockInterval = {
            callback,
            cleared: false,
            unrefed: false,
            unref() {
                handle.unrefed = true;
            },
        };
        intervals.push(handle);
        return handle;
    }) as unknown as typeof setInterval;
    globalThis.clearInterval = ((handle: MockInterval) => {
        handle.cleared = true;
    }) as unknown as typeof clearInterval;
    try {
        run(intervals);
    } finally {
        globalThis.setInterval = originalSetInterval;
        globalThis.clearInterval = originalClearInterval;
    }
}

describe("createProgressBar", () => {
    it("stays silent on a non-terminal stream", () => {
        const capture = createStream({ isTTY: false });
        const bar = createProgressBar({ total: 2, stream: capture.stream });

        expect(bar.enabled).toBe(false);
        bar.update(1);
        bar.advance();
        bar.finish();
        expect(capture.text()).toBe("");

        bar.line("sample-1 AC");
        expect(capture.text()).toBe("sample-1 AC\n");
    });

    it("draws and clears a single line on a terminal", () => {
        const capture = createStream({ isTTY: true, columns: 80 });
        const bar = createProgressBar({ total: 4, label: "Testing", stream: capture.stream });

        expect(bar.enabled).toBe(true);
        bar.update(2, "pass 2 fail 0");
        expect(capture.text()).toContain("Testing");
        expect(capture.text()).toContain("2/4");
        expect(capture.text()).toContain("pass 2 fail 0");
        expect(capture.text().startsWith("\r")).toBe(true);

        bar.finish();
        expect(capture.text().endsWith("\r\u001B[K")).toBe(true);
    });

    it("prints a line above the bar and redraws it", () => {
        const capture = createStream({ isTTY: true, columns: 80 });
        const bar = createProgressBar({ total: 2, stream: capture.stream });
        bar.update(1);

        const before = capture.text().length;
        bar.line("note");

        const written = capture.text().slice(before);
        expect(written.startsWith("\r\u001B[Knote\n")).toBe(true);
        expect(written).toContain("1/2");
    });

    it("can be disabled explicitly", () => {
        const capture = createStream({ isTTY: true, columns: 80 });
        const bar = createProgressBar({ total: 2, stream: capture.stream, enabled: false });

        expect(bar.enabled).toBe(false);
    });

    it("emits determinate OSC 9;4 progress only when enabled", () => {
        const withOsc = createStream({ isTTY: true, columns: 80 });
        const bar = createProgressBar({
            total: 4,
            stream: withOsc.stream,
            osc: true,
        });
        bar.update(2);
        expect(withOsc.text()).toContain("\u001B]9;4;1;50\u0007");
        bar.finish();
        expect(withOsc.text()).toContain("\u001B]9;4;0\u0007");

        const withoutOsc = createStream({ isTTY: true, columns: 80 });
        const plain = createProgressBar({ total: 4, stream: withoutOsc.stream });
        plain.update(2);
        plain.finish();
        expect(withoutOsc.text()).not.toContain("\u001B]9;4;");

        const disabled = createStream({ isTTY: true, columns: 80 });
        const hidden = createProgressBar({
            total: 4,
            stream: disabled.stream,
            enabled: false,
            osc: true,
        });
        hidden.update(2);
        hidden.finish();
        expect(disabled.text()).toBe("");
    });

    it("shows an animated spinner before the label and stops it on finish", () => {
        withMockIntervals((intervals) => {
            const capture = createStream({ isTTY: true, columns: 80 });
            const bar = createProgressBar({ total: 2, label: "Testing", stream: capture.stream });
            bar.update(0, "pass 0 fail 0");

            expect(intervals).toHaveLength(1);
            expect(intervals[0]!.unrefed).toBe(true);
            const first = capture.text();
            expect(first.startsWith("\r\u001B[34m⠋\u001B[0m Testing [")).toBe(true);
            expect(first).toContain("pass 0 fail 0");

            intervals[0]!.callback();
            const second = capture.text().slice(first.length);
            expect(second).toContain("⠙");
            expect(second).toContain("0/2");
            expect(second).toContain("pass 0 fail 0");

            bar.update(1, "pass 1 fail 0");
            intervals[0]!.callback();
            const third = capture.text().slice(first.length + second.length);
            expect(third).toContain("⠙");
            expect(third).toContain("⠹");
            expect(third).toContain("pass 1 fail 0");

            bar.finish();
            expect(intervals[0]!.cleared).toBe(true);
        });
    });

    it("does not animate the spinner when the bar is hidden", () => {
        withMockIntervals((intervals) => {
            const pipe = createStream({ isTTY: false, columns: 80 });
            const piped = createProgressBar({ total: 2, stream: pipe.stream });
            piped.update(0);
            piped.finish();

            const capture = createStream({ isTTY: true, columns: 80 });
            const disabled = createProgressBar({
                total: 2,
                stream: capture.stream,
                enabled: false,
            });
            disabled.update(0);
            disabled.finish();

            expect(intervals).toEqual([]);
        });
    });

    it("does not emit OSC into a pipe", () => {
        const capture = createStream({ isTTY: false, columns: 80 });
        const bar = createProgressBar({ total: 4, stream: capture.stream, osc: true });
        bar.update(2);
        bar.finish();
        expect(capture.text()).toBe("");
    });

    describe("eta", () => {
        it("formats compact durations", () => {
            expect(formatEta(0)).toBe("0s");
            expect(formatEta(41_400)).toBe("41s");
            expect(formatEta(83_000)).toBe("1m23s");
            expect(formatEta(3_720_000)).toBe("1h02m");
        });

        it("stays hidden before the first item finishes", () => {
            const capture = createStream({ isTTY: true, columns: 80 });
            const bar = createProgressBar({ total: 4, stream: capture.stream });
            bar.update(0);
            expect(capture.text()).toContain("0/4");
            expect(capture.text()).not.toContain("eta");
        });

        it("shows the rate-based estimate after the first item", () => {
            let now = 0;
            const capture = createStream({ isTTY: true, columns: 80 });
            const bar = createProgressBar({ total: 4, stream: capture.stream, now: () => now });
            now = 10_000;
            bar.update(2);
            // 10s elapsed for 2/4 leaves an estimated 10s remaining.
            expect(capture.text()).toContain("eta 10s");
        });

        it("counts down to the estimated finish and stops at 0s", () => {
            withMockIntervals((intervals) => {
                let now = 0;
                const capture = createStream({ isTTY: true, columns: 80 });
                const bar = createProgressBar({
                    total: 4,
                    stream: capture.stream,
                    now: () => now,
                });
                const lastFrame = () => capture.text().slice(capture.text().lastIndexOf("\r"));

                now = 10_000;
                bar.update(2);
                expect(lastFrame()).toContain("eta 10s");

                now = 15_000;
                intervals[0]!.callback();
                expect(lastFrame()).toContain("eta 5s");

                now = 25_000;
                intervals[0]!.callback();
                expect(lastFrame()).toContain("eta 0s");

                now = 40_000;
                intervals[0]!.callback();
                expect(lastFrame()).toContain("eta 0s");

                bar.update(3);
                expect(lastFrame()).toContain("eta 13s");
                bar.finish();
            });
        });

        it("omits the estimate once every item is done", () => {
            let now = 0;
            const capture = createStream({ isTTY: true, columns: 80 });
            const bar = createProgressBar({ total: 4, stream: capture.stream, now: () => now });
            now = 10_000;
            bar.update(4);
            expect(capture.text()).not.toContain("eta");
        });

        it("keeps the estimate alongside the detail text", () => {
            let now = 0;
            const capture = createStream({ isTTY: true, columns: 80 });
            const bar = createProgressBar({ total: 4, stream: capture.stream, now: () => now });
            now = 20_000;
            bar.update(1, "pass 1 fail 0");
            expect(capture.text()).toContain("pass 1 fail 0 eta 1m");
        });
    });
});
