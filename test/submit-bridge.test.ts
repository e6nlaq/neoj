import { afterEach, describe, expect, it } from "bun:test";
import { join } from "node:path";

import { AtCoderTurnstileError } from "@neoj/api/atcoder";

import { installUserscript } from "@/feature/userscript";
import { runBridgeSubmission } from "@/lib/submit-bridge/bridge";
import {
    appendBridgeFragment,
    bridgeJobPath,
    bridgeResultPath,
    bridgeUserscriptPath,
    expectedUserscriptVersion,
    parseBridgeFragment,
    userscriptHeader,
    type AtCoderBridgeJob,
} from "@/lib/submit-bridge/protocol";
import { createBridgeServer, isAllowedBridgeHost } from "@/lib/submit-bridge/server";
import { userscriptSource, userscriptVersion } from "@/lib/submit-bridge/userscript-asset";

import cliPackage from "../package.json";

const submitUrl = "https://atcoder.jp/contests/abc001/submit?taskScreenName=abc001_1";

function createJob(overrides: Partial<AtCoderBridgeJob> = {}): AtCoderBridgeJob {
    return {
        protocol: 1,
        platform: "atcoder",
        version: "0.5.0",
        nonce: "a".repeat(32),
        source: "int main() { return 0; }\n",
        languageId: "5001",
        problemUrl: "https://atcoder.jp/contests/abc001/tasks/abc001_1",
        submitUrl,
        contestId: "abc001",
        taskScreenName: "abc001_1",
        ...overrides,
    };
}

function authHeaders(token: string): Record<string, string> {
    return {
        Authorization: `Bearer ${token}`,
        [userscriptHeader]: String(expectedUserscriptVersion),
    };
}

const servers: Array<{ stop(): void }> = [];

afterEach(() => {
    for (const server of servers.splice(0)) {
        server.stop();
    }
});

describe("submit bridge protocol", () => {
    it("round-trips the handshake fragment", () => {
        const url = appendBridgeFragment(
            "https://atcoder.jp/contests/abc001/submit",
            4321,
            "b".repeat(32),
        );
        const fragment = new URL(url).hash;

        expect(parseBridgeFragment(fragment)).toEqual({ port: 4321, token: "b".repeat(32) });
        expect(parseBridgeFragment("#neoj=0." + "b".repeat(32))).toBeUndefined();
        expect(parseBridgeFragment("#neoj=4321.short")).toBeUndefined();
        expect(parseBridgeFragment("#other=1")).toBeUndefined();
    });

    it("scopes the API paths by platform", () => {
        expect(bridgeJobPath("atcoder")).toBe("/v1/atcoder/job");
        expect(bridgeResultPath("atcoder")).toBe("/v1/atcoder/result");
        expect(bridgeUserscriptPath).toBe("/v1/userscript.user.js");
    });

    it("accepts only loopback Host headers", () => {
        expect(isAllowedBridgeHost("127.0.0.1:3000", 3000)).toBe(true);
        expect(isAllowedBridgeHost("localhost:3000", 3000)).toBe(true);
        expect(isAllowedBridgeHost("example.com:3000", 3000)).toBe(false);
        expect(isAllowedBridgeHost("127.0.0.1:3001", 3000)).toBe(false);
        expect(isAllowedBridgeHost(null, 3000)).toBe(false);
    });
});

