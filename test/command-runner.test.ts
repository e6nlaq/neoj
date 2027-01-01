import { describe, expect, it } from "bun:test";

import { defaultOutputLimitBytes, runCommand } from "@/lib/util/command-runner";

const projectRoot = process.cwd();

/** Run a script that writes the given number of bytes to each stream. */
function runScript(stdoutBytes: number, stderrBytes: number, options: { limit?: number } = {}) {
    const script = [
        `process.stderr.write("b".repeat(${stderrBytes}));`,
        `process.stdout.write("a".repeat(${stdoutBytes}));`,
    ].join("\n");

    return runCommand({
        argv: [process.execPath, "-e", script],
        cwd: projectRoot,
        timeoutMs: 30_000,
        ...(options.limit === undefined ? {} : { outputLimitBytes: options.limit }),
    });
}

describe("runCommand output limits", () => {
    it("caps standard output and standard error separately", async () => {
        const result = await runScript(1024, 1024, { limit: 1024 });

        expect(result.outputLimitExceeded).toBe(false);
        expect(result.stdout).toBe("a".repeat(1024));
        expect(result.stderr).toBe("b".repeat(1024));
    });

    it("kills a process that floods standard output and keeps the prefix", async () => {
        const result = await runScript(64 * 1024, 1, { limit: 1024 });

        expect(result.outputLimitExceeded).toBe(true);
        expect(result.stdout).toBe("a".repeat(1024));
    });

    it("counts standard error against the same cap", async () => {
        const result = await runScript(1, 64 * 1024, { limit: 1024 });

        expect(result.outputLimitExceeded).toBe(true);
        expect(result.stderr).toBe("b".repeat(1024));
    });

    it("uses 8 MiB per stream when the caller sets no cap", async () => {
        expect(defaultOutputLimitBytes).toBe(8 * 1024 * 1024);

        const result = await runScript(defaultOutputLimitBytes + 4096, 0);

        expect(result.outputLimitExceeded).toBe(true);
        expect(result.stdout).toBe("a".repeat(defaultOutputLimitBytes));
    });

    it("kills descendants that keep the output pipes open when aborted", async () => {
        if (process.platform !== "win32") {
            return;
        }

        const controller = new AbortController();
        const command = runCommand({
            argv: ["cmd.exe", "/c", "ping -n 30 127.0.0.1 > nul"],
            cwd: projectRoot,
            timeoutMs: 30_000,
            signal: controller.signal,
        });
        setTimeout(() => controller.abort(), 300);

        let deadline: ReturnType<typeof setTimeout> | undefined;
        try {
            const result = await Promise.race([
                command,
                new Promise<never>((_, reject) => {
                    deadline = setTimeout(
                        () => reject(new Error("runCommand did not finish after abort.")),
                        10_000,
                    );
                }),
            ]);

            expect(result.exitCode).toBe(137);
            expect(result.signal).toBe("SIGKILL");
        } finally {
            clearTimeout(deadline);
        }
    });
});
