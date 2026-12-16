import { lstat } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";

import { hasErrorCode } from "@/lib/util/errors";

export interface SymbolicLinkGuardOptions {
    /** The walk stops at this directory without checking it, so a linked root stays usable. */
    root: string;
    /** Builds the error message for the symbolic link that was found. */
    message: (link: string) => string;
}

async function isSymbolicLink(path: string): Promise<boolean> {
    try {
        return (await lstat(path)).isSymbolicLink();
    } catch (error) {
        // A missing component is created later; its existing parents are still
        // checked as the walk continues upwards.
        if (hasErrorCode(error, "ENOENT") || hasErrorCode(error, "ENOTDIR")) {
            return false;
        }
        throw error;
    }
}

/**
 * Reject a symbolic link (or junction) on the way to `path`.
 *
 * Writing or deleting through an ancestor link escapes the project: `mkdir`,
 * `writeFile`, and `rm` all follow it. The final component is not checked, so a
 * caller that replaces the link itself can still do so; `root` is skipped
 * because the project directory may legitimately be a link.
 */
export async function assertNoSymbolicLinkAncestors(
    path: string,
    options: SymbolicLinkGuardOptions,
): Promise<void> {
    const root = resolve(options.root);
    let directory = dirname(resolve(path));
    while (directory !== root) {
        // A path outside the guarded root cannot be validated from here.
        if (relative(root, directory).startsWith("..")) {
            return;
        }
        if (await isSymbolicLink(directory)) {
            throw new Error(options.message(directory));
        }

        const parent = dirname(directory);
        if (parent === directory) {
            return;
        }
        directory = parent;
    }
}
