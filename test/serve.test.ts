import { afterEach, describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runServe } from "@/feature/serve";
import { writeUserscript } from "@/feature/userscript";
import {
    serveDownloadPath,
    serveOrigins,
    servePort,
    serveServiceName,
    serveStatusPath,
    serveUserscriptPath,
} from "@/lib/serve/protocol";
import {
    createServeServer,
    maxServeHtmlLength,
    type CreateServeServerOptions,
    type ServeDownloadRequest,
    type ServeServer,
} from "@/lib/serve/server";
import { getServeToken, serveTokenFilePath } from "@/lib/serve/token";
import { expectedUserscriptVersion, userscriptHeader } from "@/lib/submit-bridge/protocol";
import { isAllowedLoopbackHost } from "@/lib/util/loopback";

const token = "0123456789abcdef0123456789abcdef";
const originalCwd = process.cwd();
const originalUserProfile = process.env.USERPROFILE;
const originalHome = process.env.HOME;
const originalLocalAppData = process.env.LOCALAPPDATA;
const testRoots: string[] = [];
const servers: ServeServer[] = [];

afterEach(async () => {
    for (const server of servers.splice(0)) {
        server.stop();
    }
    process.chdir(originalCwd);
    for (const [key, value] of [
        ["USERPROFILE", originalUserProfile],
        ["HOME", originalHome],
        ["LOCALAPPDATA", originalLocalAppData],
    ] as const) {
        if (value === undefined) {
            delete process.env[key];
        } else {
            process.env[key] = value;
        }
    }
    for (const root of testRoots.splice(0)) {
        await rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
});

async function createTestRoot(): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), "neoj-serve-test-"));
    testRoots.push(root);
    return root;
}

function authHeaders(origin = "https://atcoder.jp"): Record<string, string> {
    return {
        Origin: origin,
        Authorization: `Bearer ${token}`,
        [userscriptHeader]: String(expectedUserscriptVersion),
        "Content-Type": "application/json",
    };
}

function startServer(
    overrides: Partial<CreateServeServerOptions> & {
        handleDownload?: CreateServeServerOptions["handleDownload"];
    } = {},
) {
    const seen: ServeDownloadRequest[] = [];
    const server = createServeServer({
        projectRoot: "/tmp/neoj-serve-project",
        token,
        script: "// rendered userscript",
        port: 0,
        handleDownload: async (request) => {
            seen.push(request);
            return { title: "Example Problem", sampleCount: 2 };
        },
        ...overrides,
    });
    servers.push(server);
    return { server, seen };
}

async function rawHttpRequest(port: number, request: string): Promise<string> {
    return await new Promise<string>((resolve, reject) => {
        const socket = connect(port, "127.0.0.1", () => {
            socket.end(request);
        });
        let response = "";
        socket.setTimeout(2000, () => socket.destroy(new Error("Raw HTTP request timed out.")));
        socket.on("data", (chunk: Buffer) => {
            response += chunk.toString("utf8");
        });
        socket.on("end", () => resolve(response));
        socket.on("error", reject);
    });
}

function createAtCoderHtml(input: string, output: string): string {
    // Mirror a browser-rendered page: AtCoder's script rewrites the visible
    // time labels without an offset, while the original ISO values stay in
    // the inline script.
    return `<html>
        <head><title>A - Example</title></head>
        <body>
            <script>
                var startTime = moment("2026-10-30T09:00:00+09:00");
                var endTime = moment("2026-10-30T10:00:00+09:00");
            </script>
            <div id="task-statement">
                <div class="part"><h3>入力例 1</h3><pre>${input}</pre></div>
                <div class="part"><h3>出力例 1</h3><pre>${output}</pre></div>
            </div>
            <div class="contest-duration">
                <time class="fixtime-full">2026-10-30(Fri) 09:00</time>
                <time class="fixtime-full">2026-10-30(Fri) 10:00</time>
            </div>
        </body>
    </html>`;
}

describe("serve protocol", () => {
    it("allows the supported platform origins and loopback hosts", () => {
        expect(servePort).toBe(38421);
        expect(serveOrigins).toEqual(
            new Set([
                "https://atcoder.jp",
                "https://codeforces.com",
                "https://yukicoder.me",
                "https://judge.u-aizu.ac.jp",
                "https://onlinejudge.u-aizu.ac.jp",
                "https://mofecoder.com",
                "https://www.mofecoder.com",
                "https://www.share-oj.net",
            ]),
        );
        expect(isAllowedLoopbackHost("127.0.0.1:38421", 38421)).toBe(true);
        expect(isAllowedLoopbackHost("localhost:38421", 38421)).toBe(true);
        expect(isAllowedLoopbackHost("127.0.0.1:38422", 38421)).toBe(false);
        expect(isAllowedLoopbackHost(null, 38421)).toBe(false);
    });
});

