import { Command } from "@commander-js/extra-typings";
import { consola } from "consola";

import { getServeToken } from "@/lib/serve/token";
import { createBridgeServer } from "@/lib/submit-bridge/server";
import { renderUserscriptSource, userscriptServeGraceMs } from "@/lib/submit-bridge/userscript";
import { openInBrowser } from "@/lib/util/browser";

const installTimeoutMs = 60_000;

export interface InstallUserscriptOptions {
    open?: boolean;
    timeoutMs?: number;
    graceMs?: number;
    openInBrowser?: (url: string) => Promise<boolean>;
    sleep?: (milliseconds: number) => Promise<void>;
    info?: (message: string) => void;
    warn?: (message: string) => void;
    /** Replace the install server in tests. */
    createServer?: typeof createBridgeServer;
    /** Replace the token store in tests. */
    getToken?: () => Promise<string>;
}

/** Serve the userscript for a browser userscript manager to install. */
export async function installUserscript(options: InstallUserscriptOptions = {}): Promise<boolean> {
    const info = options.info ?? ((message: string) => consola.info(message));
    const warn = options.warn ?? ((message: string) => consola.warn(message));
    const sleep =
        options.sleep ??
        ((milliseconds: number) =>
            new Promise<void>((resolve) => {
                const timer = setTimeout(resolve, milliseconds);
                timer.unref?.();
            }));
    const createServer = options.createServer ?? createBridgeServer;
    const token = await (options.getToken ?? getServeToken)();
    const script = renderUserscriptSource(token);
    const server = createServer({ script });

    try {
        info(`Serving the neoj userscript at ${server.userscriptUrl}`);
        if (options.open !== false) {
            const opened = await (options.openInBrowser ?? openInBrowser)(server.userscriptUrl);
            if (!opened) {
                warn(
                    `Could not open the browser. Open this URL yourself while this command runs:\n${server.userscriptUrl}`,
                );
            }
        } else {
            info("Open the URL above in your browser while this command runs.");
        }

        const installed = await Promise.race([
            server.scriptRequested.then(() => true),
            sleep(options.timeoutMs ?? installTimeoutMs).then(() => false),
        ]);
        if (!installed) {
            warn("The userscript was not downloaded in time.");
            return false;
        }

        // The download is recorded when the request starts; keep the server
        // alive until the response has certainly been read.
        await sleep(options.graceMs ?? userscriptServeGraceMs);

        info(
            [
                "Install the script in your userscript manager, then enable the browser bridge:",
                "  [submit]",
                '  fallback = "userscript-clip"',
                'Run "neoj serve" in your project to download problem pages with the "Download with neoj" button (Alt+Shift+D, or Option+Shift+D on macOS).',
            ].join("\n"),
        );
        return true;
    } finally {
        server.stop();
    }
}

/** Print the userscript so it can be piped into a file. */
export async function writeUserscript(
    stdout: { write(chunk: string): unknown } = process.stdout,
    getToken: () => Promise<string> = getServeToken,
): Promise<void> {
    stdout.write(renderUserscriptSource(await getToken()));
}

export function createUserscriptCommand(): Command {
    const command = new Command("userscript").description(
        "Install the browser userscript that submits through neoj",
    );

    command.addCommand(
        new Command("install")
            .description("Serve the userscript and open its install page")
            .option("--no-open", "Print the URL instead of opening a browser")
            .action(async (options) => {
                try {
                    const completed = await installUserscript({ open: options.open });
                    if (!completed) {
                        process.exitCode = 1;
                    }
                } catch (error) {
                    consola.error(error instanceof Error ? error.message : String(error));
                    process.exitCode = 1;
                }
            }),
    );

    command.addCommand(
        new Command("print")
            .description("Print the userscript to standard output")
            .action(async () => {
                try {
                    await writeUserscript();
                } catch (error) {
                    consola.error(error instanceof Error ? error.message : String(error));
                    process.exitCode = 1;
                }
            }),
    );

    return command;
}
