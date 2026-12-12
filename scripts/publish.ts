import { join } from "node:path";

// Publishes the release packages in dependency order and absorbs the two
// provenance failures that can otherwise leave a release half-published:
//
//   1. sigstore writes the provenance statement to Rekor, the write lands, and
//      the client retries the same request after its timeout expires. Rekor
//      answers 409 "an equivalent entry already exists in the transparency
//      log" and npm treats that as fatal (npm/cli#10078, still open). Nothing
//      was uploaded at that point, and a fresh `npm publish` signs a new
//      statement with a new certificate, so retrying does not collide again.
//   2. The version is already on the registry, which happens when an earlier
//      run failed after this package was published. Because this workflow can
//      be dispatched again for the same version, that is success rather than
//      an error, as long as the published package came from the same commit.
//      The provenance is read back from the registry to prove it.
//
// npm hands `--fetch-timeout` to sigstore as the per-request timeout, and its
// 5 second default is what turns a slow Rekor into the retry that triggers the
// 409. Two minutes costs nothing while the log is healthy.

const repositoryRoot = join(import.meta.dir, "..");
const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
const provenancePredicate = "https://slsa.dev/provenance/v1";
const rekorConflictPattern =
    /TLOG_CREATE_ENTRY_ERROR|an equivalent entry already exists in the transparency log/iu;
const alreadyPublishedPattern = /cannot publish over the previously published versions/iu;
const fetchTimeoutMs = 120_000;
const usage =
    "usage: bun run scripts/publish.ts [--dry-run] [--commit <sha>] <package directory>...";

export const publishAttempts = 3;
export const retryDelaysMs = [5_000, 20_000];

export interface CommandResult {
    exitCode: number;
    stdout: string;
    stderr: string;
}

export type CommandRunner = (args: string[], cwd: string) => Promise<CommandResult>;

export type PublishOutcome = "published" | "retry" | "already-published" | "failed";

export interface Manifest {
    name: string;
    version: string;
}

export interface PublishOptions {
    dryRun: boolean;
    commit: string | null;
}

export interface PublishDependencies {
    run?: CommandRunner;
    sleep?: (milliseconds: number) => Promise<void>;
    log?: (message: string) => void;
    /** Reads the registry and returns the commit the published version came from. */
    readPublishedCommit?: (name: string, version: string) => Promise<string | null>;
}

export interface PublishReport {
    name: string;
    version: string;
    status: "published" | "skipped" | "dry-run";
    attempts: number;
}

interface ResolvedDependencies {
    run: CommandRunner;
    sleep: (milliseconds: number) => Promise<void>;
    log: (message: string) => void;
    readPublishedCommit: (name: string, version: string) => Promise<string | null>;
}

/** Classifies one `npm publish` result from its exit code and combined output. */
export function classifyPublishResult(exitCode: number, output: string): PublishOutcome {
    if (exitCode === 0) {
        return "published";
    }
    if (rekorConflictPattern.test(output)) {
        return "retry";
    }
    if (alreadyPublishedPattern.test(output)) {
        return "already-published";
    }
    return "failed";
}

export function parseArguments(argv: string[]): { directories: string[]; options: PublishOptions } {
    const directories: string[] = [];
    let dryRun = false;
    let commit = process.env["GITHUB_SHA"] ?? null;

    for (let index = 0; index < argv.length; index += 1) {
        const argument = argv[index]!;
        if (argument === "--dry-run") {
            dryRun = true;
            continue;
        }
        if (argument === "--commit") {
            const value = argv[index + 1];
            if (value === undefined || value === "") {
                throw new Error(`--commit needs a value. ${usage}`);
            }
            commit = value;
            index += 1;
            continue;
        }
        if (argument.startsWith("--")) {
            throw new Error(`Unknown option ${argument}. ${usage}`);
        }
        directories.push(argument);
    }

    if (directories.length === 0) {
        throw new Error(usage);
    }
    return { directories, options: { dryRun, commit } };
}

export function commandOutput(result: CommandResult): string {
    return `${result.stdout}\n${result.stderr}`;
}

export async function runCommand(args: string[], cwd: string): Promise<CommandResult> {
    const child = Bun.spawn(args, { cwd, stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
    ]);
    const exitCode = await child.exited;
    process.stdout.write(stdout);
    process.stderr.write(stderr);
    return { exitCode, stdout, stderr };
}

/**
 * Reads the commit recorded in a published version's provenance. Returns null
 * when the package has no attestation or the statement has an unexpected shape,
 * so the caller can refuse to resume instead of guessing.
 */
