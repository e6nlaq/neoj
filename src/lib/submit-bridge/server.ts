import { randomBytes, timingSafeEqual } from "node:crypto";

import * as v from "valibot";

import {
    appendBridgeFragment,
    bridgeJobPath,
    bridgeOrigins,
    bridgePlatforms,
    bridgeResultPath,
    bridgeUserscriptPath,
    expectedUserscriptVersion,
    userscriptHeader,
    type BridgeJob,
    type BridgePlatform,
    type BridgeResult,
} from "./protocol";

const resultSchema = v.object({
    nonce: v.pipe(v.string(), v.minLength(1)),
    status: v.picklist(["submitted", "needs-interaction", "failed"]),
    submissionUrl: v.optional(v.string()),
    message: v.optional(v.string()),
});

/**
 * Whether the `Host` header names the loopback server.
 *
 * A page that resolves its own domain to 127.0.0.1 (DNS rebinding) sends its
 * own host here, so refusing every other value keeps the server off the public
 * internet even while it listens on loopback.
 */
export function isAllowedBridgeHost(host: string | null, port: number): boolean {
    return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
}

function createToken(): string {
    return randomBytes(16).toString("hex");
}

/** A promise resolved by the server handlers (they run outside the caller). */
function createSignal<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((accept) => {
        resolve = accept;
    });
    return { promise, resolve };
}

export interface BridgeServer {
    /** The loopback port the browser talks to. */
    readonly port: number;
    /** The one-time token, never printed by the server itself. */
    readonly token: string;
    /** Add the handshake fragment to a submission URL. */
    authorize(submitUrl: string): string;
    /** Resolves when the userscript fetches the job. */
    readonly jobRequested: Promise<void>;
    /** Resolves on the first terminal result the userscript reports. */
    readonly result: Promise<BridgeResult>;
    /** Resolves when the userscript is downloaded. */
    readonly scriptRequested: Promise<void>;
    /** Resolves when a request was refused because the userscript is out of date. */
    readonly outdatedUserscript: Promise<void>;
    /** The URL that serves the userscript. */
    readonly userscriptUrl: string;
    stop(): void;
}

export interface CreateBridgeServerOptions {
    script: string;
    /** Omit to serve only the userscript, for the install command. */
    job?: BridgeJob;
    /** Used when no job is provided; the job's own platform wins otherwise. */
    platform?: BridgePlatform;
    /** Called for every result, including the non-terminal `needs-interaction`. */
    onResult?: (result: BridgeResult) => void;
}

/**
 * Start the loopback server the browser userscript talks to.
 *
 * It binds `127.0.0.1` only and serves a single job guarded by a bearer token.
 * The caller owns the deadline and must call `stop()`.
 */
