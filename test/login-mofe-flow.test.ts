import { afterEach, describe, expect, it, mock } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import "./helpers/mock-auth-paths";
import { installMemoryAuthStore } from "./helpers/mock-auth-store";

const originalFetch = globalThis.fetch;
const originalCwd = process.cwd();
const originalUserProfile = process.env.USERPROFILE;
const originalHome = process.env.HOME;
const originalLocalAppData = process.env.LOCALAPPDATA;
let testRoot: string | undefined;

const confirmPrompt = mock(async () => true);
const inputPrompt = mock(async () => "alice");
const passwordPrompt = mock(async () => "secret");

mock.module("@inquirer/prompts", () => ({
    confirm: confirmPrompt,
    input: inputPrompt,
    password: passwordPrompt,
    select: mock(async () => ""),
}));

const { getMofeAuth, loginToMofe } = await import("@/feature/login/mofe");
const { readAuth, replaceAuth } = await import("@/lib/auth");

type FetchHandler = (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch>;

function setFetch(handler: FetchHandler): void {
    globalThis.fetch = Object.assign(handler, { preconnect: originalFetch.preconnect });
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json", ...headers },
    });
}

const validAuth = {
    accessToken: "saved-token",
    client: "saved-client",
    uid: "saved-user",
    expiry: String(Math.floor(Date.now() / 1000) + 3600),
    username: "saved-user",
};

afterEach(async () => {
    globalThis.fetch = originalFetch;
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
    confirmPrompt.mockReset().mockImplementation(async () => true);
    inputPrompt.mockReset().mockImplementation(async () => "alice");
    passwordPrompt.mockReset().mockImplementation(async () => "secret");
    if (testRoot !== undefined) {
        await rm(testRoot, { recursive: true, force: true, maxRetries: 3 });
        testRoot = undefined;
    }
});