export async function fetchPublishedCommit(
    name: string,
    version: string,
    run: CommandRunner = runCommand,
    fetchImplementation: typeof fetch = fetch,
): Promise<string | null> {
    const view = await run(
        [npmCommand, "view", `${name}@${version}`, "dist.attestations.url", "--json"],
        repositoryRoot,
    );
    if (view.exitCode !== 0) {
        return null;
    }

    const url = attestationUrl(view.stdout);
    if (url === null) {
        return null;
    }

    let response: Response;
    try {
        response = await fetchImplementation(url, {
            headers: { Accept: "application/json" },
            signal: AbortSignal.timeout(30_000),
        });
    } catch {
        return null;
    }
    if (!response.ok) {
        return null;
    }

    const body = (await response.json()) as {
        attestations?: Array<{
            predicateType?: string;
            bundle?: { dsseEnvelope?: { payload?: string } };
        }>;
    };
    for (const attestation of body.attestations ?? []) {
        if (attestation.predicateType !== provenancePredicate) {
            continue;
        }
        const payload = attestation.bundle?.dsseEnvelope?.payload;
        if (typeof payload !== "string") {
            continue;
        }
        let statement: unknown;
        try {
            statement = JSON.parse(Buffer.from(payload, "base64").toString("utf8"));
        } catch {
            continue;
        }
        const commit = findGitCommit(statement);
        if (commit !== null) {
            return commit;
        }
    }
    return null;
}

function attestationUrl(stdout: string): string | null {
    const trimmed = stdout.trim();
    if (trimmed === "") {
        return null;
    }

    let parsed: unknown = trimmed;
    try {
        parsed = JSON.parse(trimmed);
    } catch {
        // `npm view --json` normally prints JSON, but npm writes the bare URL
        // when it decides to skip the JSON encoding.
    }

    const url = firstAttestationUrl(parsed);
    if (url === null) {
        return null;
    }

    if (!/^https?:\/\//u.test(url)) {
        return `https://${url}`;
    }
    return url;
}

/**
 * Picks the URL out of `dist.attestations.url`: npm prints an array because a
 * package usually has both its publish attestation and the provenance
 * statement. Older npm versions print a bare string, and `dist.attestations`
 * itself is an array of objects, so accept every shape instead of treating a
 * valid response as unreadable.
 */
function firstAttestationUrl(value: unknown): string | null {
    if (typeof value === "string") {
        const url = value.trim();
        return url === "" ? null : url;
    }
    if (Array.isArray(value)) {
        for (const entry of value) {
            const url = firstAttestationUrl(entry);
            if (url !== null) {
                return url;
            }
        }
        return null;
    }
    if (typeof value === "object" && value !== null) {
        return firstAttestationUrl((value as { url?: unknown }).url);
    }
    return null;
}

function findGitCommit(statement: unknown): string | null {
    const dependencies = (
        statement as {
            predicate?: { buildDefinition?: { resolvedDependencies?: unknown } };
        }
    ).predicate?.buildDefinition?.resolvedDependencies;
    if (!Array.isArray(dependencies)) {
        return null;
    }

    for (const dependency of dependencies) {
        const commit = (dependency as { digest?: { gitCommit?: unknown } }).digest?.gitCommit;
        if (typeof commit === "string" && commit !== "") {
            return commit;
        }
    }
    return null;
}

function isPublished(name: string, version: string, run: CommandRunner): Promise<boolean> {
    return run([npmCommand, "view", `${name}@${version}`, "version"], repositoryRoot).then(
        (result) => result.exitCode === 0,
    );
}

function readManifest(directory: string): Promise<Manifest> {
    return Bun.file(join(directory, "package.json")).json() as Promise<Manifest>;
}

function describe(name: string, version: string): string {
    return `${name}@${version}`;
}

async function reportAlreadyPublished(
    manifest: Manifest,
    options: PublishOptions,
    dependencies: Pick<ResolvedDependencies, "log" | "readPublishedCommit">,
): Promise<void> {
    const spec = describe(manifest.name, manifest.version);
    if (options.commit === null || options.commit === "") {
        throw new Error(
            `${spec} is already on the registry, and this run does not know which commit published it. ` +
                "Dispatch the workflow from GitHub Actions (which sets GITHUB_SHA) or pass --commit <sha>.",
        );
    }

    const published = await dependencies.readPublishedCommit(manifest.name, manifest.version);
    if (published === null) {
        throw new Error(
            `${spec} is already on the registry, but its provenance could not be read, so this run ` +
                `cannot prove it came from ${options.commit}. ` +
                "Publish the remaining packages by hand, or bump the version and release again.",
        );
    }
    if (published !== options.commit) {
        throw new Error(
            `${spec} was published from ${published}, but this run is for ${options.commit}. ` +
                "Publishing the rest now would mix two commits under one version. " +
                "Bump the version (bun run set-version) and release again.",
        );
    }

    dependencies.log(`${spec}: already published from ${published}, skipping.`);
}