describe("serve token store", () => {
    it("creates a private token once and reuses it", async () => {
        const dataDirectory = join(await createTestRoot(), "data");
        const first = await getServeToken({ dataDirectory });

        expect(first).toMatch(/^[0-9a-f]{32}$/u);
        expect(await readFile(serveTokenFilePath(dataDirectory), "utf8")).toBe(`${first}\n`);
        expect(await getServeToken({ dataDirectory })).toBe(first);

        if (process.platform !== "win32") {
            expect((await stat(dataDirectory)).mode & 0o777).toBe(0o700);
            expect((await stat(serveTokenFilePath(dataDirectory))).mode & 0o777).toBe(0o600);
        }
    });

    it("reports a malformed token file with its path instead of replacing it", async () => {
        const dataDirectory = join(await createTestRoot(), "data");
        await mkdir(dataDirectory, { recursive: true });
        const path = serveTokenFilePath(dataDirectory);
        await writeFile(path, "not-a-token\n");

        await expect(getServeToken({ dataDirectory })).rejects.toThrow(
            `The neoj serve token file "${path}" is malformed.`,
        );
        expect(await readFile(path, "utf8")).toBe("not-a-token\n");
    });
});

describe("serve server", () => {
    it("serves the status and userscript only for loopback Host headers", async () => {
        const { server } = startServer();

        const status = await fetch(`${server.url}${serveStatusPath}`);
        expect(status.status).toBe(200);
        expect(await status.json()).toEqual({
            service: serveServiceName,
            projectRoot: "/tmp/neoj-serve-project",
        });

        const script = await fetch(`${server.url}${serveUserscriptPath}`, {
            headers: { Origin: "https://atcoder.jp" },
        });
        expect(script.status).toBe(200);
        expect(script.headers.get("content-type")).toContain("text/javascript");
        expect(script.headers.get("access-control-allow-origin")).toBeNull();
        expect(await script.text()).toBe("// rendered userscript");

        const wrongHost = await rawHttpRequest(
            server.port,
            `GET ${serveStatusPath} HTTP/1.1\r\nHost: evil.example\r\nConnection: close\r\n\r\n`,
        );
        expect(wrongHost).toStartWith("HTTP/1.1 403");

        const localhostHost = await rawHttpRequest(
            server.port,
            `GET ${serveStatusPath} HTTP/1.1\r\nHost: localhost:${server.port}\r\nConnection: close\r\n\r\n`,
        );
        expect(localhostHost).toStartWith("HTTP/1.1 200");
    });

    it("validates preflight, origin, token, version, content type, and JSON body", async () => {
        const { server, seen } = startServer();
        const base = server.url;

        const preflight = await fetch(`${base}${serveDownloadPath}`, {
            method: "OPTIONS",
            headers: {
                Origin: "https://atcoder.jp",
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "authorization,content-type,x-neoj-userscript",
                "Access-Control-Request-Private-Network": "true",
                "Access-Control-Request-Local-Network": "true",
            },
        });
        expect(preflight.status).toBe(204);
        expect(preflight.headers.get("access-control-allow-origin")).toBe("https://atcoder.jp");
        expect(preflight.headers.get("access-control-allow-methods")).toContain("POST");
        expect(preflight.headers.get("access-control-allow-headers")).toContain("authorization");
        expect(preflight.headers.get("access-control-allow-private-network")).toBe("true");
        expect(preflight.headers.get("access-control-allow-local-network")).toBe("true");

        const badPreflight = await fetch(`${base}${serveDownloadPath}`, {
            method: "OPTIONS",
            headers: { Origin: "https://example.com", "Access-Control-Request-Method": "POST" },
        });
        expect(badPreflight.status).toBe(403);
        expect(badPreflight.headers.get("access-control-allow-origin")).toBeNull();

        const badOrigin = await fetch(`${base}${serveDownloadPath}`, {
            method: "POST",
            headers: { ...authHeaders("https://example.com") },
            body: JSON.stringify({ url: "https://example.com/x", html: "<html></html>" }),
        });
        expect(badOrigin.status).toBe(403);

        const missingToken = await fetch(`${base}${serveDownloadPath}`, {
            method: "POST",
            headers: {
                Origin: "https://atcoder.jp",
                [userscriptHeader]: String(expectedUserscriptVersion),
                "Content-Type": "application/json",
            },
            body: JSON.stringify({ url: "https://atcoder.jp/x", html: "<html></html>" }),
        });
        expect(missingToken.status).toBe(401);

        const wrongToken = await fetch(`${base}${serveDownloadPath}`, {
            method: "POST",
            headers: { ...authHeaders(), Authorization: `Bearer ${"f".repeat(32)}` },
            body: JSON.stringify({ url: "https://atcoder.jp/x", html: "<html></html>" }),
        });
        expect(wrongToken.status).toBe(401);

        const outdated = await fetch(`${base}${serveDownloadPath}`, {
            method: "POST",
            headers: { ...authHeaders(), [userscriptHeader]: "0.0.0" },
            body: JSON.stringify({ url: "https://atcoder.jp/x", html: "<html></html>" }),
        });
        expect(outdated.status).toBe(426);

        const wrongType = await fetch(`${base}${serveDownloadPath}`, {
            method: "POST",
            headers: { ...authHeaders(), "Content-Type": "text/plain" },
            body: JSON.stringify({ url: "https://atcoder.jp/x", html: "<html></html>" }),
        });
        expect(wrongType.status).toBe(415);

        const invalidJson = await fetch(`${base}${serveDownloadPath}`, {
            method: "POST",
            headers: authHeaders(),
            body: "{",
        });
        expect(invalidJson.status).toBe(400);

        const badSchema = await fetch(`${base}${serveDownloadPath}`, {
            method: "POST",
            headers: authHeaders(),
            body: JSON.stringify({ url: "https://atcoder.jp/x", html: 42 }),
        });
        expect(badSchema.status).toBe(400);

        const mismatchedUrl = await fetch(`${base}${serveDownloadPath}`, {
            method: "POST",
            headers: authHeaders(),
            body: JSON.stringify({
                url: "https://codeforces.com/contest/1/problem/A",
                html: "<html></html>",
            }),
        });
        expect(mismatchedUrl.status).toBe(400);

        const oversizedHtml = await fetch(`${base}${serveDownloadPath}`, {
            method: "POST",
            headers: authHeaders(),
            body: JSON.stringify({
                url: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
                html: "x".repeat(maxServeHtmlLength + 1),
            }),
        });
        expect(oversizedHtml.status).toBe(400);

        const wrongMethod = await fetch(`${base}${serveDownloadPath}`, {
            headers: { Origin: "https://atcoder.jp" },
        });
        expect(wrongMethod.status).toBe(405);

        const notFound = await fetch(`${base}/v1/unknown`);
        expect(notFound.status).toBe(404);
        expect(seen).toHaveLength(0);

        const url = "https://atcoder.jp/contests/abc300/tasks/abc300_a";
        const success = await fetch(`${base}${serveDownloadPath}`, {
            method: "POST",
            headers: authHeaders(),
            body: JSON.stringify({ url, html: "<html>problem</html>" }),
        });
        expect(success.status).toBe(200);
        expect(success.headers.get("access-control-allow-origin")).toBe("https://atcoder.jp");
        expect(await success.json()).toEqual({
            ok: true,
            title: "Example Problem",
            sampleCount: 2,
        });
        expect(seen).toEqual([{ url, html: "<html>problem</html>" }]);
    });

    it("returns download failures to the browser with the error message", async () => {
        const { server } = startServer({
            handleDownload: async () => {
                throw new Error("Could not parse the problem page.");
            },
        });

        const response = await fetch(`${server.url}${serveDownloadPath}`, {
            method: "POST",
            headers: authHeaders(),
            body: JSON.stringify({
                url: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
                html: "<html>broken</html>",
            }),
        });

        expect(response.status).toBe(422);
        expect(await response.json()).toEqual({
            ok: false,
            error: "Could not parse the problem page.",
        });
    });

    it("processes concurrent downloads one at a time", async () => {
        let releaseFirst: (() => void) | undefined;
        let markFirstStarted: (() => void) | undefined;
        const firstStarted = new Promise<void>((resolve) => {
            markFirstStarted = resolve;
        });
        const firstGate = new Promise<void>((resolve) => {
            releaseFirst = resolve;
        });
        const startedUrls: string[] = [];
        const { server } = startServer({
            handleDownload: async (request) => {
                startedUrls.push(request.url);
                if (startedUrls.length === 1) {
                    markFirstStarted?.();
                    await firstGate;
                }
                return { title: "Example", sampleCount: 1 };
            },
        });

        const firstUrl = "https://atcoder.jp/contests/abc300/tasks/abc300_a";
        const secondUrl = "https://atcoder.jp/contests/abc300/tasks/abc300_b";
        const first = fetch(`${server.url}${serveDownloadPath}`, {
            method: "POST",
            headers: authHeaders(),
            body: JSON.stringify({ url: firstUrl, html: "<html>first</html>" }),
        });
        try {
            await firstStarted;
            const second = fetch(`${server.url}${serveDownloadPath}`, {
                method: "POST",
                headers: authHeaders(),
                body: JSON.stringify({ url: secondUrl, html: "<html>second</html>" }),
            });
            await new Promise((resolve) => setTimeout(resolve, 50));
            expect(startedUrls).toEqual([firstUrl]);
            releaseFirst?.();
            const [firstResponse, secondResponse] = await Promise.all([first, second]);
            expect(firstResponse.status).toBe(200);
            expect(secondResponse.status).toBe(200);
            expect(startedUrls).toEqual([firstUrl, secondUrl]);
        } finally {
            releaseFirst?.();
            await first.catch(() => undefined);
        }
    });
});

