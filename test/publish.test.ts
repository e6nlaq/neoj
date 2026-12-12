import { afterEach, describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
    classifyPublishResult,
    fetchPublishedCommit,
    parseArguments,
    publishPackages,
    retryDelaysMs,
    type CommandResult,
    type CommandRunner,
} from "../scripts/publish";

const rekorConflict = [
    "npm error code TLOG_CREATE_ENTRY_ERROR",
    "npm error error creating tlog entry - (409) an equivalent entry already exists in the",
    "npm error transparency log with UUID 24296fb24b8ad77ad1462c39db32ce379b402445ee1bf",
].join("\n");
const alreadyPublished =
    "npm error code E403\n" +
    "npm error You cannot publish over the previously published versions: 0.6.0.";

let testRoot: string | undefined;

afterEach(async () => {
    if (testRoot !== undefined) {
        await rm(testRoot, { recursive: true, force: true });
        testRoot = undefined;
    }
});

function output(text: string): CommandResult {
    return { exitCode: 0, stdout: text, stderr: "" };
}

function failure(text: string): CommandResult {
    return { exitCode: 1, stdout: "", stderr: text };
}

async function createPackage(name: string, version = "0.6.0"): Promise<string> {
    testRoot ??= await mkdtemp(join(tmpdir(), "neoj-publish-"));
    const directory = join(testRoot, name.replace(/[^a-z0-9]+/giu, "-"));
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, "package.json"), JSON.stringify({ name, version }));
    return directory;
}

interface FakeRunner {
    run: CommandRunner;
    viewCalls: string[];
    publishCalls: number;
}

/**
 * Answers `npm view` from `published` and `npm publish` from the queued
 * results, so a test can tell the two apart regardless of call order.
 */
function createRunner(options: {
    published?: string[];
    publishResults: CommandResult[];
}): FakeRunner {
    const published = new Set(options.published ?? []);
    const publishResults = [...options.publishResults];
    const viewCalls: string[] = [];
    let publishCalls = 0;

    const run: CommandRunner = async (args) => {
        if (args[1] === "view") {
            const spec = args[2] ?? "";
            viewCalls.push(spec);
            return published.has(spec) ? output(`"${spec}"`) : failure("npm error code E404");
        }

        publishCalls += 1;
        const result = publishResults.shift();
        if (result === undefined) {
            throw new Error(`unexpected npm publish call: ${args.join(" ")}`);
        }
        return result;
    };

    return {
        run,
        viewCalls,
        get publishCalls() {
            return publishCalls;
        },
    };
}

describe("classifyPublishResult", () => {
    it("treats a zero exit code as a published package", () => {
        expect(classifyPublishResult(0, "npm notice published")).toBe("published");
    });

    it("retries the transparency log conflict", () => {
        expect(classifyPublishResult(1, rekorConflict)).toBe("retry");
    });

    it("recognizes a version that is already on the registry", () => {
        expect(classifyPublishResult(1, alreadyPublished)).toBe("already-published");
    });

    it("fails everything else instead of retrying it", () => {
        expect(classifyPublishResult(1, "npm error code E402")).toBe("failed");
        expect(classifyPublishResult(1, "")).toBe("failed");
    });
});

describe("parseArguments", () => {
    it("collects the directories and defaults to the dispatching commit", () => {
        const previous = process.env["GITHUB_SHA"];
        process.env["GITHUB_SHA"] = "abc123";
        try {
            expect(parseArguments(["packages/api", "."])).toEqual({
                directories: ["packages/api", "."],
                options: { dryRun: false, commit: "abc123" },
            });
        } finally {
            if (previous === undefined) {
                delete process.env["GITHUB_SHA"];
            } else {
                process.env["GITHUB_SHA"] = previous;
            }
        }
    });

    it("accepts --dry-run and --commit", () => {
        expect(parseArguments(["--dry-run", "--commit", "def456", "."])).toEqual({
            directories: ["."],
            options: { dryRun: true, commit: "def456" },
        });
    });

    it("rejects an unknown option and a missing directory", () => {
        expect(() => parseArguments(["--verbose", "."])).toThrow("Unknown option --verbose");
        expect(() => parseArguments([])).toThrow("usage:");
        expect(() => parseArguments(["--commit"])).toThrow("--commit needs a value");
    });
});

