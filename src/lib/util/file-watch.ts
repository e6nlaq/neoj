import { watch as nodeWatch } from "node:fs";
import { basename } from "node:path";

import { hasErrorCode } from "@/lib/util/errors";

/** One directory to watch, optionally narrowed to a single file inside it. */
export interface WatchTarget {
    directory: string;
    /** Watch subdirectories too. */
    recursive?: boolean;
    /** Only notify when this entry name inside the directory changes. */
    file?: string;
}

export type WatchFactory = (
    path: string,
    options: { recursive: boolean },
    listener: (eventType: string, filename: string | null) => void,
) => { close(): void };

export interface WatchTargetsOptions {
    targets: readonly WatchTarget[];
    onChange: () => void;
    /** Injected for tests; defaults to `fs.watch`. */
    watch?: WatchFactory;
    /** Path segments to ignore. Defaults to `.neoj` and `.git`. */
    ignoreSegments?: readonly string[];
}

export interface FileWatchHandle {
    close(): void;
}

const defaultIgnoreSegments = [".neoj", ".git"];

/**
 * Watch several directories and call `onChange` for relevant filesystem events.
 *
 * Missing directories are skipped instead of failing the watch. Events under a
 * reserved segment such as `.neoj` are ignored so the editor's build cache
 * never triggers a rerun.
 */
export function watchTargets(options: WatchTargetsOptions): FileWatchHandle {
    const watchFn =
        options.watch ??
        ((path, watchOptions, listener) => nodeWatch(path, watchOptions, listener));
    const ignored = new Set(
        (options.ignoreSegments ?? defaultIgnoreSegments).map((segment) => segment.toLowerCase()),
    );
    const handles: Array<{ close(): void }> = [];
    let closed = false;

    const hasIgnoredSegment = (name: string): boolean =>
        name.split(/[\\/]/u).some((segment) => ignored.has(segment.toLowerCase()));

    for (const target of options.targets) {
        const recursive = target.recursive === true;
        const file = target.file;
        try {
            const handle = watchFn(target.directory, { recursive }, (_eventType, filename) => {
                if (closed) {
                    return;
                }
                const name = filename === null ? "" : String(filename);
                if (name !== "") {
                    if (file !== undefined) {
                        if (basename(name) !== file) {
                            return;
                        }
                    } else if (hasIgnoredSegment(name)) {
                        return;
                    }
                }
                options.onChange();
            });
            handles.push(handle);
        } catch (error) {
            if (!hasErrorCode(error, "ENOENT") && !hasErrorCode(error, "ENOTDIR")) {
                throw error;
            }
        }
    }

    return {
        close() {
            closed = true;
            for (const handle of handles) {
                try {
                    handle.close();
                } catch {
                    // A watcher that was already closed is harmless.
                }
            }
            handles.length = 0;
        },
    };
}
