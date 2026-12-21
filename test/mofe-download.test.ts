import { afterEach, describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { contestSources } from "@/feature/contest-sources";
import { downloadProblem } from "@/feature/download";
import { replaceAuth } from "@/lib/auth";
import { readProblemMetadata } from "@/lib/project/problem-metadata";

import { installMemoryAuthStore } from "./helpers/mock-auth-store";

const originalFetch = globalThis.fetch;
const originalCwd = process.cwd();
const originalUserProfile = process.env.USERPROFILE;
const originalHome = process.env.HOME;
const originalLocalAppData = process.env.LOCALAPPDATA;
let testRoot: string | undefined;

function setFetch(handler: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch>): void {
    globalThis.fetch = Object.assign(handler, { preconnect: originalFetch.preconnect });
}

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
    });
}

function savedMofeAuth(overrides: Record<string, string> = {}) {
    return {
        accessToken: "tok",
        client: "client-id",
        uid: "alice",
        expiry: String(Math.floor(Date.now() / 1000) + 3600),
        username: "alice",
        ...overrides,
    };
}

async function createProject(): Promise<string> {
    testRoot = await mkdtemp(join(tmpdir(), "neoj-mofe-download-test-"));
    const home = join(testRoot, "home");
    await mkdir(home, { recursive: true });
    await Bun.write(join(testRoot, "neoj.toml"), "");
    process.env.USERPROFILE = home;
    process.env.HOME = home;
    process.env.LOCALAPPDATA = join(testRoot, "local-app-data");
    process.chdir(testRoot);
    return testRoot;
}

function problemResponse() {
    return jsonResponse({
        slug: "abc123_a",
        position: "A",
        name: "A + B",
        samples: [{ input: "1 2\n", output: "3\n" }],
    });
}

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
    if (testRoot !== undefined) {
        await rm(testRoot, { recursive: true, force: true, maxRetries: 3 });
        testRoot = undefined;
    }
});

describe("MOFE download", () => {
    it("downloads samples and records the canonical URL and derived key", async () => {
        installMemoryAuthStore();
        const root = await createProject();
        const requests: Array<{ url: string; headers: Headers }> = [];
        setFetch(async (input, init) => {
            const url = String(input);
            requests.push({ url, headers: new Headers(init?.headers) });
            if (url === "https://api.mofecoder.com/api/contests/abc123/tasks/task_a") {
                return problemResponse();
            }
            throw new Error(`Unexpected fetch: ${url}`);
        });

        await downloadProblem("https://www.mofecoder.com/contests/abc123/tasks/task_a");

        expect(requests).toHaveLength(1);
        expect(requests[0]?.headers.get("access-token")).toBeNull();
        await expect(readProblemMetadata(root)).resolves.toEqual({
            url: "https://mofecoder.com/contests/abc123/tasks/task_a",
            title: "A + B",
            key: { platform: "mofe", slug: "abc123_task_a" },
        });
        await expect(Bun.file(join(root, "test", "sample-1.in")).text()).resolves.toContain("1 2");
    });

    it("attaches a valid saved token and falls back to anonymous when it is rejected", async () => {
        installMemoryAuthStore();
        const root = await createProject();
        await replaceAuth("mofe", savedMofeAuth());
        const requests: Array<{ url: string; headers: Headers }> = [];
        setFetch(async (input, init) => {
            const url = String(input);
            const headers = new Headers(init?.headers);
            requests.push({ url, headers });
            if (url === "https://api.mofecoder.com/api/auth/validate_token") {
                return jsonResponse({ data: { id: 1 } });
            }
            if (url === "https://api.mofecoder.com/api/contests/abc123/tasks/task_a") {
                expect(headers.get("access-token")).toBe("tok");
                expect(headers.get("client")).toBe("client-id");
                expect(headers.get("uid")).toBe("alice");
                return problemResponse();
            }
            throw new Error(`Unexpected fetch: ${url}`);
        });

        await downloadProblem("https://mofecoder.com/contests/abc123/tasks/task_a");
        expect(requests.map((request) => request.url)).toEqual([
            "https://api.mofecoder.com/api/auth/validate_token",
            "https://api.mofecoder.com/api/contests/abc123/tasks/task_a",
        ]);
        await expect(readProblemMetadata(root)).resolves.toMatchObject({
            key: { platform: "mofe", slug: "abc123_task_a" },
        });

        await replaceAuth("mofe", savedMofeAuth());
        requests.length = 0;
        setFetch(async (input, init) => {
            const url = String(input);
            const headers = new Headers(init?.headers);
            requests.push({ url, headers });
            if (url === "https://api.mofecoder.com/api/auth/validate_token") {
                return jsonResponse({ error: "invalid" }, 401);
            }
            if (url === "https://api.mofecoder.com/api/contests/abc123/tasks/task_a") {
                expect(headers.get("access-token")).toBeNull();
                expect(headers.get("client")).toBeNull();
                expect(headers.get("uid")).toBeNull();
                return problemResponse();
            }
            throw new Error(`Unexpected fetch: ${url}`);
        });

        await downloadProblem("https://mofecoder.com/contests/abc123/tasks/task_a");
        expect(requests.map((request) => request.url)).toEqual([
            "https://api.mofecoder.com/api/auth/validate_token",
            "https://api.mofecoder.com/api/contests/abc123/tasks/task_a",
        ]);
    });

    it("uses anonymous requests when no saved token exists", async () => {
        installMemoryAuthStore();
        await createProject();
        let fetched = false;
        setFetch(async (input, init) => {
            fetched = true;
            expect(String(input)).toBe(
                "https://api.mofecoder.com/api/contests/abc123/tasks/task_a",
            );
            expect(new Headers(init?.headers).get("access-token")).toBeNull();
            return problemResponse();
        });

        await downloadProblem("https://mofecoder.com/contests/abc123/tasks/task_a");
        expect(fetched).toBe(true);
    });
});