describe("fetchPublishedCommit", () => {
    const commit = "0123456789abcdef0123456789abcdef01234567";
    const statement = {
        predicateType: "https://slsa.dev/provenance/v1",
        predicate: {
            buildDefinition: {
                resolvedDependencies: [
                    {
                        uri: "git+https://github.com/e6nlaq/neoj@refs/heads/main",
                        digest: { gitCommit: commit },
                    },
                ],
            },
        },
    };

    function attestationBody(payload: unknown): string {
        return JSON.stringify({
            attestations: [
                {
                    predicateType: "https://slsa.dev/provenance/v1",
                    bundle: {
                        dsseEnvelope: {
                            payload: Buffer.from(JSON.stringify(payload)).toString("base64"),
                        },
                    },
                },
            ],
        });
    }

    it("reads the commit from the first URL in npm's attestation array", async () => {
        let requested = "";
        // `npm view <spec> dist.attestations.url --json` prints an array, not
        // the bare string the script used to expect.
        const run: CommandRunner = () =>
            Promise.resolve(
                output(
                    JSON.stringify([
                        "https://registry.npmjs.org/-/npm/v1/attestations/@neoj%2fcli@0.6.0",
                        "https://registry.npmjs.org/-/npm/v1/attestations/@neoj%2fcli@0.6.0",
                    ]),
                ),
            );
        const fetchImplementation = (async (url: string) => {
            requested = url;
            return new Response(attestationBody(statement), { status: 200 });
        }) as unknown as typeof fetch;

        expect(await fetchPublishedCommit("@neoj/cli", "0.6.0", run, fetchImplementation)).toBe(
            commit,
        );
        expect(requested).toBe(
            "https://registry.npmjs.org/-/npm/v1/attestations/@neoj%2fcli@0.6.0",
        );
    });

    it("accepts a bare URL and restores the missing scheme", async () => {
        let requested = "";
        const run: CommandRunner = () =>
            Promise.resolve(output('"registry.npmjs.org/-/npm/v1/attestations/@neoj%2fcli@0.6.0"'));
        const fetchImplementation = (async (url: string) => {
            requested = url;
            return new Response(attestationBody(statement), { status: 200 });
        }) as unknown as typeof fetch;

        expect(await fetchPublishedCommit("@neoj/cli", "0.6.0", run, fetchImplementation)).toBe(
            commit,
        );
        expect(requested).toBe(
            "https://registry.npmjs.org/-/npm/v1/attestations/@neoj%2fcli@0.6.0",
        );
    });

    it("accepts the unprojected dist.attestations objects", async () => {
        const run: CommandRunner = () =>
            Promise.resolve(
                output(
                    JSON.stringify([
                        {
                            url: "https://registry.npmjs.org/-/npm/v1/attestations/@neoj%2fcli@0.6.0",
                            provenance: { predicateType: "https://slsa.dev/provenance/v1" },
                        },
                    ]),
                ),
            );
        const fetchImplementation = (async () =>
            new Response(attestationBody(statement), { status: 200 })) as unknown as typeof fetch;

        expect(await fetchPublishedCommit("@neoj/cli", "0.6.0", run, fetchImplementation)).toBe(
            commit,
        );
    });

    it("returns null when the package has no attestation or an unexpected shape", async () => {
        const missing: CommandRunner = () => Promise.resolve(failure("npm error code E404"));
        const fetchImplementation = (async () =>
            new Response("{}", { status: 200 })) as unknown as typeof fetch;
        expect(
            await fetchPublishedCommit("@neoj/cli", "0.6.0", missing, fetchImplementation),
        ).toBeNull();

        const noAttestations: CommandRunner = () =>
            Promise.resolve(output('"https://registry.npmjs.org/-/npm/v1/attestations/x"'));
        expect(
            await fetchPublishedCommit("@neoj/cli", "0.6.0", noAttestations, fetchImplementation),
        ).toBeNull();

        const noDigest = (async () =>
            new Response(attestationBody({ predicate: { buildDefinition: {} } }), {
                status: 200,
            })) as unknown as typeof fetch;
        expect(
            await fetchPublishedCommit("@neoj/cli", "0.6.0", noAttestations, noDigest),
        ).toBeNull();
    });
});

