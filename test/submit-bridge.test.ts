import { afterEach, describe, expect, it } from "bun:test";
import { join } from "node:path";

import { AtCoderTurnstileError } from "@neoj/api/atcoder";

import { installUserscript } from "@/feature/userscript";
import { servePort } from "@/lib/serve/protocol";
import { runBridgeSubmission } from "@/lib/submit-bridge/bridge";
import {
    appendBridgeFragment,
    bridgeJobPath,
    bridgeOrigins,
    bridgeResultPath,
    bridgeUserscriptPath,
    expectedUserscriptVersion,
    parseBridgeFragment,
    userscriptHeader,
    type AtCoderBridgeJob,
    type CodeforcesBridgeJob,
} from "@/lib/submit-bridge/protocol";
import { createBridgeServer, isAllowedBridgeHost } from "@/lib/submit-bridge/server";
import {
    renderUserscriptSource,
    userscriptServeGraceMs,
    userscriptSource,
    userscriptTokenPlaceholder,
    userscriptVersion,
} from "@/lib/submit-bridge/userscript";

import "./helpers/mock-auth-paths";
import cliPackage from "../package.json";

const submitUrl = "https://atcoder.jp/contests/abc001/submit?taskScreenName=abc001_1";
const codeforcesSubmitUrl = "https://codeforces.com/contest/1900/submit";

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

