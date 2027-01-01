import { randomUUID } from "node:crypto";
import { link, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { compareOutput, type ComparisonOptions } from "@/lib/judge/judge";
import {
    auxiliaryPlaceholderNames,
    buildAuxiliaryTool,
    cleanupBuild,
    defaultJobCount,
    describeAliases,
    describeExit,
    expandTokens,
    resolveAliasSource,
    tryResolveSource,
    type BuiltInteractor,
    type ResolvedSource,
} from "@/lib/judge/test-runner";
import type { Config } from "@/lib/project/config";
import { collectExistingCaseNames } from "@/lib/project/handmade";
import { resolveTestcaseDirectory } from "@/lib/project/testcase";
import { runCommand, type CommandResult } from "@/lib/util/command-runner";
import { hasErrorCode } from "@/lib/util/errors";
import type { OscSetting } from "@/lib/util/osc";
import { createProgressBar } from "@/lib/util/progress";
import { createSpinnerSequence } from "@/lib/util/spinner";

/** One test case picked for generation, with its free case number. */
export interface GenerateCaseSpec {
    number: number;
    baseName: string;
}

/** Why the stress solution failed on a kept stress case. */
export type StressFailure = "TLE" | "RE" | "OLE";

/** A test case whose files were written in full. */
export interface GeneratedCase {
    number: number;
    baseName: string;
    inputPath: string;
    /** Defined unless the run was input-only. */
    outputPath: string | undefined;
    /**
     * Stress mode: set when the stress solution failed and the naive output was
     * kept instead of being compared.
     */
    stressFailure?: StressFailure;
}

export interface RunGenerateOptions {
    projectRoot: string;
    config: Config;
    /** Create only `.in` files; `generate.naive` is not needed. */
    inputOnly?: boolean;
    /**
     * Stress mode: save only the cases whose output differs from this source or
     * alias. `true` uses `source.default`; the naive solution is still needed.
     */
    stress?: string | true;
    /** Number of cases to create; defaults to `generate.count`. */
    count?: number;
    jobs?: number;
    parallel?: boolean;
    progress?: boolean;
    /** Emit OSC 9;4 progress reports while progress is enabled. */
    osc?: OscSetting;
    cache?: boolean;
    /** Aborts the run: in-flight tools are killed and incomplete cases removed. */
    signal?: AbortSignal;
    stderr?: { write(chunk: string): unknown; isTTY?: boolean; columns?: number };
}

export interface RunGenerateResult {
    directory: string;
    cases: GeneratedCase[];
    /** Stress mode: candidates generated, including the ones that were discarded. */
    attempts?: number;
    /** Stress mode: the run stopped because no new differing case appeared in time. */
    stressTimedOut?: boolean;
}

/** The run was aborted through the `signal` option. */
export class GenerateInterruptedError extends Error {
    constructor() {
        super("Interrupted. Incomplete test cases were removed.");
        this.name = "GenerateInterruptedError";
    }
}

/** Internal: a stress run already saved enough cases and stops its candidates. */
class GenerateStoppedError extends Error {
    constructor() {
        super("Generation is already complete.");
        this.name = "GenerateStoppedError";
    }
}

interface GenerateSettings {
    gen: string;
    naive: string | undefined;
}

/** Validate the `[generate]` section for the requested mode. */
export function requireGenerateSettings(config: Config, inputOnly: boolean): GenerateSettings {
    const gen = config.generate.gen;
    if (gen === undefined || gen.trim() === "") {
        throw new Error(
            'neoj generate needs generate.gen. Add it to neoj.toml:\n\n  [generate]\n  gen = "judge/gen.cpp"',
        );
    }
    const naive = config.generate.naive;
    if (!inputOnly && (naive === undefined || naive.trim() === "")) {
        throw new Error(
            'Generating outputs needs generate.naive. Add it to neoj.toml, or pass --input to create inputs only:\n\n  [generate]\n  naive = "judge/naive.cpp"',
        );
    }

    return { gen, naive: inputOnly ? undefined : naive };
}

/**
 * The source `--stress` compares with: the flag value, or `source.default` when
 * the flag has no value.
 *
 * `source.default` is a literal path, so it is never matched against `[alias]`.
 */
function requireStressSpec(
    config: Config,
    stress: string | true,
): { spec: string; useAlias: boolean } {
    if (stress !== true) {
        return { spec: stress, useAlias: true };
    }

    const spec = config.source.default;
    if (spec === undefined || spec.trim() === "") {
        throw new Error(
            'neoj generate --stress needs a solution to compare with. Set source.default in neoj.toml, or pass a file or alias after --stress:\n\n  [source]\n  default = "judge/solution.cpp"',
        );
    }

    return { spec, useAlias: false };
}

/** Resolve the stress solution as an alias or as a path inside the project. */
async function resolveStressSource(
    projectRoot: string,
    config: Config,
    spec: string,
    useAlias: boolean,
): Promise<ResolvedSource> {
    const name = spec.trim();
    const aliasTarget =
        useAlias && Object.hasOwn(config.alias, name) ? config.alias[name] : undefined;
    if (aliasTarget !== undefined) {
        return resolveAliasSource(projectRoot, name, aliasTarget);
    }

    const resolved = await tryResolveSource(projectRoot, projectRoot, name);
    if (resolved.ok) {
        return resolved.source;
    }

    switch (resolved.reason) {
        case "empty": {
            throw new Error("The stress solution must not be empty.");
        }
        case "outside": {
            throw new Error(`Stress solution "${spec}" must be inside the project.`);
        }
        case "missing": {
            throw new Error(
                useAlias
                    ? `Neither a file nor an alias matches "${spec}" for --stress. ${describeAliases(config.alias)}`
                    : `Stress solution "${spec}" does not exist.`,
            );
        }
        case "resolves-outside": {
            throw new Error(`Stress solution "${spec}" resolves outside the project.`);
        }
        case "not-a-file": {
            throw new Error(`Stress solution "${spec}" is not a regular file.`);
        }
    }
}

/** Pick the first case number whose `.in` and `.out` files do not exist yet. */
async function findFreeCaseSpec(
    directory: string,
    filenamePattern: string,
): Promise<GenerateCaseSpec> {
    const specs = await findFreeCaseSpecs(directory, filenamePattern, 1);
    const spec = specs[0];
    if (spec === undefined) {
        throw new Error(`The generate file name pattern "${filenamePattern}" must contain {}.`);
    }

    return spec;
}

/**
 * Pick `count` case numbers whose `.in` and `.out` files do not exist yet.
 *
 * Both extensions are considered, so an input-only case is never overwritten.
 */
export async function findFreeCaseSpecs(
    directory: string,
    filenamePattern: string,
    count: number,
): Promise<GenerateCaseSpec[]> {
    if (!filenamePattern.includes("{}")) {
        throw new Error(`The generate file name pattern "${filenamePattern}" must contain {}.`);
    }

    const existing = await collectExistingCaseNames(directory);
    const taken = new Set([...existing].map((name) => name.toLowerCase()));
    const specs: GenerateCaseSpec[] = [];
    for (let number = 1; specs.length < count; number += 1) {
        const baseName = filenamePattern.replace("{}", String(number));
        if (!existing.has(baseName) && !taken.has(baseName.toLowerCase())) {
            specs.push({ number, baseName });
        }
    }

    return specs;
}

function formatToolFailure(
    noun: string,
    baseName: string,
    result: CommandResult,
    timeoutSeconds: number,
    outputLimitBytes: number,
): Error {
    if (result.timedOut) {
        return new Error(`${noun} timed out after ${timeoutSeconds} s on "${baseName}".`);
    }
    if (result.outputLimitExceeded) {
        return new Error(
            `${noun} exceeded the ${Math.round(outputLimitBytes / (1024 * 1024))} MiB output limit on "${baseName}".`,
        );
    }

    const stderr = result.stderr.trimEnd();
    return new Error(
        `${noun} failed on "${baseName}" (${describeExit(result)}).${stderr === "" ? "" : `\n\n${stderr}`}`,
    );
}

function isAborted(signal: AbortSignal | undefined): boolean {
    return signal?.aborted === true;
}

interface ToolContext {
    projectRoot: string;
    directory: string;
    genArgv: readonly string[];
    naiveArgv: readonly string[] | undefined;
    stressArgv: readonly string[] | undefined;
    /** Decides whether a stress output differs from the naive solution output. */
    comparison: ComparisonOptions;
    timeoutSeconds: number;
    outputLimitBytes: number;
    /** Aborts in-flight tools for an interrupt or a completed stress run. */
    signal: AbortSignal;
    /** The caller's interrupt signal, which takes priority over completion. */
    interruptSignal: AbortSignal | undefined;
    /** Files of cases that are not complete yet; removed when the run aborts. */
    pendingFiles: Set<string>;
}

/** A generated case held in memory until the run decides whether to write it. */
interface GeneratedCandidate {
    number: number;
    baseName: string;
    input: string;
    output: string | undefined;
    /** The stress solution output; only set in stress mode. */
    stressOutput: string | undefined;
    /** Stress mode: why the stress solution failed, if it did. */
    stressFailure: StressFailure | undefined;
}

async function writeAtomically(
    context: ToolContext,
    path: string,
    contents: string,
): Promise<void> {
    const temporaryPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
    context.pendingFiles.add(temporaryPath);
    await writeFile(temporaryPath, contents, { encoding: "utf8", flag: "wx" });
    try {
        // A hard link publishes the complete file atomically and fails with
        // EEXIST instead of replacing a case written by someone else.
        await link(temporaryPath, path);
    } catch (error) {
        if (hasErrorCode(error, "EEXIST")) {
            throw new Error(`Cannot write "${path}": the file already exists.`);
        }
        throw error;
    } finally {
        await rm(temporaryPath, { force: true });
        context.pendingFiles.delete(temporaryPath);
    }
    context.pendingFiles.add(path);
}

function throwIfStopped(context: ToolContext): void {
    if (!isAborted(context.signal)) {
        return;
    }
    if (isAborted(context.interruptSignal)) {
        throw new GenerateInterruptedError();
    }
    throw new GenerateStoppedError();
}

async function executeTool(
    context: ToolContext,
    argv: readonly string[],
    stdinText?: string,
): Promise<CommandResult> {
    throwIfStopped(context);
    const result = await runCommand({
        argv,
        cwd: context.projectRoot,
        stdinText,
        timeoutMs: context.timeoutSeconds * 1000,
        outputLimitBytes: context.outputLimitBytes,
        signal: context.signal,
    });
    throwIfStopped(context);
    return result;
}

/** Run one auxiliary tool and return its standard output. */
async function runTool(
    context: ToolContext,
    argv: readonly string[],
    noun: string,
    baseName: string,
    stdinText?: string,
): Promise<string> {
    const result = await executeTool(context, argv, stdinText);
    if (result.timedOut || result.outputLimitExceeded || result.exitCode !== 0) {
        throw formatToolFailure(
            noun,
            baseName,
            result,
            context.timeoutSeconds,
            context.outputLimitBytes,
        );
    }

    return result.stdout;
}

function classifyToolFailure(result: CommandResult): StressFailure | undefined {
    if (result.timedOut) {
        return "TLE";
    }
    if (result.outputLimitExceeded) {
        return "OLE";
    }
    if (result.exitCode !== 0) {
        return "RE";
    }
    return undefined;
}

/**
 * Run a stress-mode tool whose failure is tolerated: the stress solution's
 * failures keep the case as differing, and the naive solution's failures
 * discard the candidate.
 */
async function runToolAllowingFailure(
    context: ToolContext,
    argv: readonly string[],
    stdinText?: string,
): Promise<{ ok: true; stdout: string } | { ok: false; failure: StressFailure }> {
    const result = await executeTool(context, argv, stdinText);
    const failure = classifyToolFailure(result);
    if (failure !== undefined) {
        return { ok: false, failure };
    }
    return { ok: true, stdout: result.stdout };
}

async function generateCandidate(
    context: ToolContext,
    spec: GenerateCaseSpec,
): Promise<GeneratedCandidate | undefined> {
    const input = await runTool(
        context,
        [...context.genArgv, String(spec.number)],
        "Generator",
        spec.baseName,
    );

    const stressMode = context.stressArgv !== undefined;
    let output: string | undefined;
    if (context.naiveArgv !== undefined) {
        if (!stressMode) {
            output = await runTool(
                context,
                context.naiveArgv,
                "Naive solution",
                spec.baseName,
                input,
            );
        } else {
            const naive = await runToolAllowingFailure(context, context.naiveArgv, input);
            if (!naive.ok) {
                // Without a reference output the candidate cannot be kept.
                return undefined;
            }
            output = naive.stdout;
        }
    }

    let stressOutput: string | undefined;
    let stressFailure: StressFailure | undefined;
    if (context.stressArgv !== undefined) {
        const stress = await runToolAllowingFailure(context, context.stressArgv, input);
        if (stress.ok) {
            stressOutput = stress.stdout;
        } else {
            stressFailure = stress.failure;
        }
    }

    return {
        number: spec.number,
        baseName: spec.baseName,
        input,
        output,
        stressOutput,
        stressFailure,
    };
}

async function writeGeneratedCase(
    context: ToolContext,
    candidate: GeneratedCandidate,
): Promise<GeneratedCase> {
    // Both parts are in memory before anything is written, and each file is
    // renamed into place, so a crash never leaves a half-written file behind.
    const inputPath = join(context.directory, `${candidate.baseName}.in`);
    await writeAtomically(context, inputPath, candidate.input);
    let outputPath: string | undefined;
    if (candidate.output !== undefined) {
        outputPath = join(context.directory, `${candidate.baseName}.out`);
        await writeAtomically(context, outputPath, candidate.output);
    }

    context.pendingFiles.delete(inputPath);
    if (outputPath !== undefined) {
        context.pendingFiles.delete(outputPath);
    }

    return {
        number: candidate.number,
        baseName: candidate.baseName,
        inputPath,
        outputPath,
        ...(candidate.stressFailure === undefined
            ? {}
            : { stressFailure: candidate.stressFailure }),
    };
}

async function buildTool(
    options: RunGenerateOptions & { projectRoot: string },
    settings: { source: string },
    label: string,
    noun: string,
    testDirectory: string,
): Promise<BuiltInteractor> {
    const stderr = options.stderr ?? process.stderr;
    const compileSpinner = createSpinnerSequence(
        stderr,
        options.progress ?? true,
        options.progress === false ? false : (options.osc ?? false),
    );
    try {
        return await buildAuxiliaryTool({
            projectRoot: options.projectRoot,
            config: options.config,
            cache: options.cache,
            settings,
            label,
            noun,
            testDirectory,
            signal: options.signal,
            onCompilerOutput: (chunk) => stderr.write(`${chunk}\n`),
            onCompiled: (line) => stderr.write(`${line}\n`),
            onCompileStart: (line) => compileSpinner.start(line),
            onCompileEnd: () => compileSpinner.end(),
        });
    } catch (error) {
        if (isAborted(options.signal)) {
            throw new GenerateInterruptedError();
        }
        throw error;
    }
}

/**
 * Build the generator (and the naive solution unless input-only), then create
 * the requested number of random test cases.
 *
 * With `stress`, every candidate is also run through the stress solution and
 * only the cases whose output differs are written, until `count` cases exist or
 * `generate.stress_timeout` seconds pass without a new differing case. Once
 * `count` cases are saved, candidates still running in parallel are stopped
 * immediately and discarded. A stress
 * solution that times out, exceeds the output limit, or exits non-zero counts as
 * differing and keeps the naive output; a naive solution failure discards the
 * candidate. The generator's failures still stop the run.
 *
 * Throws for configuration, compile, and tool problems; an aborted run throws
 * `GenerateInterruptedError` after removing the files of incomplete cases.
 */
export async function runGenerate(options: RunGenerateOptions): Promise<RunGenerateResult> {
    const projectRoot = await realpath(options.projectRoot);
    const inputOnly = options.inputOnly === true;
    if (options.stress !== undefined && inputOnly) {
        throw new Error(
            "neoj generate --stress compares outputs, so it cannot be combined with --input.",
        );
    }
    const settings = requireGenerateSettings(options.config, inputOnly);
    const stressSpec =
        options.stress === undefined
            ? undefined
            : requireStressSpec(options.config, options.stress);
    const stressSource =
        stressSpec === undefined
            ? undefined
            : await resolveStressSource(
                  projectRoot,
                  options.config,
                  stressSpec.spec,
                  stressSpec.useAlias,
              );
    const stress = stressSource !== undefined;
    const count = options.count ?? options.config.generate.count;
    const filenamePattern = options.config.generate.filename;
    const directory = await resolveTestcaseDirectory(
        projectRoot,
        options.config.testcase.folder,
        options.config.source.folder,
    );
    const specs = stress
        ? [await findFreeCaseSpec(directory, filenamePattern)]
        : await findFreeCaseSpecs(directory, filenamePattern, count);
    const existingNames = stress
        ? new Set(
              [...(await collectExistingCaseNames(directory))].map((name) => name.toLowerCase()),
          )
        : undefined;
    await mkdir(directory, { recursive: true });

    const stderr = options.stderr ?? process.stderr;
    const builtGen = await buildTool(
        { ...options, projectRoot },
        { source: settings.gen },
        "generate.gen",
        "Generator",
        directory,
    );
    let builtNaive: BuiltInteractor | undefined;
    let builtStress: BuiltInteractor | undefined;
    const toolAbort = new AbortController();
    const abortTools = () => toolAbort.abort();
    if (options.signal !== undefined) {
        if (options.signal.aborted) {
            abortTools();
        } else {
            options.signal.addEventListener("abort", abortTools, { once: true });
        }
    }
    try {
        if (settings.naive !== undefined) {
            builtNaive = await buildTool(
                { ...options, projectRoot },
                { source: settings.naive },
                "generate.naive",
                "Naive solution",
                directory,
            );
        }
        if (stressSource !== undefined) {
            builtStress = await buildTool(
                { ...options, projectRoot },
                { source: stressSource.relativePath },
                "generate.stress",
                "Stress solution",
                directory,
            );
        }

        const genArgv = expandTokens(
            builtGen.runTokens,
            { ...builtGen.placeholders, infile: "" },
            "generate.gen.run",
            auxiliaryPlaceholderNames,
        );
        const naiveArgv =
            builtNaive === undefined
                ? undefined
                : expandTokens(
                      builtNaive.runTokens,
                      { ...builtNaive.placeholders, infile: "" },
                      "generate.naive.run",
                      auxiliaryPlaceholderNames,
                  );
        const stressArgv =
            builtStress === undefined
                ? undefined
                : expandTokens(
                      builtStress.runTokens,
                      { ...builtStress.placeholders, infile: "" },
                      "generate.stress.run",
                      auxiliaryPlaceholderNames,
                  );

        const parallel = options.parallel ?? options.config.generate.parallel;
        const targetCount = stress ? count : specs.length;
        const jobCount = !parallel ? 1 : (options.jobs ?? defaultJobCount(targetCount));
        const jobLimit = Math.max(1, Math.min(jobCount, targetCount));
        const progress = createProgressBar({
            total: targetCount,
            label: "Generating",
            stream: stderr,
            enabled: (options.progress ?? true) && stderr.isTTY === true,
            osc: options.osc ?? false,
        });
        // Show the bar before the first case finishes, not only on advances.
        progress.update(0, stress ? "tried 0" : undefined);

        const context: ToolContext = {
            projectRoot,
            directory,
            genArgv,
            naiveArgv,
            stressArgv,
            comparison: {
                ignoreTrailingSpace: options.config.test.ignore_trailing_space,
                ignoreTrailingNewline: options.config.test.ignore_trailing_newline,
            },
            timeoutSeconds: options.config.generate.timeout,
            outputLimitBytes: options.config.generate.output_limit * 1024 * 1024,
            signal: toolAbort.signal,
            interruptSignal: options.signal,
            pendingFiles: new Set(),
        };

        const results: GeneratedCase[] = [];
        const deadlineMs = options.config.generate.stress_timeout * 1000;
        const now = (): number => performance.now();
        const state = {
            nextIndex: 0,
            nextNumber: specs[0]!.number,
            attempts: 0,
            saved: 0,
            lastKeptAtMs: now(),
            deadlineReached: false,
        };
        let firstError: unknown;

        // A stress candidate takes the next free case number even when it is
        // discarded, so the next candidate always gets a different seed.
        const takeNext = (): GenerateCaseSpec | undefined => {
            if (!stress) {
                const spec = specs[state.nextIndex];
                if (spec === undefined) {
                    return undefined;
                }
                state.nextIndex += 1;
                return spec;
            }

            while (true) {
                if (isAborted(options.signal) || state.saved >= count) {
                    return undefined;
                }
                if (now() - state.lastKeptAtMs >= deadlineMs) {
                    state.deadlineReached = true;
                    return undefined;
                }
                const number = state.nextNumber;
                state.nextNumber += 1;
                const baseName = filenamePattern.replace("{}", String(number));
                if (existingNames?.has(baseName.toLowerCase()) !== true) {
                    return { number, baseName };
                }
            }
        };

        const runCase = async (spec: GenerateCaseSpec): Promise<void> => {
            const candidate = await generateCandidate(context, spec);
            if (!stress) {
                if (candidate === undefined) {
                    return;
                }
                results.push(await writeGeneratedCase(context, candidate));
                progress.advance();
                return;
            }

            state.attempts += 1;
            if (candidate === undefined) {
                // The naive solution failed, so the candidate was discarded.
                progress.update(state.saved, `tried ${state.attempts}`);
                return;
            }
            const matched =
                candidate.stressFailure === undefined &&
                compareOutput(
                    candidate.output ?? "",
                    candidate.stressOutput ?? "",
                    context.comparison,
                ).matched;
            if (!matched && state.saved < count) {
                state.saved += 1;
                state.lastKeptAtMs = now();
                results.push(await writeGeneratedCase(context, candidate));
                if (state.saved >= count) {
                    abortTools();
                }
            }
            progress.update(state.saved, `tried ${state.attempts}`);
        };

        const worker = async (): Promise<void> => {
            while (firstError === undefined && options.signal?.aborted !== true) {
                const spec = takeNext();
                if (spec === undefined) {
                    return;
                }

                try {
                    await runCase(spec);
                } catch (error) {
                    if (error instanceof GenerateStoppedError) {
                        return;
                    }
                    // Stop scheduling work, but let in-flight cases settle so
                    // their files are tracked before the cleanup runs.
                    firstError = error;
                    return;
                }
            }
        };

        try {
            await Promise.all(Array.from({ length: jobLimit }, () => worker()));
        } finally {
            progress.finish();
        }

        if (firstError !== undefined || options.signal?.aborted === true) {
            await Promise.all([...context.pendingFiles].map((path) => rm(path, { force: true })));
            if (firstError !== undefined && !(firstError instanceof GenerateInterruptedError)) {
                throw firstError;
            }
            throw new GenerateInterruptedError();
        }

        return {
            directory,
            cases: [...results].sort((left, right) => left.number - right.number),
            attempts: stress ? state.attempts : undefined,
            stressTimedOut: stress ? state.deadlineReached && state.saved < count : undefined,
        };
    } finally {
        options.signal?.removeEventListener("abort", abortTools);
        await cleanupBuild(builtGen);
        if (builtNaive !== undefined) {
            await cleanupBuild(builtNaive);
        }
        if (builtStress !== undefined) {
            await cleanupBuild(builtStress);
        }
    }
}
