import { describe, expect, it } from "bun:test";

import { watchTargets, type WatchFactory } from "@/lib/util/file-watch";

interface FakeHandle {
    path: string;
    options: { recursive: boolean };
    listener: (eventType: string, filename: string | null) => void;
    closed: boolean;
}

function createFakeWatch(failing: Set<string> = new Set()) {
    const handles: FakeHandle[] = [];
    const watch: WatchFactory = (path, options, listener) => {
        if (failing.has(path)) {
            const error = new Error(`ENOENT: ${path}`) as NodeJS.ErrnoException;
            error.code = "ENOENT";
            throw error;
        }
        const handle: FakeHandle = { path, options, listener, closed: false };
        handles.push(handle);
        return {
            close() {
                handle.closed = true;
            },
        };
    };
    return { watch, handles };
}

describe("watchTargets", () => {
    it("watches every target and forwards relevant events", () => {
        const fake = createFakeWatch();
        let changes = 0;
        const watchHandle = watchTargets({
            targets: [
                { directory: "src", recursive: true },
                { directory: "project", file: "neoj.toml" },
            ],
            onChange: () => {
                changes += 1;
            },
            watch: fake.watch,
        });

        expect(fake.handles.map((handle) => handle.path)).toEqual(["src", "project"]);
        expect(fake.handles[0]?.options.recursive).toBe(true);
        expect(fake.handles[1]?.options.recursive).toBe(false);

        fake.handles[0]?.listener("change", "main.cpp");
        fake.handles[0]?.listener("change", null);
        fake.handles[1]?.listener("change", "neoj.toml");
        expect(changes).toBe(3);

        // Another file in the directory of a single-file target is ignored.
        fake.handles[1]?.listener("change", "other.toml");
        expect(changes).toBe(3);

        watchHandle.close();
        expect(fake.handles.every((handle) => handle.closed)).toBe(true);
        fake.handles[0]?.listener("change", "main.cpp");
        expect(changes).toBe(3);
    });

    it("ignores events under .neoj and .git in directories", () => {
        const fake = createFakeWatch();
        let changes = 0;
        const watchHandle = watchTargets({
            targets: [{ directory: "project", recursive: true }],
            onChange: () => {
                changes += 1;
            },
            watch: fake.watch,
        });

        const listener = fake.handles[0]!.listener;
        listener("rename", ".neoj\\build\\a.exe");
        listener("rename", ".neoj/build/a.exe");
        listener("change", "src/.git/HEAD");
        listener("change", "src/main.cpp");
        expect(changes).toBe(1);
        watchHandle.close();
    });

    it("recurses into a single-file target by basename", () => {
        const fake = createFakeWatch();
        let changes = 0;
        const watchHandle = watchTargets({
            targets: [{ directory: "project", file: "neoj.toml" }],
            onChange: () => {
                changes += 1;
            },
            watch: fake.watch,
        });

        const listener = fake.handles[0]!.listener;
        listener("change", "nested/neoj.toml");
        expect(changes).toBe(1);
        watchHandle.close();
    });

    it("skips missing directories but rethrows other watch errors", () => {
        const fake = createFakeWatch(new Set(["missing"]));
        const watchHandle = watchTargets({
            targets: [{ directory: "missing" }, { directory: "src" }],
            onChange: () => {},
            watch: fake.watch,
        });
        expect(fake.handles.map((handle) => handle.path)).toEqual(["src"]);
        watchHandle.close();

        expect(() =>
            watchTargets({
                targets: [{ directory: "broken" }],
                onChange: () => {},
                watch: () => {
                    const error = new Error("EACCES") as NodeJS.ErrnoException;
                    error.code = "EACCES";
                    throw error;
                },
            }),
        ).toThrow("EACCES");
    });

    it("supports custom ignored segments", () => {
        const fake = createFakeWatch();
        let changes = 0;
        const watchHandle = watchTargets({
            targets: [{ directory: "src", recursive: true }],
            ignoreSegments: ["generated"],
            onChange: () => {
                changes += 1;
            },
            watch: fake.watch,
        });

        const listener = fake.handles[0]!.listener;
        listener("change", "generated/out.txt");
        listener("change", ".neoj/file");
        listener("change", "main.cpp");
        expect(changes).toBe(2);
        watchHandle.close();
    });
});