function createCodeforcesJob(overrides: Partial<CodeforcesBridgeJob> = {}): CodeforcesBridgeJob {
    return {
        protocol: 1,
        platform: "codeforces",
        version: "0.5.0",
        nonce: "a".repeat(32),
        source: "int main() { return 0; }\n",
        languageId: "89",
        problemUrl: "https://codeforces.com/problemset/problem/1900/B",
        submitUrl: codeforcesSubmitUrl,
        contestId: "1900",
        problemIndex: "B",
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
        expect(bridgeJobPath("codeforces")).toBe("/v1/codeforces/job");
        expect(bridgeResultPath("codeforces")).toBe("/v1/codeforces/result");
        expect(bridgeUserscriptPath).toBe("/v1/userscript.user.js");
        expect(bridgeOrigins).toEqual({
            atcoder: "https://atcoder.jp",
            codeforces: "https://codeforces.com",
        });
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
        await expect(server.outdatedUserscript).resolves.toBeUndefined();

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

    it("serves a Codeforces job only to the Codeforces origin", async () => {
        const job = createCodeforcesJob();
        const server = createBridgeServer({ script: "// userscript", job });
        servers.push(server);

        const base = `http://127.0.0.1:${server.port}`;
        const preflight = await fetch(`${base}/v1/codeforces/job`, {
            method: "OPTIONS",
            headers: {
                Origin: "https://codeforces.com",
                "Access-Control-Request-Method": "GET",
                "Access-Control-Request-Headers": "authorization,x-neoj-userscript",
                "Access-Control-Request-Private-Network": "true",
            },
        });
        expect(preflight.status).toBe(204);
        expect(preflight.headers.get("access-control-allow-origin")).toBe("https://codeforces.com");

        const atCoderOrigin = await fetch(`${base}/v1/codeforces/job`, {
            headers: { ...authHeaders(server.token), Origin: "https://atcoder.jp" },
        });
        expect(atCoderOrigin.status).toBe(403);

        const jobResponse = await fetch(`${base}/v1/codeforces/job`, {
            headers: authHeaders(server.token),
        });
        expect(jobResponse.status).toBe(200);
        expect(await jobResponse.json()).toEqual(job);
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
            platform: "atcoder",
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

    it("posts a Codeforces job and keeps the reported submission URL", async () => {
        const seen: Array<CodeforcesBridgeJob> = [];

        const submission = await runBridgeSubmission({
            platform: "codeforces",
            source: "int main() { return 0; }\n",
            problemUrl: "https://codeforces.com/problemset/problem/1900/B",
            submitUrl: codeforcesSubmitUrl,
            contestId: "1900",
            problemIndex: "B",
            languageId: "89",
            timeoutSeconds: 5,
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
                    await fetch(`${base}/v1/codeforces/job`, {
                        headers: authHeaders(handshake.token),
                    })
                ).json()) as CodeforcesBridgeJob;
                seen.push(job);
                await fetch(`${base}/v1/codeforces/result`, {
                    method: "POST",
                    headers: {
                        ...authHeaders(handshake.token),
                        "Content-Type": "application/json",
                    },
                    body: JSON.stringify({
                        nonce: job.nonce,
                        status: "submitted",
                        submissionUrl: "https://codeforces.com/contest/1900/submission/12345",
                    }),
                });
                return true;
            },
        });

        expect(submission).toEqual({
            submissionId: undefined,
            submissionUrl: "https://codeforces.com/contest/1900/submission/12345",
        });
        expect(seen).toHaveLength(1);
        expect(seen[0]).toMatchObject({
            platform: "codeforces",
            problemIndex: "B",
            languageId: "89",
            contestId: "1900",
            submitUrl: codeforcesSubmitUrl,
        });
    });

    it("ignores a submission URL from another platform", async () => {
        const submission = await runBridgeSubmission({
            platform: "codeforces",
            source: "source",
            problemUrl: "https://codeforces.com/problemset/problem/1900/B",
            submitUrl: codeforcesSubmitUrl,
            contestId: "1900",
            problemIndex: "B",
            languageId: "89",
            timeoutSeconds: 5,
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
                    await fetch(`${base}/v1/codeforces/job`, {
                        headers: authHeaders(handshake.token),
                    })
                ).json()) as CodeforcesBridgeJob;
                await fetch(`${base}/v1/codeforces/result`, {
                    method: "POST",
                    headers: {
                        ...authHeaders(handshake.token),
                        "Content-Type": "application/json",
                    },
                    body: JSON.stringify({
                        nonce: job.nonce,
                        status: "submitted",
                        submissionUrl: "https://atcoder.jp/contests/abc001/submissions/1",
                    }),
                });
                return true;
            },
        });

        expect(submission).toEqual({
            submissionId: undefined,
            submissionUrl: "https://codeforces.com/contest/1900/my",
        });
    });

    it("gives up when no userscript connects", async () => {
        await expect(
            runBridgeSubmission({
                platform: "atcoder",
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

    it("stops when the installed userscript is out of date", async () => {
        const delays: number[] = [];
        await expect(
            runBridgeSubmission({
                platform: "atcoder",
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
                    await fetch(`http://127.0.0.1:${handshake.port}/v1/atcoder/job`, {
                        headers: {
                            Authorization: `Bearer ${handshake.token}`,
                            [userscriptHeader]: "0",
                        },
                    });
                    return true;
                },
                dependencies: {
                    sleep: async (milliseconds) => {
                        delays.push(milliseconds);
                    },
                },
            }),
        ).rejects.toThrow("The neoj userscript is out of date.");
        expect(delays).toContain(userscriptServeGraceMs);
    });

    it("reports the message from a failed submission", async () => {
        await expect(
            runBridgeSubmission({
                platform: "atcoder",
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
        const messages: string[] = [];
        const delays: number[] = [];
        const token = "b".repeat(32);
        const completed = await installUserscript({
            open: true,
            info: (message) => messages.push(message),
            timeoutMs: 1000,
            sleep: async (milliseconds) => {
                delays.push(milliseconds);
            },
            getToken: async () => token,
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
        expect(messages.join("\n")).toContain("/v1/userscript.user.js");
        expect(messages.join("\n")).toContain('fallback = "userscript-clip"');
        expect(messages.join("\n")).toContain("neoj serve");
        // The timeout race and the grace period both use the injected sleep.
        expect(delays).toContain(3000);
    });

    it("keeps serving the script during the grace period", async () => {
        let url = "";
        let servedDuringGrace = false;
        const token = "b".repeat(32);
        const completed = await installUserscript({
            open: true,
            info: () => {},
            timeoutMs: 1000,
            getToken: async () => token,
            sleep: async (milliseconds) => {
                if (milliseconds !== 3000 || url === "") {
                    return;
                }
                const response = await fetch(url);
                servedDuringGrace =
                    response.ok && (await response.text()) === renderUserscriptSource(token);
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

describe("bundled userscript", () => {
    it("matches the checked-in userscript", async () => {
        const file = join(process.cwd(), "src", "assets", "userscript", "neoj.user.js");
        expect(userscriptSource).toBe(await Bun.file(file).text());
        for (const grant of [
            "GM.getValue",
            "GM.setValue",
            "GM.registerMenuCommand",
            "unsafeWindow",
        ]) {
            expect(userscriptSource).toContain(`@grant        ${grant}`);
        }
        expect(userscriptSource).not.toContain("@grant        none");
        // Single-page sites need the script on their whole origin so in-page
        // navigation can add the button without a reload.
        for (const origin of [
            "https://atcoder.jp",
            "https://codeforces.com",
            "https://yukicoder.me",
            "https://judge.u-aizu.ac.jp",
            "https://onlinejudge.u-aizu.ac.jp",
            "https://mofecoder.com",
            "https://www.mofecoder.com",
            "https://www.share-oj.net",
        ]) {
            expect(userscriptSource).toContain(`@match        ${origin}/*`);
        }
        expect(userscriptSource).toContain(`const SERVE_PORT = ${servePort};`);
        expect(userscriptSource).toContain(`"${userscriptTokenPlaceholder}"`);
        expect(userscriptSource).toContain("Download with neoj");
        expect(userscriptSource).toContain("setupDownloadButton");
        expect(userscriptSource).not.toContain("Alt+Shift+D");
        expect(userscriptSource).not.toContain("Option+Shift+D");
        expect(userscriptSource).toContain("watchNavigation");
        expect(userscriptSource).toContain('["pushState", "replaceState"]');
        expect(userscriptSource).toContain('pageWindow.addEventListener("popstate"');
        expect(userscriptSource).toContain('pageWindow.addEventListener("hashchange"');
        expect(userscriptSource).toContain('pageWindow.addEventListener("pageshow"');
        expect(userscriptSource).toContain("DOWNLOAD_BUTTON_SETTING_KEY");
        expect(userscriptSource).toContain("GM.getValue");
        expect(userscriptSource).toContain("GM.setValue");
        expect(userscriptSource).toContain("GM.registerMenuCommand");
        expect(userscriptSource).toContain("neoj: Download this problem");
        expect(userscriptSource).toContain("neoj: Show/hide download button");
        expect(userscriptSource).toContain("unsafeWindow");
        // The Codeforces form has a control named `action`, which shadows the
        // form's `action` property, so the script reads the attribute instead.
        expect(userscriptSource).not.toContain("fetch(form.action");
        expect(userscriptSource).toContain('getAttribute("action")');
        // The script resolves the platform from the page, so the job and result
        // endpoints are never hardcoded to AtCoder.
        expect(userscriptSource).not.toContain("/v1/atcoder");
        // An outdated script opens the install page the same way `neoj
        // userscript install` does.
        expect(userscriptSource).toContain(`const USERSCRIPT_PATH = "${bridgeUserscriptPath}";`);
        // A rejected AtCoder submission is the form page with status 200, so
        // the script reads the reason from the alert elements.
        expect(userscriptSource).toContain('div[role="alert"]');
        expect(userscriptSource).toContain("alertText");
        expect(userscriptSource).toContain("rejectionMessage");
        // Cloudflare adds the Turnstile token field after the page loads, so a
        // missing field is not "no challenge": wait while the widget is present.
        expect(userscriptSource).toContain("TURNSTILE_WIDGET_SELECTOR");
        expect(userscriptSource).toContain('".cf-turnstile"');
        expect(userscriptSource).toContain("hasTurnstileWidget");
        // The UI lives in a shadow root using shadcn-style tokens and toasts,
        // so host page CSS cannot affect it and it cannot affect the page.
        expect(userscriptSource).toContain("attachShadow");
        expect(userscriptSource).toContain("UI_HOST_ID");
        expect(userscriptSource).toContain("--background");
        expect(userscriptSource).toContain("--destructive");
        expect(userscriptSource).toContain("neoj-toast");
        expect(userscriptSource).toContain('data-variant="destructive"');
        expect(userscriptSource).toContain("prefers-color-scheme: dark");
        expect(userscriptSource).toContain("prefers-reduced-motion: reduce");
        expect(userscriptSource).toContain("TOAST_LIFETIME_MS");
        expect(userscriptSource).toContain("scheduleHide(kind)");
        expect(userscriptSource).toContain("neoj-toast-logo");
    });

    it("keeps the metadata and runtime version in sync with the CLI", () => {
        // The script ships with the CLI, so both versions move together.
        expect(userscriptVersion).toBe(cliPackage.version);
        expect(expectedUserscriptVersion).toBe(cliPackage.version);
        expect(userscriptSource).toContain(`// @version      ${cliPackage.version}`);
        expect(userscriptSource).toContain(`const VERSION = "${cliPackage.version}";`);
    });

    it("inlines the wordmark shown in the toast", async () => {
        // The toast cannot load a local file, so the wordmark is copied into the
        // script; keep the copy in step with the documentation asset.
        const logo = await Bun.file(
            join(process.cwd(), "docs", "src", "assets", "logo.svg"),
        ).text();
        const paths = [...logo.matchAll(/ d="([^"]+)"/gu)].map((match) => match[1] as string);
        expect(paths.length).toBeGreaterThan(0);
        for (const path of paths) {
            expect(userscriptSource).toContain(`d="${path}"`);
        }
    });

    it("renders the serve token into every served copy", () => {
        const token = "0123456789abcdef0123456789abcdef";
        const rendered = renderUserscriptSource(token);
        expect(rendered).toContain(`const SERVE_TOKEN = "${token}";`);
        expect(rendered).not.toContain(userscriptTokenPlaceholder);
        expect(() => renderUserscriptSource("short")).toThrow("32 lowercase hexadecimal");
    });
});

describe("AtCoderTurnstileError", () => {
    it("names the submission page", () => {
        const error = new AtCoderTurnstileError(submitUrl);
        expect(error).toBeInstanceOf(Error);
        expect(error.submitUrl).toBe(submitUrl);
    });
});
