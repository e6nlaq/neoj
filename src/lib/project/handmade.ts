import { lstat, mkdir, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
    auxiliaryPlaceholderNames,
    buildAuxiliaryTool,
    cleanupBuild,
    describeExit,
    expandTokens,
} from "@/lib/judge/test-runner";
import type { Config } from "@/lib/project/config";
import { resolveTestcaseDirectory } from "@/lib/project/testcase";
import { runCommand, type CommandResult } from "@/lib/util/command-runner";
import { hasErrorCode } from "@/lib/util/errors";
import type { ProgressStream } from "@/lib/util/progress";
import { createSpinnerSequence } from "@/lib/util/spinner";

/** A test case number that is free in the test-case directory. */
export interface HandmadeTarget {
    directory: string;
    baseName: string;
    inputPath: string;
    outputPath: string;
}

/** Runs the configured naive solution to compute an expected output. */
export interface HandmadeNaiveRunner {
    /** Run the naive solution with `input` on standard input and return its raw output. */
    run(input: string, baseName: string): Promise<string>;
    /** Remove the compiled program unless it was cached. */
    cleanup(): Promise<void>;
}

export interface BuildHandmadeNaiveRunnerOptions {
    projectRoot: string;
    config: Config;
    stderr?: ProgressStream;
}

/** The line-oriented input `neoj handmade` reads its test case from. */
export interface HandmadePrompt {
    /** Write text that is not a prompt, such as the blank line between blocks. */
    write(text: string): void;
    /** Show `prompt` and read one line, or `undefined` when the input ends. */
    readLine(prompt: string): Promise<string | undefined>;
    /** Remove the line currently shown for the last read, when supported. */
    eraseLastLine?(): void;
}

/** Thrown when the input ends before both blocks were terminated by a blank line. */
export class HandmadeAbortError extends Error {
    constructor() {
        super("Cancelled. The unfinished test case was not written.");
        this.name = "HandmadeAbortError";
    }
}

/** Base names of every `.in` or `.out` entry in the test-case directory. */
export async function collectExistingCaseNames(directory: string): Promise<Set<string>> {
    let entries;
    try {
        entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
        if (hasErrorCode(error, "ENOENT")) {
            return new Set();
        }
        throw error;
    }

    const names = new Set<string>();
    for (const entry of entries) {
        if (entry.name.endsWith(".in")) {
            names.add(entry.name.slice(0, -".in".length));
        } else if (entry.name.endsWith(".out")) {
            names.add(entry.name.slice(0, -".out".length));
        }
    }

    return names;
}

/**
 * Pick the smallest case number whose `.in` and `.out` files do not exist yet.
 *
 * Both files are considered, so a half-written pair is never reused.
 */
export async function findNextHandmadeTarget(
    directory: string,
    filenamePattern: string,
): Promise<HandmadeTarget> {
    if (!filenamePattern.includes("{}")) {
        throw new Error(`The handmade file name pattern "${filenamePattern}" must contain {}.`);
    }

    const existing = await collectExistingCaseNames(directory);

    for (let number = 1; ; number += 1) {
        const baseName = filenamePattern.replace("{}", String(number));
        if (!existing.has(baseName)) {
            return {
                directory,
                baseName,
                inputPath: join(directory, `${baseName}.in`),
                outputPath: join(directory, `${baseName}.out`),
            };
        }
    }
}

/** The naive solution source `neoj handmade --naive` runs, or an actionable error. */
export function requireHandmadeNaiveSource(config: Config): string {
    const naive = config.generate.naive;
    if (naive === undefined || naive.trim() === "") {
        throw new Error(
            'neoj handmade --naive needs generate.naive. Add it to neoj.toml:\n\n  [generate]\n  naive = "judge/naive.cpp"',
        );
    }

    return naive;
}

function formatNaiveFailure(
    baseName: string,
    result: CommandResult,
    timeoutSeconds: number,
    outputLimitBytes: number,
): Error {
    if (result.timedOut) {
        return new Error(`Naive solution timed out after ${timeoutSeconds} s on "${baseName}".`);
    }
    if (result.outputLimitExceeded) {
        return new Error(
            `Naive solution exceeded the ${Math.round(outputLimitBytes / (1024 * 1024))} MiB output limit on "${baseName}".`,
        );
    }

    const stderr = result.stderr.trimEnd();
    return new Error(
        `Naive solution failed on "${baseName}" (${describeExit(result)}).${stderr === "" ? "" : `\n\n${stderr}`}`,
    );
}