describe("publishPackages", () => {
    it("publishes in order and retries the transparency log conflict", async () => {
        const api = await createPackage("@neoj/api");
        const cli = await createPackage("@neoj/cli");
        const runner = createRunner({
            publishResults: [failure(rekorConflict), output("published"), output("published")],
        });
        const sleeps: number[] = [];

        const reports = await publishPackages(
            [api, cli],
            { dryRun: false, commit: "abc123" },
            {
                run: runner.run,
                sleep: (milliseconds) => {
                    sleeps.push(milliseconds);
                    return Promise.resolve();
                },
                log: () => {},
                readPublishedCommit: () => Promise.resolve("abc123"),
            },
        );

        expect(reports).toEqual([
            { name: "@neoj/api", version: "0.6.0", status: "published", attempts: 2 },
            { name: "@neoj/cli", version: "0.6.0", status: "published", attempts: 1 },
        ]);
        expect(sleeps).toEqual([retryDelaysMs[0]!]);
    });

    it("gives up with an actionable message when every attempt collides", async () => {
        const api = await createPackage("@neoj/api");
        const runner = createRunner({
            publishResults: [
                failure(rekorConflict),
                failure(rekorConflict),
                failure(rekorConflict),
            ],
        });

        await expect(
            publishPackages(
                [api],
                { dryRun: false, commit: "abc123" },
                {
                    run: runner.run,
                    sleep: () => Promise.resolve(),
                    log: () => {},
                },
            ),
        ).rejects.toThrow("npm/cli#10078");
        expect(runner.publishCalls).toBe(3);
    });

    it("skips a version an earlier attempt published from the same commit", async () => {
        const api = await createPackage("@neoj/api");
        const runner = createRunner({ published: ["@neoj/api@0.6.0"], publishResults: [] });
        const logs: string[] = [];

        const reports = await publishPackages(
            [api],
            { dryRun: false, commit: "abc123" },
            {
                run: runner.run,
                sleep: () => Promise.resolve(),
                log: (message) => logs.push(message),
                readPublishedCommit: () => Promise.resolve("abc123"),
            },
        );

        expect(reports).toEqual([
            { name: "@neoj/api", version: "0.6.0", status: "skipped", attempts: 0 },
        ]);
        expect(runner.publishCalls).toBe(0);
        expect(logs.join("\n")).toContain("already published from abc123");
    });

    it("refuses to resume when the published version came from another commit", async () => {
        const api = await createPackage("@neoj/api");
        const cli = await createPackage("@neoj/cli");
        const runner = createRunner({ published: ["@neoj/api@0.6.0"], publishResults: [] });

        await expect(
            publishPackages(
                [cli, api],
                { dryRun: false, commit: "abc123" },
                {
                    run: runner.run,
                    sleep: () => Promise.resolve(),
                    log: () => {},
                    readPublishedCommit: () => Promise.resolve("def456"),
                },
            ),
        ).rejects.toThrow("Bump the version");
        // The check runs before anything is published, so a resumed release
        // cannot mix two commits under one version.
        expect(runner.publishCalls).toBe(0);
    });

    it("refuses to resume when the provenance cannot be read", async () => {
        const api = await createPackage("@neoj/api");
        const runner = createRunner({ published: ["@neoj/api@0.6.0"], publishResults: [] });

        await expect(
            publishPackages(
                [api],
                { dryRun: false, commit: "abc123" },
                {
                    run: runner.run,
                    sleep: () => Promise.resolve(),
                    log: () => {},
                    readPublishedCommit: () => Promise.resolve(null),
                },
            ),
        ).rejects.toThrow("provenance could not be read");
    });

    it("refuses to resume when the run does not know its commit", async () => {
        const api = await createPackage("@neoj/api");
        const runner = createRunner({ published: ["@neoj/api@0.6.0"], publishResults: [] });

        await expect(
            publishPackages(
                [api],
                { dryRun: false, commit: null },
                {
                    run: runner.run,
                    sleep: () => Promise.resolve(),
                    log: () => {},
                    readPublishedCommit: () => Promise.resolve("abc123"),
                },
            ),
        ).rejects.toThrow("does not know which commit published it");
    });

    it("skips when the registry accepts nothing because the version landed during the run", async () => {
        const api = await createPackage("@neoj/api");
        const runner = createRunner({ publishResults: [failure(alreadyPublished)] });

        const reports = await publishPackages(
            [api],
            { dryRun: false, commit: "abc123" },
            {
                run: runner.run,
                sleep: () => Promise.resolve(),
                log: () => {},
                readPublishedCommit: () => Promise.resolve("abc123"),
            },
        );

        expect(reports[0]!.status).toBe("skipped");
    });

    it("does not consult the registry on a dry run", async () => {
        const api = await createPackage("@neoj/api");
        const runner = createRunner({ publishResults: [output("dry run")] });

        const reports = await publishPackages(
            [api],
            { dryRun: true, commit: "abc123" },
            {
                run: runner.run,
                sleep: () => Promise.resolve(),
                log: () => {},
            },
        );

        expect(runner.viewCalls).toEqual([]);
        expect(reports[0]).toEqual({
            name: "@neoj/api",
            version: "0.6.0",
            status: "dry-run",
            attempts: 1,
        });
    });

    it("does not retry an unrelated failure", async () => {
        const api = await createPackage("@neoj/api");
        const runner = createRunner({ publishResults: [failure("npm error code E402")] });

        await expect(
            publishPackages(
                [api],
                { dryRun: false, commit: "abc123" },
                {
                    run: runner.run,
                    sleep: () => Promise.resolve(),
                    log: () => {},
                },
            ),
        ).rejects.toThrow("exit code 1");
        expect(runner.publishCalls).toBe(1);
    });
});