describe("loginToMofe", () => {
    it("logs in with username and password and saves only the session headers", async () => {
        installMemoryAuthStore();
        const requests: Array<{ url: string; body: unknown; headers: Headers }> = [];
        setFetch(async (input, init) => {
            requests.push({
                url: String(input),
                body: JSON.parse(String(init?.body)),
                headers: new Headers(init?.headers),
            });
            return jsonResponse({ data: { id: 1 } }, 200, {
                "access-token": "tok",
                client: "client-id",
                uid: "alice",
                expiry: "4102444800",
            });
        });
        inputPrompt.mockImplementation(async () => " alice ");

        await expect(loginToMofe()).resolves.toEqual({ username: "alice" });

        expect(requests).toHaveLength(1);
        expect(requests[0]?.url).toBe("https://api.mofecoder.com/api/auth/sign_in");
        expect(requests[0]?.body).toEqual({ name: "alice", password: "secret" });
        await expect(readAuth()).resolves.toEqual({
            mofe: {
                accessToken: "tok",
                client: "client-id",
                uid: "alice",
                expiry: "4102444800",
                username: "alice",
            },
        });
        const saved = await readAuth();
        expect(JSON.stringify(saved)).not.toContain("secret");
        expect(getMofeAuth(saved.mofe)).toEqual({
            accessToken: "tok",
            client: "client-id",
            uid: "alice",
            expiry: "4102444800",
            username: "alice",
        });
    });

    it("reports invalid credentials actions without saving anything", async () => {
        installMemoryAuthStore();
        setFetch(async () =>
            jsonResponse({ success: false, errors: ["Invalid login credentials"] }, 401),
        );

        await expect(loginToMofe()).rejects.toThrow("MOFE username or password is incorrect.");
        await expect(readAuth()).resolves.toEqual({});
    });

    it("reports rate-limited logins with an actionable message", async () => {
        installMemoryAuthStore();
        setFetch(async () => jsonResponse({ error: "Too many attempts" }, 425));

        await expect(loginToMofe()).rejects.toThrow(
            "MOFE is limiting login attempts. Wait a few minutes and try again.",
        );
    });

    it("asks before replacing an already valid session", async () => {
        installMemoryAuthStore();
        await replaceAuth("mofe", validAuth);
        let fetched = false;
        setFetch(async () => {
            fetched = true;
            return jsonResponse({ data: { id: 1 } });
        });
        confirmPrompt.mockImplementation(async () => false);

        await expect(loginToMofe()).resolves.toBeUndefined();
        expect(fetched).toBe(true);
        expect(inputPrompt).not.toHaveBeenCalled();
        expect(passwordPrompt).not.toHaveBeenCalled();
        await expect(readAuth()).resolves.toEqual({ mofe: validAuth });
    });

    it("submits through auto_login when no session is saved", async () => {
        installMemoryAuthStore();
        testRoot = await mkdtemp(join(tmpdir(), "neoj-login-mofe-flow-test-"));
        const home = join(testRoot, "home");
        await mkdir(home, { recursive: true });
        await mkdir(join(testRoot, "src"), { recursive: true });
        await mkdir(join(testRoot, ".neoj"), { recursive: true });
        await Bun.write(join(testRoot, "src", "main.cpp"), "int main() { return 0; }\n");
        await Bun.write(
            join(testRoot, ".neoj", "problem.json"),
            `${JSON.stringify({
                url: "https://www.mofecoder.com/contests/abc123/tasks/task_a",
                key: { platform: "mofe", slug: "abc123_task_a" },
            })}\n`,
        );
        await Bun.write(
            join(testRoot, "neoj.toml"),
            [
                "[source]",
                'folder = "src"',
                'default = "src/main.cpp"',
                "",
                "[languages.cpp]",
                'source = "src/*.cpp"',
                'run = ["{outfile}"]',
                'submit = { mofe = "cpp23" }',
                "",
                "[login]",
                "auto_login = true",
                "",
                "[submit]",
                "wait = 0",
                "open = false",
            ].join("\n"),
        );
        process.env.USERPROFILE = home;
        process.env.HOME = home;
        process.env.LOCALAPPDATA = join(testRoot, "local-app-data");
        process.chdir(testRoot);
        const urls: string[] = [];
        setFetch(async (input) => {
            const url = String(input);
            urls.push(url);
            if (url === "https://api.mofecoder.com/api/auth/sign_in") {
                return jsonResponse({ data: { id: 1 } }, 200, {
                    "access-token": "auto-token",
                    client: "auto-client",
                    uid: "alice",
                    expiry: "4102444800",
                });
            }
            if (url === "https://api.mofecoder.com/api/auth/validate_token") {
                return jsonResponse({ data: { id: 1 } });
            }
            if (
                url ===
                "https://api.mofecoder.com/api/contests/abc123/tasks/task_a/submit?lang=cpp23"
            ) {
                return new Response(null, { status: 200 });
            }
            throw new Error(`Unexpected fetch: ${url}`);
        });
        const { loadConfig } = await import("@/lib/project/config");
        const { runSubmit } = await import("@/feature/submit");
        let stdout = "";
        const stream = {
            write(chunk: string) {
                stdout += chunk;
                return true;
            },
        };

        const result = await runSubmit({
            projectRoot: testRoot,
            config: await loadConfig(),
            cwd: testRoot,
            waitSeconds: 0,
            yes: true,
            open: false,
            stdout: stream,
            stderr: stream,
        });

        expect(result).toMatchObject({
            status: "submitted",
            submissionUrl: "https://mofecoder.com/contests/abc123/submissions/me",
        });
        expect(stdout).toContain("https://mofecoder.com/contests/abc123/submissions/me");
        expect(urls).toEqual([
            "https://api.mofecoder.com/api/auth/sign_in",
            "https://api.mofecoder.com/api/auth/validate_token",
            "https://api.mofecoder.com/api/contests/abc123/tasks/task_a/submit?lang=cpp23",
        ]);
        await expect(readAuth()).resolves.toEqual({
            mofe: {
                accessToken: "auto-token",
                client: "auto-client",
                uid: "alice",
                expiry: "4102444800",
                username: "alice",
            },
        });
    });

    it("replaces the session when the user confirms", async () => {
        installMemoryAuthStore();
        await replaceAuth("mofe", validAuth);
        setFetch(async (input) => {
            const url = String(input);
            if (url === "https://api.mofecoder.com/api/auth/validate_token") {
                return jsonResponse({ data: { id: 1 } });
            }
            if (url === "https://api.mofecoder.com/api/auth/sign_in") {
                return jsonResponse({ data: { id: 1 } }, 200, {
                    "access-token": "new-token",
                    client: "new-client",
                    uid: "alice",
                    expiry: "4102444800",
                });
            }
            throw new Error(`Unexpected fetch: ${url}`);
        });

        await expect(loginToMofe()).resolves.toEqual({ username: "alice" });
        await expect(readAuth()).resolves.toEqual({
            mofe: {
                accessToken: "new-token",
                client: "new-client",
                uid: "alice",
                expiry: "4102444800",
                username: "alice",
            },
        });
    });
});
