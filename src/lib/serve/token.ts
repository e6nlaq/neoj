import { randomBytes, randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import envPaths from "env-paths";

import { hasErrorCode } from "@/lib/util/errors";

const TOKEN_FILE_NAME = "serve-token";
const TOKEN_PATTERN = /^[0-9a-f]{32}$/u;
const DATA_DIRECTORY_MODE = 0o700;
const TOKEN_FILE_MODE = 0o600;

/** Path of the token shared by `neoj serve` and the installed userscript. */
export function serveTokenFilePath(dataDirectory = envPaths("neoj").data): string {
    return join(dataDirectory, TOKEN_FILE_NAME);
}

async function writePrivateFile(path: string, contents: string): Promise<void> {
    await mkdir(dirname(path), { recursive: true, mode: DATA_DIRECTORY_MODE });

    // A per-write name keeps concurrent processes from sharing a temporary
    // file and renaming each other's partial data into place.
    const temporaryPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
    try {
        await writeFile(temporaryPath, contents, { mode: TOKEN_FILE_MODE, flag: "wx" });
        // chmod is a no-op on Windows; ignore failures rather than losing the token.
        await chmod(temporaryPath, TOKEN_FILE_MODE).catch(() => undefined);
        await rename(temporaryPath, path);
    } catch (error) {
        await rm(temporaryPath, { force: true }).catch(() => undefined);
        throw error;
    }
    await chmod(path, TOKEN_FILE_MODE).catch(() => undefined);
}

/**
 * Read the saved bridge token, or create one on first use.
 *
 * The token guards the loopback download server; a malformed file is reported
 * with its path instead of being silently replaced, because replacing it would
 * invalidate the installed userscript.
 */
export async function getServeToken(options: { dataDirectory?: string } = {}): Promise<string> {
    const path = serveTokenFilePath(options.dataDirectory);
    let contents: string | undefined;
    try {
        contents = await readFile(path, "utf8");
    } catch (error) {
        if (!hasErrorCode(error, "ENOENT")) {
            throw new Error(`Failed to read the neoj serve token file "${path}".`, {
                cause: error,
            });
        }
    }

    if (contents !== undefined) {
        const token = contents.trim();
        if (!TOKEN_PATTERN.test(token)) {
            throw new Error(
                `The neoj serve token file "${path}" is malformed. Delete it to generate a new token, then run "neoj userscript install" again.`,
            );
        }
        return token;
    }

    const token = randomBytes(16).toString("hex");
    await writePrivateFile(path, `${token}\n`);
    return token;
}
