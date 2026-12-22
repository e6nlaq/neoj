import { Command } from "@commander-js/extra-typings";
import { consola } from "consola";

import { downloadProblem } from "@/feature/download";
import { findProblemSource } from "@/feature/problem-sources";
import { requireInitializedProject } from "@/lib/project/project";
import { servePort, serveServiceName, serveStatusPath } from "@/lib/serve/protocol";
import {
    createServeServer,
    type ServeDownloadRequest,
    type ServeDownloadSuccess,
    type ServeServer,
} from "@/lib/serve/server";
import { getServeToken } from "@/lib/serve/token";
import { renderUserscriptSource } from "@/lib/submit-bridge/userscript";

export interface RunServeOptions {
    /** Project directory to serve; defaults to the current initialized project. */
    projectRoot?: string;
    /** Fixed loopback port; defaults to the userscript's port. */
    port?: number;
    token?: string;
    script?: string;
    /** Replace the browser download handler in tests. */
    handleDownload?: (request: ServeDownloadRequest) => Promise<ServeDownloadSuccess>;
    /** Resolves to stop the server in tests. */
    signal?: AbortSignal;
    onListening?: (server: ServeServer) => void;
    getToken?: () => Promise<string>;
    info?: (message: string) => void;
    error?: (message: string) => void;
}

async function downloadFromBrowser(
    request: ServeDownloadRequest,
    projectRoot: string,
    errorMessage: (message: string) => void,
): Promise<ServeDownloadSuccess> {
    try {
        findProblemSource(request.url);
        const result = await downloadProblem(request.url, {
            problemHtml: request.html,
            projectRoot,
        });
        if (result === undefined) {
            throw new Error("The request did not name a problem URL.");
        }
        return { title: result.title, sampleCount: result.count };
    } catch (error) {
        errorMessage(error instanceof Error ? error.message : String(error));
        throw error;
    }
}

async function describePortOwner(port: number): Promise<string | undefined> {
    try {
        const response = await fetch(`http://127.0.0.1:${port}${serveStatusPath}`, {
            signal: AbortSignal.timeout(1000),
        });
        if (!response.ok) {
            return undefined;
        }
        const body = (await response.json()) as { service?: unknown; projectRoot?: unknown };
        if (body.service !== serveServiceName) {
            return undefined;
        }
        return typeof body.projectRoot === "string" ? body.projectRoot : undefined;
    } catch {
        return undefined;
    }
}

function waitForShutdown(signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
        if (signal?.aborted === true) {
            resolve();
            return;
        }

        const finish = () => {
            cleanup();
            resolve();
        };
        const onAbort = () => finish();
        const onProcessSignal = () => finish();
        const cleanup = () => {
            process.off("SIGINT", onProcessSignal);
            process.off("SIGTERM", onProcessSignal);
            signal?.removeEventListener("abort", onAbort);
        };

        process.once("SIGINT", onProcessSignal);
        process.once("SIGTERM", onProcessSignal);
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}

/**
 * Run the persistent loopback server that downloads the problem open in the
 * browser into the current project.
 */
export async function runServe(options: RunServeOptions = {}): Promise<void> {
    const info = options.info ?? ((message: string) => consola.info(message));
    const errorMessage = options.error ?? ((message: string) => consola.error(message));
    const projectRoot = options.projectRoot ?? (await requireInitializedProject(process.cwd()));
    const token = options.token ?? (await (options.getToken ?? getServeToken)());
    const script = options.script ?? renderUserscriptSource(token);
    const port = options.port ?? servePort;

    let server: ServeServer;
    try {
        server = createServeServer({
            projectRoot,
            port,
            token,
            script,
            handleDownload:
                options.handleDownload ??
                ((request) => downloadFromBrowser(request, projectRoot, errorMessage)),
        });
    } catch (error) {
        const owner = await describePortOwner(port);
        if (owner !== undefined) {
            throw new Error(
                `neoj serve is already running for project "${owner}". Stop that process (Ctrl-C) before serving another project.`,
                { cause: error },
            );
        }
        throw new Error(
            `Could not start "neoj serve" on 127.0.0.1:${port}. Another process may be using the port.`,
            { cause: error },
        );
    }

    try {
        info(`Serving browser downloads for "${projectRoot}" at ${server.url}.`);
        info(
            'Install or update the userscript with "neoj userscript install", then click "Download with neoj" (Alt+Shift+D, or Option+Shift+D on macOS) on a problem page.',
        );
        info("Press Ctrl-C to stop.");
        options.onListening?.(server);
        await waitForShutdown(options.signal);
    } finally {
        server.stop();
    }
}

export function createServeCommand(): Command {
    return new Command("serve")
        .description("Serve problem downloads from the browser userscript into this project")
        .action(async () => {
            try {
                await runServe();
            } catch (error) {
                consola.error(error instanceof Error ? error.message : String(error));
                process.exitCode = 1;
            }
        });
}