describe("bridge server", () => {
    it("serves one token-guarded job and accepts one result", async () => {
        const job = createJob();
        const results: string[] = [];
        const server = createBridgeServer({
            script: "// userscript",
            job,
            onResult: (result) => results.push(result.status),
        });
        servers.push(server);

        expect(server.userscriptUrl).toStartWith("http://127.0.0.1:");
        const base = `http://127.0.0.1:${server.port}`;

        const preflight = await fetch(`${base}/v1/atcoder/job`, {
            method: "OPTIONS",
            headers: {
                Origin: "https://atcoder.jp",
                "Access-Control-Request-Method": "GET",
                "Access-Control-Request-Headers": "authorization,x-neoj-userscript",
                "Access-Control-Request-Private-Network": "true",
            },
        });
        expect(preflight.status).toBe(204);
        expect(preflight.headers.get("access-control-allow-origin")).toBe("https://atcoder.jp");
        expect(preflight.headers.get("access-control-allow-private-network")).toBe("true");

        const untrusted = await fetch(`${base}/v1/atcoder/job`, {
            headers: { ...authHeaders(server.token), Origin: "https://example.com" },
        });
        expect(untrusted.status).toBe(403);

        const unauthorized = await fetch(`${base}/v1/atcoder/job`, {
            headers: { [userscriptHeader]: String(expectedUserscriptVersion) },
        });
        expect(unauthorized.status).toBe(401);

        const outdated = await fetch(`${base}/v1/atcoder/job`, {
            headers: { Authorization: `Bearer ${server.token}`, [userscriptHeader]: "0" },
        });
        expect(outdated.status).toBe(426);

        const jobResponse = await fetch(`${base}/v1/atcoder/job`, {
            headers: authHeaders(server.token),
        });
        expect(jobResponse.status).toBe(200);
        expect(await jobResponse.json()).toEqual(job);

        const repeated = await fetch(`${base}/v1/atcoder/job`, {
            headers: authHeaders(server.token),
        });
        expect(repeated.status).toBe(404);

        const wrongNonce = await fetch(`${base}/v1/atcoder/result`, {
            method: "POST",
            headers: { ...authHeaders(server.token), "Content-Type": "application/json" },
            body: JSON.stringify({ nonce: "c".repeat(32), status: "submitted" }),
        });
        expect(wrongNonce.status).toBe(409);

        const interaction = await fetch(`${base}/v1/atcoder/result`, {
            method: "POST",
            headers: { ...authHeaders(server.token), "Content-Type": "application/json" },
            body: JSON.stringify({ nonce: job.nonce, status: "needs-interaction" }),
        });
        expect(interaction.status).toBe(204);
        expect(results).toEqual(["needs-interaction"]);

        const submitted = await fetch(`${base}/v1/atcoder/result`, {
            method: "POST",
            headers: { ...authHeaders(server.token), "Content-Type": "application/json" },
            body: JSON.stringify({
                nonce: job.nonce,
                status: "submitted",
                submissionUrl: "https://atcoder.jp/contests/abc001/submissions/123456",
            }),
        });
        expect(submitted.status).toBe(204);
        await expect(server.result).resolves.toEqual({
            nonce: job.nonce,
            status: "submitted",
            submissionUrl: "https://atcoder.jp/contests/abc001/submissions/123456",
        });
    });

    it("serves the userscript without a job", async () => {
        const server = createBridgeServer({ script: "// installed userscript" });
        servers.push(server);

        const response = await fetch(server.userscriptUrl);
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toContain("text/javascript");
        expect(await response.text()).toBe("// installed userscript");
        await expect(server.scriptRequested).resolves.toBeUndefined();
    });
});

describe("runBridgeSubmission", () => {
    it("passes the source to a userscript that fetches the job and reports back", async () => {
        const seen: Array<AtCoderBridgeJob> = [];
        const infos: string[] = [];

        const submission = await runBridgeSubmission({
            source: "int main() { return 0; }\n",
            problemUrl: "https://atcoder.jp/contests/abc001/tasks/abc001_1",
            submitUrl,
            contestId: "abc001",
            taskScreenName: "abc001_1",
            languageId: "5001",
            timeoutSeconds: 5,
            session: undefined,
            version: "0.5.0",
            warn: () => undefined,
            info: (message) => infos.push(message),
            openInBrowser: async (url) => {
                const fragment = new URL(url).hash;
                const handshake = parseBridgeFragment(fragment);
                if (handshake === undefined) {
                    throw new Error("missing handshake");
                }
                const base = `http://127.0.0.1:${handshake.port}`;
                const jobResponse = await fetch(`${base}/v1/atcoder/job`, {
                    headers: authHeaders(handshake.token),
                });
                const job = (await jobResponse.json()) as AtCoderBridgeJob;
                seen.push(job);
                await fetch(`${base}/v1/atcoder/result`, {
                    method: "POST",
                    headers: {
                        ...authHeaders(handshake.token),
                        "Content-Type": "application/json",
                    },
                    body: JSON.stringify({
                        nonce: job.nonce,
                        status: "submitted",
                        submissionUrl: "https://atcoder.jp/contests/abc001/submissions/123456",
                    }),
                });
                return true;
            },
        });

        expect(submission).toEqual({
            submissionId: undefined,
            submissionUrl: "https://atcoder.jp/contests/abc001/submissions/123456",
        });
        expect(seen).toHaveLength(1);
        expect(seen[0]).toMatchObject({
            platform: "atcoder",
            source: "int main() { return 0; }\n",
            languageId: "5001",
            contestId: "abc001",
            taskScreenName: "abc001_1",
            submitUrl,
        });
        expect(infos).toEqual([]);
    });

    it("gives up when no userscript connects", async () => {
        await expect(
            runBridgeSubmission({
                source: "source",
                problemUrl: "https://atcoder.jp/contests/abc001/tasks/abc001_1",
                submitUrl,
                contestId: "abc001",
                taskScreenName: "abc001_1",
                languageId: "5001",
                timeoutSeconds: 0.2,
                session: undefined,
                version: "0.5.0",
                warn: () => undefined,
                info: () => undefined,
                openInBrowser: async () => true,
            }),
        ).rejects.toThrow("The neoj userscript did not connect within 0.2 seconds.");
    });

    it("reports the message from a failed submission", async () => {
        await expect(
            runBridgeSubmission({
                source: "source",
                problemUrl: "https://atcoder.jp/contests/abc001/tasks/abc001_1",
                submitUrl,
                contestId: "abc001",
                taskScreenName: "abc001_1",
                languageId: "5001",
                timeoutSeconds: 5,
                session: undefined,
                version: "0.5.0",
                warn: () => undefined,
                info: () => undefined,
                openInBrowser: async (url) => {
                    const handshake = parseBridgeFragment(new URL(url).hash);
                    if (handshake === undefined) {
                        throw new Error("missing handshake");
                    }
                    const base = `http://127.0.0.1:${handshake.port}`;
                    const job = (await (
                        await fetch(`${base}/v1/atcoder/job`, {
                            headers: authHeaders(handshake.token),
                        })
                    ).json()) as AtCoderBridgeJob;
                    await fetch(`${base}/v1/atcoder/result`, {
                        method: "POST",
                        headers: {
                            ...authHeaders(handshake.token),
                            "Content-Type": "application/json",
                        },
                        body: JSON.stringify({
                            nonce: job.nonce,
                            status: "failed",
                            message: "言語 ID がありません。",
                        }),
                    });
                    return true;
                },
            }),
        ).rejects.toThrow("言語 ID がありません。");
    });
});

