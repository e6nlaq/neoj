import { afterEach, describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { resolveTestWatchTargets, runWatchedTests } from "@/feature/test";
import type { Config } from "@/lib/project/config";
import type { WatchFactory } from "@/lib/util/file-watch";

let testRoot: string | undefined;

afterEach(async () => {
    if (testRoot !== undefined) {
        await rm(testRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
        testRoot = undefined;
    }
});

function createConfig(
    overrides: {
        sourceDir?: string;
        testDir?: string;
        interactorSource?: string;
        judgeSource?: string;
    } = {},
): Config {
    return {
        source: overrides.sourceDir === undefined ? {} : { folder: overrides.sourceDir },
        testcase: { folder: overrides.testDir ?? "test", filename: "sample-{}" },
        test: {
            ...(overrides.interactorSource === undefined
                ? {}
                : {
                      interactor: {
                          source: overrides.interactorSource,
                      },
                  }),
            ...(overrides.judgeSource === undefined
                ? {}
                : {
                      judge: {
                          source: overrides.judgeSource,
                      },
                  }),
        },
    } as unknown as Config;
}

function createCapture(options: { isTTY?: boolean } = {}) {
    let text = "";
    return {
        stream: {
            isTTY: options.isTTY,
            write(chunk: string) {
                text += chunk;
                return true;
            },
        },
        text: () => text,
    };
}

interface FakeWatchHandle {
    path: string;
    listener: (eventType: string, filename: string | null) => void;
    closed: boolean;
}

function createFakeWatch() {
    const handles: FakeWatchHandle[] = [];
    const watch: WatchFactory = (path, _options, listener) => {
        const handle: FakeWatchHandle = { path, listener, closed: false };
        handles.push(handle);
        return {
            close() {
                handle.closed = true;
            },
        };
    };
    return { watch, handles };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
    const started = Date.now();
    while (!predicate()) {
        if (Date.now() - started > timeoutMs) {
            throw new Error("Timed out waiting for condition");
        }
        await new Promise((resolveWait) => setTimeout(resolveWait, 5));
    }
}

describe("resolveTestWatchTargets", () => {
    it("watches sources, test cases, and configuration without .neoj", async () => {
        testRoot = await mkdtemp(join(tmpdir(), "neoj-test-watch-targets-"));
        await mkdir(join(testRoot, "src"), { recursive: true });
        await mkdir(join(testRoot, "cases"), { recursive: true });
        await mkdir(join(testRoot, ".neoj"), { recursive: true });
        await writeFile(join(testRoot, "neoj.toml"), "");

        const targets = await resolveTestWatchTargets({
            projectRoot: testRoot,
            cwd: testRoot,
            config: createConfig({ sourceDir: "src", testDir: "cases" }),
            interactive: true,
            judge: true,
        });

        const root = testRoot;
        // Source and test-case directories are canonicalized through realpath,
        // while the project config directory keeps the resolved project root.
        const canonicalRoot = await realpath(root);
        const directories = targets.map((target) => target.directory);
        expect(directories).toContain(resolve(canonicalRoot, "src"));
        expect(directories).toContain(resolve(canonicalRoot, "cases"));
        expect(directories).not.toContain(resolve(canonicalRoot, ".neoj"));
        expect(directories).not.toContain(resolve(root, ".neoj"));
        expect(targets.find((target) => target.directory === resolve(root))).toEqual({
            directory: resolve(root),
            recursive: false,
            file: "neoj.toml",
        });
    });

    it("adds the interactor or judge source only for the active mode", async () => {
        testRoot = await mkdtemp(join(tmpdir(), "neoj-test-watch-aux-"));
        await mkdir(join(testRoot, "src"), { recursive: true });
        await mkdir(join(testRoot, "interactor"), { recursive: true });
        await mkdir(join(testRoot, "judge"), { recursive: true });
        await writeFile(join(testRoot, "neoj.toml"), "");

        const config = createConfig({
            sourceDir: "src",
            interactorSource: "interactor/main.cpp",
            judgeSource: "judge/main.cpp",
        });

        const plain = await resolveTestWatchTargets({
            projectRoot: testRoot,
            cwd: testRoot,
            config,
        });
        expect(plain.map((target) => target.directory)).not.toContain(
            resolve(testRoot, "interactor"),
        );
        expect(plain.map((target) => target.directory)).not.toContain(resolve(testRoot, "judge"));

        const interactive = await resolveTestWatchTargets({
            projectRoot: testRoot,
            cwd: testRoot,
            config,
            interactive: true,
        });
        expect(interactive).toContainEqual({
            directory: resolve(testRoot, "interactor"),
            recursive: false,
            file: "main.cpp",
        });
        expect(interactive.map((target) => target.directory)).not.toContain(
            resolve(testRoot, "judge"),
        );

        const judge = await resolveTestWatchTargets({
            projectRoot: testRoot,
            cwd: testRoot,
            config,
            judge: true,
        });
        expect(judge).toContainEqual({
            directory: resolve(testRoot, "judge"),
            recursive: false,
            file: "main.cpp",
        });
        expect(judge.map((target) => target.directory)).not.toContain(
            resolve(testRoot, "interactor"),
        );
    });

    it("finds the nearest project config from a subdirectory", async () => {
        testRoot = await mkdtemp(join(tmpdir(), "neoj-test-watch-nested-"));
        await mkdir(join(testRoot, "src", "nested"), { recursive: true });
        await mkdir(join(testRoot, "test"), { recursive: true });
        await writeFile(join(testRoot, "neoj.toml"), "");

        const targets = await resolveTestWatchTargets({
            projectRoot: testRoot,
            cwd: join(testRoot, "src", "nested"),
            config: createConfig({ testDir: "test" }),
        });
        expect(targets.find((target) => target.file === "neoj.toml")?.directory).toBe(
            dirname(join(testRoot, "neoj.toml")),
        );
    });
});

describe("runWatchedTests", () => {
    it("runs once immediately and exits with 130 when aborted while idle", async () => {
        const controller = new AbortController();
        const fake = createFakeWatch();
        let runs = 0;
        const promise = runWatchedTests({
            targets: [{ directory: "src", recursive: true }],
            watch: fake.watch,
            signal: controller.signal,
            run: async () => {
                runs += 1;
                controller.abort();
            },
            stdout: createCapture().stream,
            stderr: createCapture().stream,
        });
        const result = await promise;
        expect(result).toEqual({ exitCode: 130, interrupted: true });
        expect(runs).toBe(1);
        expect(fake.handles.every((handle) => handle.closed)).toBe(true);
    });

    it("stops cleanly with exit code 0 when shouldStop accepts the run result", async () => {
        const fake = createFakeWatch();
        let runs = 0;
        const result = await runWatchedTests({
            targets: [{ directory: "src", recursive: true }],
            watch: fake.watch,
            handleSignals: false,
            shouldStop: (value) => value === "accepted",
            run: async () => {
                runs += 1;
                return "accepted";
            },
            stdout: createCapture().stream,
            stderr: createCapture().stream,
        });
        expect(result).toEqual({ exitCode: 0 });
        expect(runs).toBe(1);
        expect(fake.handles.every((handle) => handle.closed)).toBe(true);
    });

    it("debounces file changes and reruns after the first run finishes", async () => {
        const controller = new AbortController();
        const fake = createFakeWatch();
        let runs = 0;
        const promise = runWatchedTests({
            targets: [{ directory: "src", recursive: true }],
            watch: fake.watch,
            debounceMs: 10,
            signal: controller.signal,
            run: async () => {
                runs += 1;
            },
            stdout: createCapture().stream,
            stderr: createCapture().stream,
        });
        await waitFor(() => runs === 1);
        const listener = fake.handles[0]!.listener;
        listener("change", "main.cpp");
        listener("change", "main.cpp");
        listener("change", ".neoj/build/out.exe");
        await waitFor(() => runs === 2);
        expect(runs).toBe(2);
        controller.abort();
        expect(await promise).toEqual({ exitCode: 130, interrupted: true });
    });

    it("keeps watching after a failed run and reports thrown errors", async () => {
        const controller = new AbortController();
        const fake = createFakeWatch();
        let runs = 0;
        const errors: unknown[] = [];
        const promise = runWatchedTests({
            targets: [{ directory: "src" }],
            watch: fake.watch,
            debounceMs: 10,
            signal: controller.signal,
            onError: (error) => errors.push(error),
            run: async () => {
                runs += 1;
                if (runs === 1) {
                    throw new Error("compile failed");
                }
            },
            stdout: createCapture().stream,
            stderr: createCapture().stream,
        });
        await waitFor(() => runs === 1 && errors.length === 1);
        expect((errors[0] as Error).message).toBe("compile failed");
        fake.handles[0]!.listener("change", "main.cpp");
        await waitFor(() => runs === 2);
        expect(runs).toBe(2);
        controller.abort();
        expect(await promise).toEqual({ exitCode: 130, interrupted: true });
    });

    it("does not report an aborted run as an error", async () => {
        const controller = new AbortController();
        const fake = createFakeWatch();
        const errors: unknown[] = [];
        const promise = runWatchedTests({
            targets: [{ directory: "src" }],
            watch: fake.watch,
            signal: controller.signal,
            onError: (error) => errors.push(error),
            run: async (signal) => {
                controller.abort();
                expect(signal.aborted).toBe(true);
                throw new Error("aborted");
            },
            stdout: createCapture().stream,
            stderr: createCapture().stream,
        });
        expect(await promise).toEqual({ exitCode: 130, interrupted: true });
        expect(errors).toEqual([]);
    });

    it("clears the screen before each run on a terminal when enabled", async () => {
        const controller = new AbortController();
        const fake = createFakeWatch();
        const stdout = createCapture({ isTTY: true });
        let runs = 0;
        const promise = runWatchedTests({
            targets: [{ directory: "src" }],
            watch: fake.watch,
            debounceMs: 10,
            signal: controller.signal,
            clearOnRun: true,
            run: async () => {
                runs += 1;
            },
            stdout: stdout.stream,
            stderr: createCapture().stream,
        });
        await waitFor(() => runs === 1);
        fake.handles[0]!.listener("change", "main.cpp");
        await waitFor(() => runs === 2);
        expect(stdout.text()).toBe("\u001B[2J\u001B[H\u001B[2J\u001B[H");
        controller.abort();
        await promise;
    });

    it("does not clear the screen when disabled or off a terminal", async () => {
        const controller = new AbortController();
        const fake = createFakeWatch();
        const stdout = createCapture({ isTTY: true });
        const promise = runWatchedTests({
            targets: [{ directory: "src" }],
            watch: fake.watch,
            signal: controller.signal,
            clearOnRun: false,
            run: async () => {
                controller.abort();
            },
            stdout: stdout.stream,
            stderr: createCapture().stream,
        });
        await promise;
        expect(stdout.text()).toBe("");

        const pipeController = new AbortController();
        const pipe = createCapture({ isTTY: false });
        await runWatchedTests({
            targets: [{ directory: "src" }],
            watch: fake.watch,
            signal: pipeController.signal,
            clearOnRun: true,
            run: async () => {
                pipeController.abort();
            },
            stdout: pipe.stream,
            stderr: createCapture().stream,
        });
        expect(pipe.text()).toBe("");
    });
});