/**
 * Build `generate.naive` once so `neoj handmade --naive` can run it for each
 * input the user enters.
 *
 * The naive solution receives the entered input on standard input, and its raw
 * standard output becomes the expected output. The caller must call
 * `cleanup()` when finished, including after a failure.
 */
export async function buildHandmadeNaiveRunner(
    options: BuildHandmadeNaiveRunnerOptions,
): Promise<HandmadeNaiveRunner> {
    const source = requireHandmadeNaiveSource(options.config);
    const stderr = options.stderr ?? process.stderr;
    const projectRoot = await realpath(options.projectRoot);
    const testDirectory = await resolveTestcaseDirectory(
        projectRoot,
        options.config.testcase.folder,
        options.config.source.folder,
    );
    const spinner = createSpinnerSequence(stderr);
    const built = await buildAuxiliaryTool({
        projectRoot,
        config: options.config,
        settings: { source },
        label: "generate.naive",
        noun: "Naive solution",
        testDirectory,
        onCompilerOutput: (chunk) => stderr.write(`${chunk}\n`),
        onCompiled: (line) => stderr.write(`${line}\n`),
        onCompileStart: (line) => spinner.start(line),
        onCompileEnd: () => spinner.end(),
    });

    let argv: string[];
    try {
        argv = expandTokens(
            built.runTokens,
            { ...built.placeholders, infile: "" },
            "generate.naive.run",
            auxiliaryPlaceholderNames,
        );
    } catch (error) {
        await cleanupBuild(built);
        throw error;
    }

    const timeoutSeconds = options.config.generate.timeout;
    const outputLimitBytes = options.config.generate.output_limit * 1024 * 1024;
    return {
        async run(input, baseName) {
            const result = await runCommand({
                argv,
                cwd: projectRoot,
                stdinText: input,
                timeoutMs: timeoutSeconds * 1000,
                outputLimitBytes,
            });
            if (result.timedOut || result.outputLimitExceeded || result.exitCode !== 0) {
                throw formatNaiveFailure(baseName, result, timeoutSeconds, outputLimitBytes);
            }

            return result.stdout;
        },
        cleanup: () => cleanupBuild(built),
    };
}

/** Join the entered lines the way a sample file is written, with a trailing newline. */
export function formatHandmadeContents(lines: readonly string[]): string {
    return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
}

async function pathExists(path: string): Promise<boolean> {
    try {
        await lstat(path);
        return true;
    } catch (error) {
        if (hasErrorCode(error, "ENOENT")) {
            return false;
        }
        throw error;
    }
}

function createExistsError(target: HandmadeTarget): Error {
    return new Error(
        `Test case "${target.baseName}" already exists in "${target.directory}". Run "neoj handmade" again to use the next number.`,
    );
}

/**
 * Write the `.in` file and, when `output` is given, the `.out` file.
 *
 * Passing `undefined` writes only the input, which `neoj handmade --input`
 * uses. Existing files are never replaced; when the `.out` write fails, the
 * `.in` file written by this call is removed so no half case is left behind.
 */
export async function saveHandmadeCase(
    target: HandmadeTarget,
    input: string,
    output?: string,
): Promise<void> {
    await mkdir(target.directory, { recursive: true });

    if ((await pathExists(target.inputPath)) || (await pathExists(target.outputPath))) {
        throw createExistsError(target);
    }

    try {
        await writeFile(target.inputPath, input, { encoding: "utf8", flag: "wx" });
    } catch (error) {
        if (hasErrorCode(error, "EEXIST")) {
            throw createExistsError(target);
        }
        throw error;
    }

    if (output === undefined) {
        return;
    }

    try {
        await writeFile(target.outputPath, output, { encoding: "utf8", flag: "wx" });
    } catch (error) {
        await rm(target.inputPath, { force: true });
        if (hasErrorCode(error, "EEXIST")) {
            throw createExistsError(target);
        }
        throw error;
    }
}

/**
 * Read lines until a blank line, which ends the block.
 *
 * `promptFor` receives the 1-based number of the line about to be read, so the
 * caller can show a numbered gutter like the test report.
 */
export async function readHandmadeBlock(
    prompt: HandmadePrompt,
    promptFor: (lineNumber: number) => string,
): Promise<string[]> {
    const lines: string[] = [];

    for (;;) {
        const line = await prompt.readLine(promptFor(lines.length + 1));
        if (line === undefined) {
            throw new HandmadeAbortError();
        }
        if (line === "") {
            if (lines.length > 0) {
                // Hide the blank line that ended the block. The saved file
                // still keeps its trailing newline.
                prompt.eraseLastLine?.();
            }
            return lines;
        }
        lines.push(line);
    }
}