describe("runServe", () => {
    it("fails to start a second server and names the active project", async () => {
        let markListening: ((server: ServeServer) => void) | undefined;
        const listening = new Promise<ServeServer>((resolve) => {
            markListening = resolve;
        });
        const abort = new AbortController();
        const first = runServe({
            projectRoot: "/tmp/neoj-project-a",
            token,
            script: "// userscript",
            port: 0,
            signal: abort.signal,
            info: () => {},
            error: () => {},
            onListening: (server) => markListening?.(server),
        });
        const server = await listening;
        try {
            await expect(
                runServe({
                    projectRoot: "/tmp/neoj-project-b",
                    token,
                    script: "// userscript",
                    port: server.port,
                    info: () => {},
                    error: () => {},
                }),
            ).rejects.toThrow('neoj serve is already running for project "/tmp/neoj-project-a".');
        } finally {
            abort.abort();
            await first;
        }
    });

    it("downloads a posted problem page into the served project", async () => {
        const projectRoot = await createTestRoot();
        const homeDirectory = join(projectRoot, "home");
        await mkdir(homeDirectory);
        await Bun.write(join(projectRoot, "neoj.toml"), "");
        process.env.USERPROFILE = homeDirectory;
        process.env.HOME = homeDirectory;
        process.env.LOCALAPPDATA = join(projectRoot, "local-app-data");
        process.chdir(projectRoot);

        let markListening: ((server: ServeServer) => void) | undefined;
        const listening = new Promise<ServeServer>((resolve) => {
            markListening = resolve;
        });
        const abort = new AbortController();
        const run = runServe({
            projectRoot,
            token,
            script: `const SERVE_TOKEN = "${token}";`,
            port: 0,
            signal: abort.signal,
            info: () => {},
            error: () => {},
            onListening: (server) => markListening?.(server),
        });
        const originalFetch = globalThis.fetch;
        try {
            const server = await listening;
            Object.defineProperty(globalThis, "fetch", {
                configurable: true,
                writable: true,
                value: async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
                    const url =
                        typeof input === "string"
                            ? input
                            : input instanceof URL
                              ? input.href
                              : input.url;
                    if (!url.startsWith("http://127.0.0.1:")) {
                        throw new Error(`Unexpected network request: ${url}`);
                    }
                    return await originalFetch(input, init);
                },
            });

            const url = "https://atcoder.jp/contests/abc300/tasks/abc300_a";
            const response = await fetch(`${server.url}${serveDownloadPath}`, {
                method: "POST",
                headers: authHeaders(),
                body: JSON.stringify({
                    url,
                    html: createAtCoderHtml("1 2\n", "3\n"),
                }),
            });

            expect(response.status).toBe(200);
            expect(await response.json()).toEqual({
                ok: true,
                title: "A - Example",
                sampleCount: 1,
            });
            expect(await Bun.file(join(projectRoot, "test", "sample-1.in")).text()).toBe("1 2\n");
            expect(await Bun.file(join(projectRoot, "test", "sample-1.out")).text()).toBe("3\n");
            await expect(
                Bun.file(join(projectRoot, ".neoj", "problem.json")).json(),
            ).resolves.toEqual({
                url,
                title: "A - Example",
                contestrange: {
                    start: "2026-10-30T00:00:00Z",
                    end: "2026-10-30T01:00:00Z",
                },
            });
        } finally {
            Object.defineProperty(globalThis, "fetch", {
                configurable: true,
                writable: true,
                value: originalFetch,
            });
            abort.abort();
            await run;
        }
    });

    it("applies templates and stashes working files like download", async () => {
        const projectRoot = await createTestRoot();
        const outsideDirectory = await createTestRoot();
        const homeDirectory = join(projectRoot, "home");
        await mkdir(homeDirectory);
        await mkdir(join(projectRoot, "src"));
        await mkdir(join(projectRoot, "template"));
        await Bun.write(join(projectRoot, "template", "main.cpp"), "template");
        await Bun.write(join(projectRoot, "src", "main.cpp"), "work");
        await Bun.write(
            join(projectRoot, "neoj.toml"),
            '[source]\nfolder = "src"\n[template]\nenable = true\nfolder = "template"\n[stash]\nauto_stash = true\nauto_apply = true\n',
        );
        process.env.USERPROFILE = homeDirectory;
        process.env.HOME = homeDirectory;
        process.env.LOCALAPPDATA = join(projectRoot, "local-app-data");
        process.chdir(outsideDirectory);

        let markListening: ((server: ServeServer) => void) | undefined;
        const listening = new Promise<ServeServer>((resolve) => {
            markListening = resolve;
        });
        const abort = new AbortController();
        const run = runServe({
            projectRoot,
            token,
            script: `const SERVE_TOKEN = "${token}";`,
            port: 0,
            signal: abort.signal,
            info: () => {},
            error: () => {},
            onListening: (server) => markListening?.(server),
        });
        const originalFetch = globalThis.fetch;
        try {
            const server = await listening;
            Object.defineProperty(globalThis, "fetch", {
                configurable: true,
                writable: true,
                value: async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
                    const url =
                        typeof input === "string"
                            ? input
                            : input instanceof URL
                              ? input.href
                              : input.url;
                    if (!url.startsWith("http://127.0.0.1:")) {
                        throw new Error(`Unexpected network request: ${url}`);
                    }
                    return await originalFetch(input, init);
                },
            });

            const postProblem = async (url: string, input: string, output: string) => {
                const response = await fetch(`${server.url}${serveDownloadPath}`, {
                    method: "POST",
                    headers: authHeaders(),
                    body: JSON.stringify({ url, html: createAtCoderHtml(input, output) }),
                });
                expect(response.status).toBe(200);
            };
            const problemA = "https://atcoder.jp/contests/abc300/tasks/abc300_a";
            const problemB = "https://atcoder.jp/contests/abc300/tasks/abc300_b";

            await postProblem(problemA, "1 2\n", "3\n");
            expect(await Bun.file(join(projectRoot, "test", "sample-1.in")).text()).toBe("1 2\n");
            expect(await Bun.file(join(projectRoot, "src", "main.cpp")).text()).toBe("template");

            await Bun.write(join(projectRoot, "src", "main.cpp"), "my solution");
            await Bun.write(join(projectRoot, "test", "sample-1.in"), "custom");
            await postProblem(problemB, "4 5\n", "9\n");

            expect(await Bun.file(join(projectRoot, "test", "sample-1.in")).text()).toBe("4 5\n");
            expect(await Bun.file(join(projectRoot, "src", "main.cpp")).text()).toBe("template");
            expect(
                await Bun.file(
                    join(
                        projectRoot,
                        ".neoj",
                        "stash",
                        "atcoder",
                        "abc300_a",
                        "default",
                        "files",
                        "test",
                        "sample-1.in",
                    ),
                ).text(),
            ).toBe("custom");
            expect(
                await Bun.file(
                    join(
                        projectRoot,
                        ".neoj",
                        "stash",
                        "atcoder",
                        "abc300_a",
                        "default",
                        "files",
                        "src",
                        "main.cpp",
                    ),
                ).text(),
            ).toBe("my solution");

            await postProblem(problemA, "1 2\n", "3\n");
            expect(await Bun.file(join(projectRoot, "test", "sample-1.in")).text()).toBe("custom");
            expect(await Bun.file(join(projectRoot, "src", "main.cpp")).text()).toBe("my solution");
        } finally {
            Object.defineProperty(globalThis, "fetch", {
                configurable: true,
                writable: true,
                value: originalFetch,
            });
            abort.abort();
            await run;
        }
    });
});

describe("writeUserscript", () => {
    it("prints the userscript with the saved token filled in", async () => {
        const chunks: string[] = [];
        await writeUserscript(
            {
                write: (chunk: string) => {
                    chunks.push(chunk);
                    return true;
                },
            },
            async () => token,
        );

        const output = chunks.join("");
        expect(output).toContain(`const SERVE_TOKEN = "${token}";`);
        expect(output).toContain("@match        https://yukicoder.me/*");
    });
});