describe("MOFE contest source", () => {
    it("fetches the contest with a validated save token and falls back anonymously", async () => {
        installMemoryAuthStore();
        await replaceAuth("mofe", savedMofeAuth());
        const requests: Array<{ url: string; headers: Headers }> = [];
        setFetch(async (input, init) => {
            const url = String(input);
            const headers = new Headers(init?.headers);
            requests.push({ url, headers });
            if (url === "https://api.mofecoder.com/api/auth/validate_token") {
                return jsonResponse({ data: { id: 1 } });
            }
            if (url === "https://api.mofecoder.com/api/contests/abc123") {
                expect(headers.get("access-token")).toBe("tok");
                return jsonResponse({
                    name: "Test Contest",
                    tasks: [
                        { slug: "abc123_a", name: "A + B", position: "A" },
                        { slug: "abc123_b", name: "Product", position: "B" },
                    ],
                });
            }
            throw new Error(`Unexpected fetch: ${url}`);
        });

        await expect(
            contestSources.mofe.fetchContest({
                platform: "mofe",
                id: "abc123",
                url: "https://mofecoder.com/contests/abc123",
            }),
        ).resolves.toEqual({
            url: "https://mofecoder.com/contests/abc123",
            name: "Test Contest",
            problems: [
                {
                    label: "A",
                    title: "A + B",
                    url: "https://mofecoder.com/contests/abc123/tasks/abc123_a",
                },
                {
                    label: "B",
                    title: "Product",
                    url: "https://mofecoder.com/contests/abc123/tasks/abc123_b",
                },
            ],
        });
        expect(requests.map((request) => request.url)).toEqual([
            "https://api.mofecoder.com/api/auth/validate_token",
            "https://api.mofecoder.com/api/contests/abc123",
        ]);

        requests.length = 0;
        setFetch(async (input, init) => {
            const url = String(input);
            const headers = new Headers(init?.headers);
            requests.push({ url, headers });
            if (url === "https://api.mofecoder.com/api/auth/validate_token") {
                return jsonResponse({ error: "invalid" }, 401);
            }
            if (url === "https://api.mofecoder.com/api/contests/abc123") {
                expect(headers.get("access-token")).toBeNull();
                return jsonResponse({ name: "Test Contest", tasks: [] });
            }
            throw new Error(`Unexpected fetch: ${url}`);
        });
        await expect(
            contestSources.mofe.fetchContest({
                platform: "mofe",
                id: "abc123",
                url: "https://mofecoder.com/contests/abc123",
            }),
        ).resolves.toEqual({
            url: "https://mofecoder.com/contests/abc123",
            name: "Test Contest",
            problems: [],
        });
    });
});