/**
 * Publishes every directory in order. The already-published packages are
 * checked before anything is published, so a resumed run cannot mix commits.
 */
export async function publishPackages(
    directories: string[],
    options: PublishOptions,
    dependencies: PublishDependencies = {},
): Promise<PublishReport[]> {
    const run = dependencies.run ?? runCommand;
    const sleep = dependencies.sleep ?? ((milliseconds: number) => Bun.sleep(milliseconds));
    const log = dependencies.log ?? ((message: string) => console.log(message));
    const readPublishedCommit =
        dependencies.readPublishedCommit ??
        ((name: string, version: string) => fetchPublishedCommit(name, version, run));
    const resolved: ResolvedDependencies = { run, sleep, log, readPublishedCommit };

    const manifests = await Promise.all(directories.map((directory) => readManifest(directory)));

    // Check every already-published package before publishing anything, so a
    // resumed release cannot publish part of one commit before noticing that
    // the earlier packages came from another.
    const resumed = new Set<string>();
    if (!options.dryRun) {
        for (const manifest of manifests) {
            if (await isPublished(manifest.name, manifest.version, run)) {
                await reportAlreadyPublished(manifest, options, resolved);
                resumed.add(describe(manifest.name, manifest.version));
            }
        }
    }

    const reports: PublishReport[] = [];
    for (const [index, directory] of directories.entries()) {
        const manifest = manifests[index]!;
        if (resumed.has(describe(manifest.name, manifest.version))) {
            reports.push({
                name: manifest.name,
                version: manifest.version,
                status: "skipped",
                attempts: 0,
            });
            continue;
        }
        reports.push(await publishOne(directory, manifest, options, resolved));
    }
    return reports;
}

async function publishOne(
    directory: string,
    manifest: Manifest,
    options: PublishOptions,
    dependencies: ResolvedDependencies,
): Promise<PublishReport> {
    const spec = describe(manifest.name, manifest.version);
    const args = [
        npmCommand,
        "publish",
        "--ignore-scripts",
        "--provenance",
        `--fetch-timeout=${fetchTimeoutMs}`,
    ];
    if (options.dryRun) {
        args.push("--dry-run");
    }

    for (let attempt = 1; attempt <= publishAttempts; attempt += 1) {
        dependencies.log(`${spec}: npm publish (attempt ${attempt}/${publishAttempts})`);
        const result = await dependencies.run(args, directory);

        switch (classifyPublishResult(result.exitCode, commandOutput(result))) {
            case "published":
                return {
                    name: manifest.name,
                    version: manifest.version,
                    status: options.dryRun ? "dry-run" : "published",
                    attempts: attempt,
                };
            case "retry": {
                if (attempt === publishAttempts) {
                    throw new Error(
                        `${spec}: every attempt hit the Rekor conflict (npm/cli#10078). ` +
                            "Nothing was uploaded, so dispatch the workflow again once the " +
                            "transparency log is responsive; the version is still unpublished.",
                    );
                }
                const delay = retryDelaysMs[attempt - 1] ?? 20_000;
                dependencies.log(
                    `${spec}: the transparency log already has this statement; retrying with a ` +
                        `fresh signature in ${Math.round(delay / 1000)}s.`,
                );
                await dependencies.sleep(delay);
                continue;
            }
            case "already-published":
                await reportAlreadyPublished(manifest, options, dependencies);
                return {
                    name: manifest.name,
                    version: manifest.version,
                    status: "skipped",
                    attempts: attempt,
                };
            case "failed":
                throw new Error(`${spec}: npm publish failed with exit code ${result.exitCode}.`);
        }
    }

    // The loop either returns or throws; this keeps TypeScript satisfied.
    throw new Error(`${spec}: npm publish did not finish.`);
}

async function main(argv: string[]): Promise<void> {
    let parsed: { directories: string[]; options: PublishOptions };
    try {
        parsed = parseArguments(argv);
    } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
        return;
    }

    const reports = await publishPackages(parsed.directories, parsed.options);
    const published = reports.filter((report) => report.status === "published").length;
    const skipped = reports.filter((report) => report.status === "skipped").length;
    console.log(
        parsed.options.dryRun
            ? `Dry run finished for ${reports.length} packages.`
            : `Published ${published} packages, skipped ${skipped} already published.`,
    );
}

if (import.meta.main) {
    await main(process.argv.slice(2));
}
