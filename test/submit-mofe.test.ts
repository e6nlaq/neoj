import { afterEach, describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MofeApiError } from "@neoj/api/mofe";

import { describeMofeSubmissionError, runSubmit } from "@/feature/submit";
import { replaceAuth } from "@/lib/auth";
import type { Config } from "@/lib/project/config";

import { installMemoryAuthStore } from "./helpers/mock-auth-store";

const problemUrl = "https://www.mofecoder.com/contests/abc123/tasks/task_a";
const originalCwd = process.cwd();
const originalFetch = globalThis.fetch;
let testRoot: string | undefined;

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

function createCapture(): {
    stream: { write(chunk: string): boolean; isTTY?: boolean };
    text(): string;
} {
    let text = "";
    return {
        stream: {
            write(chunk: string) {
                text += chunk;
                return true;
            },
        },
        text: () => text,
    };
}

function createConfig(overrides: Partial<Config["submit"]> = {}): Config {
    return {
        source: { default: "src/main.cpp" },
        alias: {},
        login: { open_browser: true, auto_login: false },
        submit: {
            confirm: true,
            wait: 3,
            open: true,
            watch: false,
            preview_lines: 5,
            presubmit_timeout: 30,
            presubmit_output_limit: 8,
            check_limit: true,
            fallback: "clip",
            browser_timeout: 120,
            ...overrides,
        },
        testcase: { folder: "test", filename: "sample-{}" },
        handmade: { filename: "handmade-{}" },
        generate: {
            gen: undefined,
            naive: undefined,
            filename: "random-{}",
            count: 1,
            timeout: 10,
            stress_timeout: 10,
            output_limit: 64,
            parallel: true,
        },
        run: { silent: false },
        test: {
            timeout: 10,
            memory: 1024,
            output_limit: 64,
            parallel: true,
            cache: false,
            error: 6,
            ignore_trailing_space: false,
            ignore_trailing_newline: false,
            show_stderr: "always",
            display_lines: 30,
            show_line_numbers: true,
            diff_background: "none",
        },
        languages: {
            cpp: {
                source: "src/*.cpp",
                run: ["{outfile}"],
                submit: { mofe: "cpp23" },
            },
        },
        update: { enabled: true, interval: 259_200 },
        download: { show_sample: false },
        stash: {
            auto_stash: false,
            auto_apply: false,
            force: true,
            expire_days: 0,
            include: ["src/**/*", "judge/**/*", "test/**/*"],
        },
        progress: { osc: "auto" },
        template: { enable: false, exclude: [], mode: "overlay" },
    };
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

async function createProject(source = "int main() { return 0; }\n"): Promise<string> {
    testRoot = await mkdtemp(join(tmpdir(), "neoj-submit-mofe-test-"));
    await Bun.write(join(testRoot, "neoj.toml"), "");
    await mkdir(join(testRoot, "src"), { recursive: true });
    await Bun.write(join(testRoot, "src", "main.cpp"), source);
    await mkdir(join(testRoot, ".neoj"), { recursive: true });
    await Bun.write(
        join(testRoot, ".neoj", "problem.json"),
        `${JSON.stringify({
            url: problemUrl,
            key: { platform: "mofe", slug: "abc123_task_a" },
        })}\n`,
    );
    process.chdir(testRoot);
    return testRoot;
}

afterEach(async () => {
    globalThis.fetch = originalFetch;
    process.chdir(originalCwd);
    if (testRoot !== undefined) {
        await rm(testRoot, { recursive: true, force: true, maxRetries: 3 });
        testRoot = undefined;
    }
});

describe("MOFE submissions", () => {
    it("validates the saved token, posts plain text, and falls back to /submissions/me", async () => {
        installMemoryAuthStore();
        await replaceAuth("mofe", savedMofeAuth());
        const root = await createProject();
        const requests: Array<{
            url: string;
            method: string | undefined;
            headers: Headers;
            body: unknown;
        }> = [];
        setFetch(async (input, init) => {
            const url = String(input);
            requests.push({
                url,
                method: init?.method,
                headers: new Headers(init?.headers),
                body: init?.body,
            });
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
        const stdout = createCapture();
        const infos: string[] = [];

        const result = await runSubmit({
            projectRoot: root,
            config: createConfig({ wait: 0, open: false }),
            cwd: root,
            waitSeconds: 0,
            yes: true,
            open: false,
            stdout: stdout.stream,
            stderr: createCapture().stream,
            dependencies: { info: (message) => infos.push(message) },
        });

        expect(result).toMatchObject({
            status: "submitted",
            submissionUrl: "https://mofecoder.com/contests/abc123/submissions/me",
        });
        expect(result.submissionId).toBeUndefined();
        expect(infos).toContain("Submitted to MOFE.");
        expect(stdout.text()).toContain("https://mofecoder.com/contests/abc123/submissions/me");
        expect(requests).toHaveLength(2);
        expect(requests[0]?.url).toBe("https://api.mofecoder.com/api/auth/validate_token");
        expect(requests[0]?.headers.get("access-token")).toBe("tok");
        expect(requests[1]?.method).toBe("POST");
        expect(requests[1]?.headers.get("Content-Type")).toBe("text/plain");
        expect(requests[1]?.headers.get("access-token")).toBe("tok");
        expect(requests[1]?.headers.get("client")).toBe("client-id");
        expect(requests[1]?.headers.get("uid")).toBe("alice");
        expect(requests[1]?.body).toBe("int main() { return 0; }\n");
    });

    it("uses a submission ID from the response when one is provided", async () => {
        installMemoryAuthStore();
        await replaceAuth("mofe", savedMofeAuth());
        const root = await createProject();
        setFetch(async (input) => {
            const url = String(input);
            if (url === "https://api.mofecoder.com/api/auth/validate_token") {
                return jsonResponse({ data: { id: 1 } });
            }
            if (url.endsWith("/submit?lang=cpp23")) {
                return jsonResponse({ submission_id: 55 });
            }
            throw new Error(`Unexpected fetch: ${url}`);
        });

        const result = await runSubmit({
            projectRoot: root,
            config: createConfig({ wait: 0, open: false }),
            cwd: root,
            waitSeconds: 0,
            yes: true,
            open: false,
            stdout: createCapture().stream,
            stderr: createCapture().stream,
        });

        expect(result).toMatchObject({
            status: "submitted",
            submissionId: "55",
            submissionUrl: "https://mofecoder.com/contests/abc123/submissions/55",
        });
    });

    it("requires a valid session and does not submit when not logged in", async () => {
        installMemoryAuthStore();
        await replaceAuth("mofe", savedMofeAuth({ expiry: "1" }));
        const root = await createProject();
        let fetched = false;
        setFetch(async () => {
            fetched = true;
            return jsonResponse({});
        });

        await expect(
            runSubmit({
                projectRoot: root,
                config: createConfig({ wait: 0, open: false }),
                cwd: root,
                waitSeconds: 0,
                yes: true,
                stdout: createCapture().stream,
                stderr: createCapture().stream,
            }),
        ).rejects.toThrow(
            'Not logged in to MOFE. Run "neoj login mofe" or set login.auto_login = true.',
        );
        expect(fetched).toBe(false);
    });

    it("treats a 401 from token validation as logged out and does not submit", async () => {
        installMemoryAuthStore();
        await replaceAuth("mofe", savedMofeAuth());
        const root = await createProject();
        const urls: string[] = [];
        setFetch(async (input) => {
            urls.push(String(input));
            return jsonResponse({ error: "invalid" }, 401);
        });

        await expect(
            runSubmit({
                projectRoot: root,
                config: createConfig({ wait: 0, open: false }),
                cwd: root,
                waitSeconds: 0,
                yes: true,
                stdout: createCapture().stream,
                stderr: createCapture().stream,
            }),
        ).rejects.toThrow('Not logged in to MOFE. Run "neoj login mofe"');
        expect(urls).toEqual(["https://api.mofecoder.com/api/auth/validate_token"]);
    });

    it("reports a session rejected during submission without logging in again", async () => {
        installMemoryAuthStore();
        await replaceAuth("mofe", savedMofeAuth());
        const root = await createProject();
        const urls: string[] = [];
        setFetch(async (input) => {
            const url = String(input);
            urls.push(url);
            if (url === "https://api.mofecoder.com/api/auth/validate_token") {
                return jsonResponse({ data: { id: 1 } });
            }
            return jsonResponse({ error: "Unauthorized" }, 401);
        });
        const config = createConfig({ wait: 0, open: false });
        config.login.auto_login = true;

        await expect(
            runSubmit({
                projectRoot: root,
                config,
                cwd: root,
                waitSeconds: 0,
                yes: true,
                stdout: createCapture().stream,
                stderr: createCapture().stream,
            }),
        ).rejects.toThrow('The MOFE session has expired. Run "neoj login mofe" and try again.');
        expect(urls.filter((url) => url.endsWith("/auth/sign_in"))).toEqual([]);
    });

    it("reports rate limits with Retry-After and rejects --browser", async () => {
        installMemoryAuthStore();
        await replaceAuth("mofe", savedMofeAuth());
        const root = await createProject();
        setFetch(async (input) => {
            const url = String(input);
            if (url === "https://api.mofecoder.com/api/auth/validate_token") {
                return jsonResponse({ data: { id: 1 } });
            }
            return jsonResponse({ error: "Submission is too early" }, 425, {
                "Retry-After": "30",
            });
        });

        await expect(
            runSubmit({
                projectRoot: root,
                config: createConfig({ wait: 0, open: false }),
                cwd: root,
                waitSeconds: 0,
                yes: true,
                stdout: createCapture().stream,
                stderr: createCapture().stream,
            }),
        ).rejects.toThrow("MOFE is limiting submissions. Wait 30 seconds and try again.");

        await expect(
            runSubmit({
                projectRoot: root,
                config: createConfig({ wait: 0, open: false }),
                cwd: root,
                waitSeconds: 0,
                yes: true,
                browser: true,
                stdout: createCapture().stream,
                stderr: createCapture().stream,
            }),
        ).rejects.toThrow("--browser is only available for AtCoder and Codeforces submissions.");
    });

    it("enforces the 256 KiB limit and allows bypassing it with --ignore-limit", async () => {
        installMemoryAuthStore();
        await replaceAuth("mofe", savedMofeAuth());
        const oversized = "a".repeat(256 * 1024 + 1);
        const root = await createProject(oversized);
        setFetch(async (input) => {
            const url = String(input);
            if (url === "https://api.mofecoder.com/api/auth/validate_token") {
                return jsonResponse({ data: { id: 1 } });
            }
            if (url.endsWith("/submit?lang=cpp23")) {
                return new Response(null, { status: 200 });
            }
            throw new Error(`Unexpected fetch: ${url}`);
        });

        await expect(
            runSubmit({
                projectRoot: root,
                config: createConfig({ wait: 0, open: false }),
                cwd: root,
                waitSeconds: 0,
                yes: true,
                stdout: createCapture().stream,
                stderr: createCapture().stream,
            }),
        ).rejects.toThrow(
            "The source is 256.0 KiB (262,145 bytes), over the MOFE limit of 256 KiB (262,144 bytes). Shorten it by at least 1 B, or pass --ignore-limit to submit anyway.",
        );

        const infos: string[] = [];
        const result = await runSubmit({
            projectRoot: root,
            config: createConfig({ wait: 0, open: false }),
            cwd: root,
            waitSeconds: 0,
            yes: true,
            ignoreLimit: true,
            stdout: createCapture().stream,
            stderr: createCapture().stream,
            dependencies: { info: (message) => infos.push(message) },
        });
        expect(result.status).toBe("submitted");
        expect(infos).toContain(
            "Skipped the source size check (--ignore-limit): 256.0 KiB for a 256 KiB limit.",
        );
    });
});

describe("describeMofeSubmissionError", () => {
    it("maps 401, 403, 422, 425, and 413 to actionable errors", () => {
        const unauthorized = describeMofeSubmissionError(
            new MofeApiError(401, { error: "Unauthorized" }, undefined, "Unauthorized"),
            problemUrl,
        );
        expect(unauthorized.message).toBe(
            'The MOFE session has expired. Run "neoj login mofe" and try again.',
        );

        const forbidden = describeMofeSubmissionError(
            new MofeApiError(403, { error: "Not registered" }, undefined, "Not registered"),
            problemUrl,
        );
        expect(forbidden.message).toBe(
            `MOFE rejected the submission (403: Not registered). Make sure the contest has started and your account is registered for it on the MOFE website, then try again: ${problemUrl}`,
        );

        const invalid = describeMofeSubmissionError(
            new MofeApiError(422, { error: "Invalid language" }, undefined, "Invalid language"),
            problemUrl,
        );
        expect(invalid.message).toBe(
            "MOFE rejected the submission as invalid (422: Invalid language). Check that the language is active and that the source fits the 256 KiB limit, then try again.",
        );

        const limited = describeMofeSubmissionError(
            new MofeApiError(425, { error: "Too early" }, undefined, "Too early", 12),
            problemUrl,
        );
        expect(limited.message).toBe(
            "MOFE is limiting submissions. Wait 12 seconds and try again.",
        );

        const limitedNow = describeMofeSubmissionError(
            new MofeApiError(425, { error: "Too early" }, undefined, "Too early"),
            problemUrl,
        );
        expect(limitedNow.message).toBe(
            "MOFE is limiting submissions. Wait a moment and try again.",
        );

        const tooLarge = describeMofeSubmissionError(
            new MofeApiError(413, "payload too large", undefined, undefined),
            problemUrl,
        );
        expect(tooLarge.message).toBe(
            "MOFE rejected the source because it is too large. The limit is 256 KiB; shorten the source before submitting.",
        );
    });

    it("leaves unrelated errors unchanged", () => {
        const error = new Error("network down");
        expect(describeMofeSubmissionError(error, problemUrl)).toBe(error);
        const otherMofe = new MofeApiError(500, {}, undefined, "boom");
        expect(describeMofeSubmissionError(otherMofe, problemUrl)).toBe(otherMofe);
    });
});
