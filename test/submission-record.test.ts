import { afterEach, describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
    isTrackedPlatform,
    parseSubmissionStore,
    readSubmissionRecords,
    saveSubmissionRecord,
    type SubmissionRecord,
} from "@/lib/project/submission-record";

let testRoot: string | undefined;

afterEach(async () => {
    if (testRoot !== undefined) {
        await rm(testRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
        testRoot = undefined;
    }
});

async function createRoot(): Promise<string> {
    testRoot = await mkdtemp(join(tmpdir(), "neoj-submission-record-"));
    return testRoot;
}

function record(overrides: Partial<SubmissionRecord> = {}): SubmissionRecord {
    return {
        platform: "atcoder",
        id: "123456",
        url: "https://atcoder.jp/contests/abc300/submissions/123456",
        problemUrl: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
        contestUrl: "https://atcoder.jp/contests/abc300",
        submittedAt: "2026-01-02T03:04:05Z",
        language: "cpp",
        ...overrides,
    };
}

describe("tracked platforms", () => {
    it("accepts only the four supported platforms", () => {
        expect(isTrackedPlatform("atcoder")).toBe(true);
        expect(isTrackedPlatform("mofe")).toBe(true);
        expect(isTrackedPlatform("shareoj")).toBe(true);
        expect(isTrackedPlatform("yukicoder")).toBe(true);
        expect(isTrackedPlatform("codeforces")).toBe(false);
        expect(isTrackedPlatform("aoj")).toBe(false);
    });
});

describe("readSubmissionRecords", () => {
    it("returns an empty list when neither .neoj nor the record file exists", async () => {
        const root = await createRoot();
        await expect(readSubmissionRecords(root)).resolves.toEqual([]);

        await mkdir(join(root, ".neoj"));
        await expect(readSubmissionRecords(root)).resolves.toEqual([]);
    });

    it("parses stored records and normalizes submission times", async () => {
        const root = await createRoot();
        await saveSubmissionRecord(root, record());
        await saveSubmissionRecord(
            root,
            record({
                platform: "yukicoder",
                id: "266299",
                url: "https://yukicoder.me/submissions/266299",
                problemUrl: undefined,
                contestUrl: undefined,
                submittedAt: "2026-01-02T12:34:56+09:00",
                language: undefined,
            }),
        );

        const records = await readSubmissionRecords(root);
        expect(records).toEqual([
            {
                platform: "yukicoder",
                id: "266299",
                url: "https://yukicoder.me/submissions/266299",
                submittedAt: "2026-01-02T03:34:56Z",
            },
            record(),
        ]);
    });

    it("rejects invalid JSON and malformed records with the file path", async () => {
        const root = await createRoot();
        await mkdir(join(root, ".neoj"));
        const path = join(root, ".neoj", "submissions.json");

        await writeFile(path, "{not json");
        await expect(readSubmissionRecords(root)).rejects.toThrow(
            `Submission records "${path}" are not valid JSON.`,
        );

        await writeFile(path, JSON.stringify({ version: 2, submissions: [] }));
        await expect(readSubmissionRecords(root)).rejects.toThrow(
            `Submission records "${path}" have an unsupported version.`,
        );

        await writeFile(
            path,
            JSON.stringify({
                version: 1,
                submissions: [{ platform: "codeforces", id: "1", url: "https://example.com" }],
            }),
        );
        await expect(readSubmissionRecords(root)).rejects.toThrow(
            `Submission record "${path}#0" has an unsupported platform.`,
        );

        await writeFile(
            path,
            JSON.stringify({
                version: 1,
                submissions: [
                    {
                        platform: "atcoder",
                        id: "1",
                        url: "https://atcoder.jp/contests/a/submissions/1",
                        submittedAt: "not a time",
                    },
                ],
            }),
        );
        await expect(readSubmissionRecords(root)).rejects.toThrow(
            `Submission record "${path}#0" has an invalid submittedAt time.`,
        );
    });

    it("rejects a record path that is not a regular file", async () => {
        const root = await createRoot();
        await mkdir(join(root, ".neoj", "submissions.json"), { recursive: true });
        await expect(readSubmissionRecords(root)).rejects.toThrow("is not a regular file");
    });
});

describe("saveSubmissionRecord", () => {
    it("creates .neoj and writes indented JSON atomically without leaving temp files", async () => {
        const root = await createRoot();
        await saveSubmissionRecord(root, record());

        const raw = await readFile(join(root, ".neoj", "submissions.json"), "utf8");
        expect(raw.endsWith("\n")).toBe(true);
        expect(JSON.parse(raw)).toEqual({
            version: 1,
            submissions: [record()],
        });
        expect(await readdir(join(root, ".neoj"))).toEqual(["submissions.json"]);
    });

    it("moves a duplicate ID to the front and keeps at most five per platform", async () => {
        const root = await createRoot();
        for (let index = 1; index <= 6; index += 1) {
            await saveSubmissionRecord(
                root,
                record({
                    id: String(index),
                    url: `https://atcoder.jp/contests/abc300/submissions/${index}`,
                }),
            );
        }
        await saveSubmissionRecord(
            root,
            record({
                platform: "mofe",
                id: "77",
                url: "https://mofe.pro/contests/abc/submissions/77",
            }),
        );

        // Re-recording ID 3 keeps one copy and promotes it above newer AtCoder IDs.
        await saveSubmissionRecord(
            root,
            record({ id: "3", url: "https://atcoder.jp/contests/abc300/submissions/3" }),
        );
        const records = await readSubmissionRecords(root);
        expect(
            records.filter((entry) => entry.platform === "atcoder").map((entry) => entry.id),
        ).toEqual(["3", "6", "5", "4", "2"]);
        expect(
            records.filter((entry) => entry.platform === "mofe").map((entry) => entry.id),
        ).toEqual(["77"]);
    });

    it("does not overwrite a corrupted file", async () => {
        const root = await createRoot();
        await mkdir(join(root, ".neoj"));
        const path = join(root, ".neoj", "submissions.json");
        await writeFile(path, "{broken");

        await expect(saveSubmissionRecord(root, record())).rejects.toThrow(
            `Submission records "${path}" are not valid JSON.`,
        );
        await expect(readFile(path, "utf8")).resolves.toBe("{broken");
        expect(await readdir(join(root, ".neoj"))).toEqual(["submissions.json"]);
    });

    it("validates the record before writing", async () => {
        const root = await createRoot();
        await expect(saveSubmissionRecord(root, record({ url: "" }))).rejects.toThrow(
            "must contain a submission URL",
        );
        expect(await readdir(root)).toEqual([]);
    });
});

describe("parseSubmissionStore", () => {
    it("rejects non-object values, missing arrays, and invalid fields", () => {
        expect(() => parseSubmissionStore([], "file")).toThrow(
            'Submission records "file" must contain a JSON object.',
        );
        expect(() => parseSubmissionStore({ version: 1 }, "file")).toThrow(
            'Submission records "file" must contain a submissions array.',
        );
        expect(() =>
            parseSubmissionStore(
                { version: 1, submissions: [{ platform: "atcoder", id: 1, url: "u" }] },
                "file",
            ),
        ).toThrow('Submission record "file#0" must contain a submission ID.');
        expect(() =>
            parseSubmissionStore(
                {
                    version: 1,
                    submissions: [{ platform: "atcoder", id: "1", url: "u", problemUrl: "" }],
                },
                "file",
            ),
        ).toThrow('Submission record "file#0" has an invalid problem URL.');
    });
});
