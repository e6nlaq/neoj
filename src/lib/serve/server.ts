import { timingSafeEqual } from "node:crypto";

import * as v from "valibot";

import { expectedUserscriptVersion, userscriptHeader } from "@/lib/submit-bridge/protocol";
import { isAllowedLoopbackHost } from "@/lib/util/loopback";

import {
    isAllowedServeOrigin,
    serveDownloadPath,
    servePort,
    serveServiceName,
    serveStatusPath,
    serveUserscriptPath,
} from "./protocol";

/** Largest HTML page accepted from the browser, in UTF-16 code units. */
export const maxServeHtmlLength = 8 * 1024 * 1024;
const maxRequestBodySize = 16 * 1024 * 1024;
const maxUrlLength = 8192;

const downloadRequestSchema = v.object({
    url: v.pipe(v.string(), v.minLength(1), v.maxLength(maxUrlLength)),
    html: v.pipe(v.string(), v.minLength(1), v.maxLength(maxServeHtmlLength)),
});

export interface ServeDownloadRequest {
    url: string;
    html: string;
}

export interface ServeDownloadSuccess {
    title: string;
    sampleCount: number;
}

export type ServeDownloadHandler = (request: ServeDownloadRequest) => Promise<ServeDownloadSuccess>;

export interface ServeServer {
    readonly port: number;
    readonly url: string;
    stop(): void;
}

export interface CreateServeServerOptions {
    /** The project the server is bound to, shown by the status endpoint. */
    projectRoot: string;
    /** The shared secret the installed userscript sends as a bearer token. */
    token: string;
    /** The userscript source served from {@link serveUserscriptPath}. */
    script: string;
    /** Port to bind; defaults to the fixed userscript port. */
    port?: number;
    handleDownload: ServeDownloadHandler;
}

function authorized(request: Request, token: string): boolean {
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
}

/**
 * Start the persistent loopback server used by `neoj serve`.
 *
 * It binds `127.0.0.1` only, accepts problem pages from the installed
 * userscript, and processes download requests one at a time so two browser
 * tabs cannot overwrite the same project's test cases concurrently.
 */
export function createServeServer(options: CreateServeServerOptions): ServeServer {
    const token = options.token;

    let queue: Promise<void> = Promise.resolve();
    const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
        const result = queue.then(task, task);
        queue = result.then(
            () => undefined,
            () => undefined,
        );
        return result;
    };

    let boundPort = 0;

    const respond = (
        body: string | null,
        init: {
            status: number;
            origin: string | null;
            preflight?: Request;
            extraHeaders?: Record<string, string>;
        },
    ): Response => {
        const headers = new Headers(init.extraHeaders);
        headers.set("Cache-Control", "no-store");
        if (isAllowedServeOrigin(init.origin)) {
            headers.set("Access-Control-Allow-Origin", init.origin);
            headers.set("Vary", "Origin");
            if (init.preflight?.headers.get("access-control-request-private-network") === "true") {
                headers.set("Access-Control-Allow-Private-Network", "true");
            }
            if (init.preflight?.headers.get("access-control-request-local-network") === "true") {
                headers.set("Access-Control-Allow-Local-Network", "true");
            }
        }
        return new Response(body, { status: init.status, headers });
    };

    const json = (
        value: unknown,
        status: number,
        origin: string | null,
        extraHeaders?: Record<string, string>,
    ): Response => {
        const response = respond(JSON.stringify(value), { status, origin, extraHeaders });
        response.headers.set("Content-Type", "application/json; charset=utf-8");
        return response;
    };

    const handle = async (request: Request): Promise<Response> => {
        const url = new URL(request.url);
        const origin = request.headers.get("origin");

        if (!isAllowedLoopbackHost(request.headers.get("host"), boundPort)) {
            return json({ error: "Unexpected Host header." }, 403, origin);
        }

        if (url.pathname === serveUserscriptPath) {
            if (request.method !== "GET") {
                return json({ error: "Method not allowed." }, 405, origin);
            }
            // The script embeds the bearer token. Navigation loads it without
            // CORS, so never grant a page script read access to it.
            return respond(options.script, {
                status: 200,
                origin: null,
                extraHeaders: { "Content-Type": "text/javascript; charset=utf-8" },
            });
        }

        if (url.pathname === serveStatusPath) {
            if (request.method !== "GET") {
                return json({ error: "Method not allowed." }, 405, origin);
            }
            return json({ service: serveServiceName, projectRoot: options.projectRoot }, 200, null);
        }

        if (url.pathname !== serveDownloadPath) {
            return json({ error: "Not found." }, 404, origin);
        }

        if (request.method === "OPTIONS") {
            if (!isAllowedServeOrigin(origin)) {
                return json({ error: "Unexpected Origin header." }, 403, origin);
            }
            const response = respond(null, { status: 204, origin, preflight: request });
            response.headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
            response.headers.set(
                "Access-Control-Allow-Headers",
                "authorization, content-type, x-neoj-userscript",
            );
            response.headers.set("Access-Control-Max-Age", "600");
            return response;
        }

        if (!isAllowedServeOrigin(origin)) {
            return json({ error: "Unexpected Origin header." }, 403, null);
        }
        if (request.method !== "POST") {
            return json({ error: "Method not allowed." }, 405, origin);
        }
        if (!authorized(request, token)) {
            return json({ error: "Invalid neoj serve token." }, 401, origin);
        }
        if (request.headers.get(userscriptHeader) !== String(expectedUserscriptVersion)) {
            return json(
                {
                    error: 'This neoj userscript is out of date. Reinstall it with "neoj userscript install".',
                },
                426,
                origin,
            );
        }
        const contentType = request.headers.get("content-type") ?? "";
        if (!contentType.toLowerCase().startsWith("application/json")) {
            return json({ error: "Expected a JSON request body." }, 415, origin);
        }
        const contentLength = Number(request.headers.get("content-length") ?? "");
        if (Number.isFinite(contentLength) && contentLength > maxRequestBodySize) {
            return json({ error: "The request body is too large." }, 413, origin);
        }

        let body: unknown;
        try {
            body = await request.json();
        } catch {
            return json({ error: "The request body is not valid JSON." }, 400, origin);
        }
        const parsed = v.safeParse(downloadRequestSchema, body);
        if (!parsed.success) {
            return json(
                { error: "The request does not match the download protocol." },
                400,
                origin,
            );
        }

        let problemUrl: URL;
        try {
            problemUrl = new URL(parsed.output.url);
        } catch {
            return json({ error: "The problem URL is invalid." }, 400, origin);
        }
        if (problemUrl.username || problemUrl.password || problemUrl.origin !== origin) {
            return json(
                { error: "The problem URL does not belong to the page origin." },
                400,
                origin,
            );
        }

        try {
            const result = await enqueue(() =>
                options.handleDownload({
                    url: problemUrl.href,
                    html: parsed.output.html,
                }),
            );
            return json(
                { ok: true, title: result.title, sampleCount: result.sampleCount },
                200,
                origin,
            );
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return json({ ok: false, error: message }, 422, origin);
        }
    };

    const server = Bun.serve({
        hostname: "127.0.0.1",
        port: options.port ?? servePort,
        maxRequestBodySize,
        fetch: handle,
    });

    const port = server.port;
    if (port === undefined) {
        void server.stop(true);
        throw new Error("The neoj serve server could not bind a loopback port.");
    }
    boundPort = port;

    return {
        port,
        url: `http://127.0.0.1:${port}`,
        stop: () => {
            void server.stop(true);
        },
    };
}