export function createBridgeServer(options: CreateBridgeServerOptions): BridgeServer {
    const platform = options.job?.platform ?? options.platform ?? bridgePlatforms[0];
    const allowedOrigin = bridgeOrigins[platform];
    const jobPath = bridgeJobPath(platform);
    const resultPath = bridgeResultPath(platform);
    const scriptPath = bridgeUserscriptPath;
    const token = createToken();
    // The CLI stops the server when it gives up, so this only bounds a token
    // that outlives the command because the process was suspended.
    const tokenExpiresAt = Date.now() + 10 * 60_000;
    const jobRequested = createSignal<void>();
    const scriptRequested = createSignal<void>();
    const outdatedUserscript = createSignal<void>();
    const result = createSignal<BridgeResult>();
    let consumed = false;
    let settled = false;

    const authorized = (request: Request): boolean => {
        const header = request.headers.get("authorization") ?? "";
        const prefix = "Bearer ";
        if (!header.startsWith(prefix)) {
            return false;
        }
        const presented = header.slice(prefix.length);
        const presentedBuffer = Buffer.from(presented);
        const tokenBuffer = Buffer.from(token);
        return (
            presentedBuffer.length === tokenBuffer.length &&
            timingSafeEqual(presentedBuffer, tokenBuffer)
        );
    };

    const respond = (
        body: string | null,
        init: { status: number; origin: string | null; preflight?: Request },
    ): Response => {
        const headers = new Headers();
        headers.set("Cache-Control", "no-store");
        if (init.origin === allowedOrigin) {
            headers.set("Access-Control-Allow-Origin", allowedOrigin);
            headers.set("Vary", "Origin");
            if (init.preflight?.headers.get("access-control-request-private-network") === "true") {
                headers.set("Access-Control-Allow-Private-Network", "true");
            }
        }
        return new Response(body, { status: init.status, headers });
    };

    const json = (value: unknown, status: number, origin: string | null): Response => {
        const response = respond(JSON.stringify(value), { status, origin });
        response.headers.set("Content-Type", "application/json; charset=utf-8");
        return response;
    };

    let server: ReturnType<typeof Bun.serve>;
    // Set immediately after `Bun.serve` returns, before any request can arrive.
    let boundPort = 0;

    const handle = async (request: Request): Promise<Response> => {
        const url = new URL(request.url);
        const origin = request.headers.get("origin");

        if (request.method === "OPTIONS") {
            const response = respond(null, {
                status: 204,
                origin,
                preflight: request,
            });
            response.headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
            response.headers.set(
                "Access-Control-Allow-Headers",
                "authorization, content-type, x-neoj-userscript",
            );
            response.headers.set("Access-Control-Max-Age", "600");
            return response;
        }

        if (!isAllowedBridgeHost(request.headers.get("host"), boundPort)) {
            return json({ error: "Unexpected Host header." }, 403, origin);
        }
        if (origin !== null && origin !== allowedOrigin) {
            return json({ error: "Unexpected Origin header." }, 403, origin);
        }

        if (url.pathname === scriptPath) {
            scriptRequested.resolve();
            const response = respond(options.script, { status: 200, origin });
            response.headers.set("Content-Type", "text/javascript; charset=utf-8");
            return response;
        }

        const job = options.job;
        if (job === undefined) {
            return json({ error: "Not found." }, 404, origin);
        }

        if (url.pathname === jobPath) {
            if (request.method !== "GET") {
                return json({ error: "Method not allowed." }, 405, origin);
            }
            if (!authorized(request)) {
                return json({ error: "Invalid bridge token." }, 401, origin);
            }
            if (Date.now() > tokenExpiresAt) {
                return json({ error: "The bridge token expired." }, 410, origin);
            }
            if (request.headers.get(userscriptHeader) !== String(expectedUserscriptVersion)) {
                outdatedUserscript.resolve();
                return json(
                    {
                        error: 'This neoj userscript is out of date. Reinstall it with "neoj userscript install".',
                    },
                    426,
                    origin,
                );
            }
            if (consumed) {
                return json({ error: "The submission job was already taken." }, 404, origin);
            }
            consumed = true;
            jobRequested.resolve();
            return json(job, 200, origin);
        }

        if (url.pathname === resultPath) {
            if (request.method !== "POST") {
                return json({ error: "Method not allowed." }, 405, origin);
            }
            if (!authorized(request)) {
                return json({ error: "Invalid bridge token." }, 401, origin);
            }
            if (Date.now() > tokenExpiresAt) {
                return json({ error: "The bridge token expired." }, 410, origin);
            }
            if (request.headers.get(userscriptHeader) !== String(expectedUserscriptVersion)) {
                outdatedUserscript.resolve();
                return json(
                    {
                        error: 'This neoj userscript is out of date. Reinstall it with "neoj userscript install".',
                    },
                    426,
                    origin,
                );
            }

            let body: unknown;
            try {
                body = await request.json();
            } catch {
                return json({ error: "The result is not valid JSON." }, 400, origin);
            }
            const parsed = v.safeParse(resultSchema, body);
            if (!parsed.success) {
                return json(
                    { error: "The result does not match the bridge protocol." },
                    400,
                    origin,
                );
            }
            if (parsed.output.nonce !== job.nonce) {
                return json({ error: "The result does not belong to this job." }, 409, origin);
            }

            const reported: BridgeResult = {
                nonce: parsed.output.nonce,
                status: parsed.output.status,
                ...(parsed.output.submissionUrl === undefined
                    ? {}
                    : { submissionUrl: parsed.output.submissionUrl }),
                ...(parsed.output.message === undefined ? {} : { message: parsed.output.message }),
            };
            options.onResult?.(reported);
            if (reported.status !== "needs-interaction" && !settled) {
                settled = true;
                result.resolve(reported);
            }
            return respond(null, { status: 204, origin });
        }

        return json({ error: "Not found." }, 404, origin);
    };

    server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        maxRequestBodySize: 64 * 1024,
        fetch: handle,
    });

    const port = server.port;
    if (port === undefined) {
        void server.stop(true);
        throw new Error("The browser bridge could not bind a loopback port.");
    }
    boundPort = port;
    return {
        port,
        token,
        authorize: (submitUrl: string) => appendBridgeFragment(submitUrl, port, token),
        jobRequested: jobRequested.promise,
        result: result.promise,
        scriptRequested: scriptRequested.promise,
        outdatedUserscript: outdatedUserscript.promise,
        userscriptUrl: `http://127.0.0.1:${port}${scriptPath}`,
        stop: () => {
            void server.stop(true);
        },
    };
}