describe("installUserscript", () => {
    it("prints the served URL and the configuration snippet", async () => {
        let output = "";
        const delays: number[] = [];
        const completed = await installUserscript({
            open: true,
            stdout: {
                write(chunk: string) {
                    output += chunk;
                    return true;
                },
            },
            timeoutMs: 1000,
            sleep: async (milliseconds) => {
                delays.push(milliseconds);
            },
            createServer: (options) => {
                const server = createBridgeServer({ script: options.script });
                servers.push(server);
                return server;
            },
            openInBrowser: async (url) => {
                await fetch(url);
                return true;
            },
        });

        expect(completed).toBe(true);
        expect(output).toContain("/v1/userscript.user.js");
        expect(output).toContain("atcoder_fallback");
        // The timeout race and the grace period both use the injected sleep.
        expect(delays).toContain(3000);
    });

    it("keeps serving the script during the grace period", async () => {
        let url = "";
        let servedDuringGrace = false;
        const completed = await installUserscript({
            open: true,
            stdout: { write: () => true },
            timeoutMs: 1000,
            sleep: async (milliseconds) => {
                if (milliseconds !== 3000 || url === "") {
                    return;
                }
                const response = await fetch(url);
                servedDuringGrace = response.ok && (await response.text()) === userscriptSource;
            },
            createServer: (options) => {
                const server = createBridgeServer({ script: options.script });
                servers.push(server);
                return server;
            },
            openInBrowser: async (value) => {
                url = value;
                await fetch(value);
                return true;
            },
        });

        expect(completed).toBe(true);
        expect(servedDuringGrace).toBe(true);
    });
});

describe("generated userscript asset", () => {
    it("matches the checked-in userscript", async () => {
        const file = join(process.cwd(), "src", "assets", "userscript", "neoj-atcoder.user.js");
        expect(userscriptSource).toBe(await Bun.file(file).text());
        expect(userscriptSource).toContain("@grant        none");
        expect(userscriptSource).toContain("@match        https://atcoder.jp/contests/*/submit*");
        // The script resolves the platform from the page, so the job and result
        // endpoints are never hardcoded to AtCoder.
        expect(userscriptSource).not.toContain("/v1/atcoder");
        // The script ships with the CLI, so both versions move together.
        expect(userscriptVersion).toBe(cliPackage.version);
        expect(expectedUserscriptVersion).toBe(cliPackage.version);
        expect(userscriptSource).toContain(`// @version      ${cliPackage.version}`);
    });
});

describe("AtCoderTurnstileError", () => {
    it("names the submission page", () => {
        const error = new AtCoderTurnstileError(submitUrl);
        expect(error).toBeInstanceOf(Error);
        expect(error.submitUrl).toBe(submitUrl);
    });
});
