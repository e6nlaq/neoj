import { afterEach, describe, expect, it } from "bun:test";

import { deriveProblemKey } from "@neoj/api";
import {
    ShareOjApiError,
    ShareOjClient,
    buildShareOjSubmissionUrl,
    decodeShareOjShortId,
    encodeShareOjProblemLabel,
    encodeShareOjShortId,
    extractShareOjShortId,
    parseShareOjContestProblemUrl,
    parseShareOjProblemId,
    parseShareOjProblemLabel,
    parseShareOjProblemUrl,
    parseShareOjSubmissionId,
    parseShareOjSubmissionInfo,
    parseShareOjSubmissionUrl,
    parseShareOjUuid,
} from "@neoj/api/shareoj";

const originalFetch = globalThis.fetch;
type FetchHandler = (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch>;

function setFetch(handler: FetchHandler): void {
    globalThis.fetch = Object.assign(handler, { preconnect: originalFetch.preconnect });
}

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
    });
}

afterEach(() => {
    globalThis.fetch = originalFetch;
});

describe("ShareOJ short ID conversion", () => {
    it("round-trips UUIDs and 22-character site IDs", () => {
        const uuid = decodeShareOjShortId("04N9rxR9eGNCjAvBNfjU8Z");
        expect(uuid).toBe("02515831-bafa-45f1-8ab7-ff8ffd7b5c13");
        expect(encodeShareOjShortId(uuid)).toBe("04N9rxR9eGNCjAvBNfjU8Z");
    });

    it("rejects malformed short IDs", () => {
        expect(() => decodeShareOjShortId("short")).toThrow(TypeError);
        expect(() => decodeShareOjShortId("!!!!!!!!!!!!!!!!!!!!!!")).toThrow(TypeError);
    });
});

describe("ShareOJ UUID parsing", () => {
    it("normalizes an uppercase UUID to lowercase", () => {
        expect(parseShareOjUuid("  02515831-BAFA-45F1-8AB7-FF8FFD7B5C13  ")).toBe(
            "02515831-bafa-45f1-8ab7-ff8ffd7b5c13",
        );
    });

    it("normalizes an uppercase bare problem UUID", () => {
        expect(parseShareOjProblemId("02515831-BAFA-45F1-8AB7-FF8FFD7B5C13")).toBe(
            "02515831-bafa-45f1-8ab7-ff8ffd7b5c13",
        );
    });

    it("rejects a value that is not a UUID", () => {
        expect(() => parseShareOjUuid("04N9rxR9eGNCjAvBNfjU8Z")).toThrow(TypeError);
    });
});

describe("ShareOJ problem URL parsing", () => {
    it("accepts the site problem URL", () => {
        const url = parseShareOjProblemUrl(
            "https://www.share-oj.net/problems/04N9rxR9eGNCjAvBNfjU8Z",
        );
        expect(extractShareOjShortId(url)).toBe("04N9rxR9eGNCjAvBNfjU8Z");
    });

    it("rejects other hosts and paths", () => {
        expect(() =>
            parseShareOjProblemUrl("https://share-oj.net/problems/04N9rxR9eGNCjAvBNfjU8Z"),
        ).toThrow(TypeError);
        expect(() =>
            parseShareOjProblemUrl("https://www.share-oj.net/contests/04N9rxR9eGNCjAvBNfjU8Z"),
        ).toThrow(TypeError);
        expect(() =>
            parseShareOjProblemUrl("https://www.share-oj.net/problems/not-a-shareoj-id"),
        ).toThrow(TypeError);
        expect(() => parseShareOjProblemUrl("not a url")).toThrow(TypeError);
    });

    it("derives the stash key from the site URL", () => {
        expect(
            deriveProblemKey("https://www.share-oj.net/problems/04N9rxR9eGNCjAvBNfjU8Z"),
        ).toEqual({ platform: "shareoj", slug: "04N9rxR9eGNCjAvBNfjU8Z" });
    });
});

describe("ShareOJ contest problem labels", () => {
    it("maps indices to labels like the site (A, B, ..., Z, AA, AB, ...)", () => {
        expect(encodeShareOjProblemLabel(0)).toBe("A");
        expect(encodeShareOjProblemLabel(25)).toBe("Z");
        expect(encodeShareOjProblemLabel(26)).toBe("AA");
        expect(encodeShareOjProblemLabel(27)).toBe("AB");
        expect(encodeShareOjProblemLabel(51)).toBe("AZ");
        expect(encodeShareOjProblemLabel(52)).toBe("BA");
        for (let index = 0; index < 60; index++) {
            expect(parseShareOjProblemLabel(encodeShareOjProblemLabel(index))).toBe(index);
        }
    });

    it("rejects invalid labels", () => {
        expect(() => parseShareOjProblemLabel("a")).toThrow(TypeError);
        expect(() => parseShareOjProblemLabel("ABCD")).toThrow(TypeError);
        expect(() => parseShareOjProblemLabel("1")).toThrow(TypeError);
    });
});

describe("ShareOJ contest problem URL parsing", () => {
    it("accepts the contest problem URL", () => {
        expect(
            parseShareOjContestProblemUrl(
                "https://www.share-oj.net/contests/6hxOlRWKFEHO8PdlMXxVPN/A",
            ),
        ).toEqual({ contestShortId: "6hxOlRWKFEHO8PdlMXxVPN", label: "A" });
    });

    it("rejects other hosts and paths", () => {
        expect(() =>
            parseShareOjContestProblemUrl(
                "https://evil.example.com/contests/6hxOlRWKFEHO8PdlMXxVPN/A",
            ),
        ).toThrow(TypeError);
        expect(() =>
            parseShareOjContestProblemUrl(
                "https://www.share-oj.net/contests/6hxOlRWKFEHO8PdlMXxVPN",
            ),
        ).toThrow(TypeError);
        expect(() =>
            parseShareOjContestProblemUrl(
                "https://www.share-oj.net/contests/6hxOlRWKFEHO8PdlMXxVPN/a",
            ),
        ).toThrow(TypeError);
    });

    it("matches contest problem URLs as a ShareOJ problem source", () => {
        expect(
            deriveProblemKey("https://www.share-oj.net/problems/04N9rxR9eGNCjAvBNfjU8Z"),
        ).toEqual({ platform: "shareoj", slug: "04N9rxR9eGNCjAvBNfjU8Z" });
        expect(() =>
            deriveProblemKey("https://www.share-oj.net/contests/6hxOlRWKFEHO8PdlMXxVPN/A"),
        ).toThrow(/Could not derive a stash name .* offline/u);
    });
});

describe("ShareOjClient", () => {
    const problemUrl = "https://www.share-oj.net/problems/04N9rxR9eGNCjAvBNfjU8Z";

    it("fetches the problem and its samples", async () => {
        setFetch(async (input) => {
            const url = String(input);
            if (url === "https://api.share-oj.net/problems/02515831-bafa-45f1-8ab7-ff8ffd7b5c13") {
                return jsonResponse({
                    id: "02515831-bafa-45f1-8ab7-ff8ffd7b5c13",
                    title: "Many Digit Sum Problems",
                    timeLimitMs: "3000",
                    memoryLimitMb: "512",
                });
            }
            if (
                url ===
                "https://api.share-oj.net/problems/02515831-bafa-45f1-8ab7-ff8ffd7b5c13/samples"
            ) {
                return jsonResponse({
                    items: [
                        { name: "sample_001.txt", input: "2 3\r\n12\r\n", output: "3\n" },
                        { name: "sample_002.txt", input: "30 5\n", output: "686449235\n" },
                    ],
                });
            }
            throw new Error(`Unexpected fetch: ${url}`);
        });

        const problem = await new ShareOjClient().getProblem(problemUrl);
        expect(problem.title).toBe("Many Digit Sum Problems");
        expect(problem.url).toBe(problemUrl);
        expect(problem.samples).toEqual([
            { input: "2 3\n12", output: "3" },
            { input: "30 5", output: "686449235" },
        ]);
        expect(problem.timeLimitSeconds).toBe(3);
        expect(problem.memoryLimitMiB).toBe(512);
    });

    it("accepts numeric limits and ignores invalid limits", async () => {
        const cases = [
            {
                limits: { timeLimitMs: 2500, memoryLimitMb: 1024 },
                expected: { timeLimitSeconds: 2.5, memoryLimitMiB: 1024 },
            },
            {
                limits: { timeLimitMs: "0", memoryLimitMb: "invalid" },
                expected: { timeLimitSeconds: undefined, memoryLimitMiB: undefined },
            },
        ];
        for (const { limits, expected } of cases) {
            setFetch(async (input) => {
                const url = String(input);
                if (
                    url === "https://api.share-oj.net/problems/02515831-bafa-45f1-8ab7-ff8ffd7b5c13"
                ) {
                    return jsonResponse({
                        id: "02515831-bafa-45f1-8ab7-ff8ffd7b5c13",
                        title: "Many Digit Sum Problems",
                        ...limits,
                    });
                }
                if (
                    url ===
                    "https://api.share-oj.net/problems/02515831-bafa-45f1-8ab7-ff8ffd7b5c13/samples"
                ) {
                    return jsonResponse({ items: [] });
                }
                throw new Error(`Unexpected fetch: ${url}`);
            });

            const problem = await new ShareOjClient().getProblem(problemUrl);
            expect(problem.timeLimitSeconds).toBe(expected.timeLimitSeconds);
            expect(problem.memoryLimitMiB).toBe(expected.memoryLimitMiB);
        }
    });

    it("downloads file-backed samples and verifies their hashes", async () => {
        setFetch(async (input) => {
            const url = String(input);
            if (url.endsWith("/problems/02515831-bafa-45f1-8ab7-ff8ffd7b5c13")) {
                return jsonResponse({ id: "x", title: "Big Samples" });
            }
            if (url.endsWith("/samples")) {
                return jsonResponse({
                    items: [
                        {
                            name: "big_001.txt",
                            inputFile: {
                                url: "https://api.share-oj.net/files/input.bin",
                                size: 5,
                                sha256: "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
                            },
                            output: "3\n",
                        },
                    ],
                });
            }
            if (url === "https://api.share-oj.net/files/input.bin") {
                return new Response("hello", { status: 200 });
            }
            throw new Error(`Unexpected fetch: ${url}`);
        });

        const problem = await new ShareOjClient().getProblem(problemUrl);
        expect(problem.samples).toEqual([{ input: "hello", output: "3" }]);
    });

    it("prefers a file-backed side over its empty inline placeholder", async () => {
        // The site stores a sample side in a file as an empty inline string plus
        // the file reference ("Yes\nNo\nYes\nNo\nNo\n" in 17 bytes).
        const expected = "Yes\nNo\nYes\nNo\nNo\n";
        const sha256 = new Bun.CryptoHasher("sha256").update(expected).digest("hex");
        setFetch(async (input) => {
            const url = String(input);
            if (url.endsWith("/problems/02515831-bafa-45f1-8ab7-ff8ffd7b5c13")) {
                return jsonResponse({ id: "x", title: "Placeholder Samples" });
            }
            if (url.endsWith("/samples")) {
                return jsonResponse({
                    items: [
                        {
                            name: "case_001.txt",
                            input: "5\n",
                            output: "",
                            outputFile: {
                                url: "https://api.share-oj.net/files/output.bin",
                                size: 17,
                                sha256,
                            },
                        },
                    ],
                });
            }
            if (url === "https://api.share-oj.net/files/output.bin") {
                return new Response(expected, { status: 200 });
            }
            throw new Error(`Unexpected fetch: ${url}`);
        });

        const problem = await new ShareOjClient().getProblem(problemUrl);
        expect(problem.samples).toEqual([{ input: "5", output: "Yes\nNo\nYes\nNo\nNo" }]);
    });

    it("measures a file-backed side in bytes, not UTF-16 units", async () => {
        // "出力\n" is three characters but six bytes in UTF-8.
        const expected = "出力\n";
        const bytes = new TextEncoder().encode(expected);
        const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
        setFetch(async (input) => {
            const url = String(input);
            if (url.endsWith("/problems/02515831-bafa-45f1-8ab7-ff8ffd7b5c13")) {
                return jsonResponse({ id: "x", title: "Unicode Samples" });
            }
            if (url.endsWith("/samples")) {
                return jsonResponse({
                    items: [
                        {
                            name: "case_001.txt",
                            input: "1\n",
                            output: "",
                            outputFile: {
                                url: "https://api.share-oj.net/files/output.bin",
                                size: bytes.byteLength,
                                sha256,
                            },
                        },
                    ],
                });
            }
            if (url === "https://api.share-oj.net/files/output.bin") {
                return new Response(bytes, { status: 200 });
            }
            throw new Error(`Unexpected fetch: ${url}`);
        });

        const problem = await new ShareOjClient().getProblem(problemUrl);
        expect(problem.samples).toEqual([{ input: "1", output: "出力" }]);
    });

    it("rejects tampered file-backed samples", async () => {
        setFetch(async (input) => {
            const url = String(input);
            if (url.endsWith("/problems/02515831-bafa-45f1-8ab7-ff8ffd7b5c13")) {
                return jsonResponse({ id: "x", title: "Tampered" });
            }
            if (url.endsWith("/samples")) {
                return jsonResponse({
                    items: [
                        {
                            name: "bad.txt",
                            inputFile: {
                                url: "https://api.share-oj.net/files/input.bin",
                                size: 5,
                                sha256: "0".repeat(64),
                            },
                            output: "3",
                        },
                    ],
                });
            }
            if (url === "https://api.share-oj.net/files/input.bin") {
                return new Response("hello", { status: 200 });
            }
            throw new Error(`Unexpected fetch: ${url}`);
        });

        await expect(new ShareOjClient().getProblem(problemUrl)).rejects.toThrow(
            /does not match its SHA-256 hash/u,
        );
    });

    it("reports API errors through ShareOjApiError", async () => {
        setFetch(async () => jsonResponse({ error: "problem_not_found" }, 404));

        const error = await new ShareOjClient().getProblem(problemUrl).catch((cause) => cause);
        expect(error).toBeInstanceOf(ShareOjApiError);
        expect(error.status).toBe(404);
        expect(error.code).toBe("problem_not_found");
    });

    it("reports malformed problem and sample JSON as domain errors", async () => {
        setFetch(async () => new Response("not json", { status: 200 }));
        await expect(new ShareOjClient().getProblem(problemUrl)).rejects.toThrow(
            "ShareOJ problem response was malformed.",
        );

        setFetch(async (input) => {
            const url = String(input);
            if (url === "https://api.share-oj.net/problems/02515831-bafa-45f1-8ab7-ff8ffd7b5c13") {
                return jsonResponse({ id: "x", title: "Broken samples" });
            }
            return new Response("not json", { status: 200 });
        });
        await expect(new ShareOjClient().getProblem(problemUrl)).rejects.toThrow(
            "ShareOJ samples response was malformed.",
        );
    });

    it("rejects malformed sample list items", async () => {
        for (const items of ["not an array", [null]]) {
            setFetch(async (input) => {
                const url = String(input);
                if (
                    url === "https://api.share-oj.net/problems/02515831-bafa-45f1-8ab7-ff8ffd7b5c13"
                ) {
                    return jsonResponse({ id: "x", title: "Broken samples" });
                }
                return jsonResponse({ items });
            });

            await expect(new ShareOjClient().getProblem(problemUrl)).rejects.toThrow(
                "ShareOJ samples response was malformed.",
            );
        }
    });

    it("rejects a problem with too many samples before downloading", async () => {
        let downloaded = false;
        setFetch(async (input) => {
            const url = String(input);
            if (url === "https://api.share-oj.net/problems/02515831-bafa-45f1-8ab7-ff8ffd7b5c13") {
                return jsonResponse({ id: "x", title: "Too many" });
            }
            if (url.endsWith("/samples")) {
                return jsonResponse({
                    items: Array.from({ length: 201 }, (_, index) => ({
                        name: `sample_${index + 1}`,
                        input: "1",
                        output: "1",
                    })),
                });
            }
            downloaded = true;
            return new Response("unexpected", { status: 500 });
        });

        await expect(new ShareOjClient().getProblem(problemUrl)).rejects.toThrow(
            "ShareOJ problem has 201 samples (limit 200).",
        );
        expect(downloaded).toBe(false);
    });

    it("rejects malformed or oversized sample files before downloading", async () => {
        const cases: Array<[unknown, string]> = [
            ["not an object", "has an invalid download reference."],
            [{ url: "http://api.share-oj.net/files/input.bin" }, "has a non-HTTPS download URL."],
            [{ url: "https://example.com/files/input.bin" }, "has a download URL outside ShareOJ."],
            [
                {
                    url: "https://judge-dev.s3.dualstack.ap-northeast-1.amazonaws.com.evil.com/files/input.bin",
                },
                "has a download URL outside ShareOJ.",
            ],
            [{ url: "https://api.share-oj.net/files/input.bin", size: -1 }, "has an invalid size."],
            [
                { url: "https://api.share-oj.net/files/input.bin", sha256: "bad" },
                "has an invalid SHA-256 hash.",
            ],
            [
                { url: "https://api.share-oj.net/files/input.bin", size: 32 * 1024 * 1024 + 1 },
                "exceeds the 32 MiB download limit.",
            ],
        ];

        for (const [inputFile, message] of cases) {
            let downloaded = false;
            setFetch(async (input) => {
                const url = String(input);
                if (
                    url === "https://api.share-oj.net/problems/02515831-bafa-45f1-8ab7-ff8ffd7b5c13"
                ) {
                    return jsonResponse({ id: "x", title: "Invalid file" });
                }
                if (url.endsWith("/samples")) {
                    return jsonResponse({
                        items: [{ name: "bad.txt", inputFile, output: "3" }],
                    });
                }
                downloaded = true;
                return new Response("unexpected", { status: 500 });
            });

            await expect(new ShareOjClient().getProblem(problemUrl)).rejects.toThrow(message);
            expect(downloaded).toBe(false);
        }
    });

    it("stops a sample download whose declared length exceeds the limit", async () => {
        setFetch(async (input) => {
            const url = String(input);
            if (url === "https://api.share-oj.net/problems/02515831-bafa-45f1-8ab7-ff8ffd7b5c13") {
                return jsonResponse({ id: "x", title: "Oversized" });
            }
            if (url.endsWith("/samples")) {
                return jsonResponse({
                    items: [
                        {
                            name: "big.txt",
                            inputFile: { url: "https://api.share-oj.net/files/big.bin" },
                            output: "3",
                        },
                    ],
                });
            }
            return new Response("x", {
                status: 200,
                headers: { "Content-Length": String(32 * 1024 * 1024 + 1) },
            });
        });

        await expect(new ShareOjClient().getProblem(problemUrl)).rejects.toThrow(
            "exceeds the 32 MiB download limit.",
        );
    });

    it("follows sample file redirects only within ShareOJ and revalidates them", async () => {
        const expected = "hello";
        const sha256 = new Bun.CryptoHasher("sha256").update(expected).digest("hex");
        const downloads: Array<{ url: string; redirect: string | undefined }> = [];
        setFetch(async (input, init) => {
            const url = String(input);
            if (url.endsWith("/problems/02515831-bafa-45f1-8ab7-ff8ffd7b5c13")) {
                return jsonResponse({ id: "x", title: "Redirected Sample" });
            }
            if (url.endsWith("/samples")) {
                return jsonResponse({
                    items: [
                        {
                            name: "redirect.txt",
                            inputFile: {
                                url: "https://api.share-oj.net/files/old.bin",
                                size: expected.length,
                                sha256,
                            },
                            output: "3",
                        },
                    ],
                });
            }
            downloads.push({ url, redirect: init?.redirect });
            if (url === "https://api.share-oj.net/files/old.bin") {
                return new Response(null, {
                    status: 302,
                    headers: { Location: "https://www.share-oj.net/files/new.bin" },
                });
            }
            if (url === "https://www.share-oj.net/files/new.bin") {
                return new Response(expected, { status: 200 });
            }
            throw new Error(`Unexpected fetch: ${url}`);
        });

        const problem = await new ShareOjClient().getProblem(problemUrl);
        expect(problem.samples).toEqual([{ input: "hello", output: "3" }]);
        expect(downloads).toEqual([
            { url: "https://api.share-oj.net/files/old.bin", redirect: "manual" },
            { url: "https://www.share-oj.net/files/new.bin", redirect: "manual" },
        ]);
    });

    it("downloads sample files from ShareOJ's Amazon S3 storage", async () => {
        const expected = "12\n";
        const sha256 = new Bun.CryptoHasher("sha256").update(expected).digest("hex");
        const s3Url =
            "https://judge-dev-test-data-9dd87175a2f9a8c7e6ccc96145.s3.dualstack.ap-northeast-1.amazonaws.com/test-files/output.txt?X-Amz-Signature=abc";
        setFetch(async (input) => {
            const url = String(input);
            if (url === "https://api.share-oj.net/problems/02515831-bafa-45f1-8ab7-ff8ffd7b5c13") {
                return jsonResponse({ id: "x", title: "S3 Sample" });
            }
            if (url.endsWith("/samples")) {
                return jsonResponse({
                    items: [
                        {
                            name: "sample.txt",
                            input: "3 4\n",
                            output: "",
                            outputFile: {
                                url: s3Url,
                                size: expected.length,
                                sha256,
                            },
                        },
                    ],
                });
            }
            if (url === s3Url) {
                return new Response(expected, { status: 200 });
            }
            throw new Error(`Unexpected fetch: ${url}`);
        });

        const problem = await new ShareOjClient().getProblem(problemUrl);
        expect(problem.samples).toEqual([{ input: "3 4", output: "12" }]);
    });

    it("rejects sample file redirects that leave HTTPS or ShareOJ", async () => {
        const cases: Array<[string, string]> = [
            ["https://example.com/files/new.bin", "has a download URL outside ShareOJ."],
            ["http://api.share-oj.net/files/new.bin", "has a non-HTTPS download URL."],
        ];

        for (const [location, message] of cases) {
            let downloads = 0;
            setFetch(async (input) => {
                const url = String(input);
                if (url.endsWith("/problems/02515831-bafa-45f1-8ab7-ff8ffd7b5c13")) {
                    return jsonResponse({ id: "x", title: "Bad Redirect" });
                }
                if (url.endsWith("/samples")) {
                    return jsonResponse({
                        items: [
                            {
                                name: "redirect.txt",
                                inputFile: { url: "https://api.share-oj.net/files/old.bin" },
                                output: "3",
                            },
                        ],
                    });
                }
                downloads += 1;
                return new Response(null, { status: 302, headers: { Location: location } });
            });

            await expect(new ShareOjClient().getProblem(problemUrl)).rejects.toThrow(message);
            expect(downloads).toBe(1);
        }
    });

    it("stops downloading sibling samples after one fails", async () => {
        const started: string[] = [];
        let aborted = 0;
        setFetch(async (input, init) => {
            const url = String(input);
            if (url.endsWith("/problems/02515831-bafa-45f1-8ab7-ff8ffd7b5c13")) {
                return jsonResponse({ id: "x", title: "Cancelled Samples" });
            }
            if (url.endsWith("/samples")) {
                return jsonResponse({
                    items: [
                        {
                            name: "bad.txt",
                            inputFile: { url: "https://example.com/bad.bin" },
                            output: "3",
                        },
                        ...Array.from({ length: 5 }, (_, index) => ({
                            name: `slow_${index}.txt`,
                            inputFile: { url: `https://api.share-oj.net/files/slow-${index}.bin` },
                            output: "3",
                        })),
                    ],
                });
            }

            started.push(url);
            return await new Promise<Response>((_resolve, reject) => {
                const signal = init?.signal;
                if (signal?.aborted) {
                    reject(new DOMException("The operation was aborted.", "AbortError"));
                    return;
                }
                signal?.addEventListener(
                    "abort",
                    () => {
                        aborted += 1;
                        reject(new DOMException("The operation was aborted.", "AbortError"));
                    },
                    { once: true },
                );
            });
        });

        await expect(new ShareOjClient().getProblem(problemUrl)).rejects.toThrow(
            "has a download URL outside ShareOJ.",
        );
        expect(started).toHaveLength(3);
        expect(aborted).toBe(3);
    });

    it("bounds how many sample files are downloaded at once", async () => {
        const sampleCount = 10;
        let active = 0;
        let maxActive = 0;
        setFetch(async (input) => {
            const url = String(input);
            if (url === "https://api.share-oj.net/problems/02515831-bafa-45f1-8ab7-ff8ffd7b5c13") {
                return jsonResponse({ id: "x", title: "Many files" });
            }
            if (url.endsWith("/samples")) {
                return jsonResponse({
                    items: Array.from({ length: sampleCount }, (_, index) => ({
                        name: `sample_${index + 1}`,
                        inputFile: {
                            url: `https://api.share-oj.net/files/input-${index}.bin`,
                        },
                        output: "3",
                    })),
                });
            }
            if (url.startsWith("https://api.share-oj.net/files/")) {
                active += 1;
                maxActive = Math.max(maxActive, active);
                await new Promise((resolve) => setTimeout(resolve, 5));
                active -= 1;
                return new Response("input", { status: 200 });
            }
            throw new Error(`Unexpected fetch: ${url}`);
        });

        const problem = await new ShareOjClient().getProblem(problemUrl);
        expect(problem.samples).toHaveLength(sampleCount);
        expect(maxActive).toBeLessThanOrEqual(4);
        expect(maxActive).toBeGreaterThan(1);
    });
});

describe("ShareOjClient authentication and submission", () => {
    function assertBody(init: RequestInit | undefined, expected: unknown): void {
        expect(JSON.parse(String(init?.body))).toEqual(expected);
    }

    it("logs in and reports challenges", async () => {
        let calls: Array<{ url: string; body?: unknown }> = [];
        setFetch(async (input, init) => {
            const url = String(input);
            calls.push({
                url,
                body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
            });
            if (url.endsWith("/auth/login")) {
                return jsonResponse({ challenge_name: "EMAIL_OTP", session: "sess-1" }, 200);
            }
            if (url.endsWith("/auth/challenge")) {
                return jsonResponse(
                    { access_token: "tok", refresh_token: "ref", expires_in: 3600 },
                    200,
                );
            }
            throw new Error(`Unexpected fetch: ${url}`);
        });
        const client = new ShareOjClient();

        const first = await client.login("user@example.com", "pw");
        expect(first).toEqual({ name: "EMAIL_OTP", session: "sess-1", parameters: {} });

        const second = await client.continueChallenge("user@example.com", first as never, {
            EMAIL_OTP_CODE: "123456",
        });
        expect(second).toEqual({
            accessToken: "tok",
            refreshToken: "ref",
            expiresAt: expect.anything(),
        });
        expect(calls[1]?.body).toEqual({
            username: "user@example.com",
            challenge_name: "EMAIL_OTP",
            session: "sess-1",
            responses: { EMAIL_OTP_CODE: "123456" },
        });
        calls = [];
    });

    it("refreshes tokens", async () => {
        setFetch(async (input, init) => {
            assertBody(init, { refresh_token: "ref" });
            return jsonResponse({ access_token: "tok2", expires_in: 100 }, 200);
        });

        const tokens = await new ShareOjClient().refresh("ref");
        expect(tokens).toEqual({
            accessToken: "tok2",
            refreshToken: "ref",
            expiresAt: expect.anything(),
        });
    });

    it("checks /auth/me", async () => {
        setFetch(async (input, init) => {
            expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer tok");
            return jsonResponse({ id: "u1" }, 200);
        });

        await expect(new ShareOjClient().getMe("tok")).resolves.toBe("u1");
    });

    it("reads the public handle from /my/profile", async () => {
        setFetch(async (input, init) => {
            expect(String(input)).toBe("https://api.share-oj.net/my/profile");
            expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer tok");
            return jsonResponse({ profile: { handle: "loop0919", version: 3 } }, 200);
        });

        await expect(new ShareOjClient().getMyProfile("tok")).resolves.toEqual({
            handle: "loop0919",
        });
    });

    it("reports a missing profile as null", async () => {
        setFetch(async () => jsonResponse({ profile: null }, 200));

        await expect(new ShareOjClient().getMyProfile("tok")).resolves.toBeNull();
    });

    it("treats a malformed profile response as unreadable", async () => {
        setFetch(async () => new Response("not json", { status: 200 }));

        await expect(new ShareOjClient().getMyProfile("tok")).resolves.toBeUndefined();
    });

    it("reports a rejected token on /my/profile", async () => {
        setFetch(async () => jsonResponse({ error: "invalid_token" }, 401));

        await expect(new ShareOjClient().getMyProfile("tok")).rejects.toMatchObject({
            name: "ShareOjApiError",
            status: 401,
            code: "invalid_token",
        });
    });

    it("submits code and builds the submission URL", async () => {
        setFetch(async (input, init) => {
            expect(String(input)).toBe("https://api.share-oj.net/my/submissions");
            assertBody(init, {
                contestId: "c1",
                problemId: "p1",
                runtime: "cpp23-gcc",
                source: "int main(){}",
            });
            return jsonResponse({ id: "02515831-bafa-45f1-8ab7-ff8ffd7b5c13" }, 202);
        });

        const submission = await new ShareOjClient().submit("tok", {
            problemId: "p1",
            contestId: "c1",
            runtime: "cpp23-gcc",
            source: "int main(){}",
        });
        expect(submission.id).toBe("02515831-bafa-45f1-8ab7-ff8ffd7b5c13");
        expect(buildShareOjSubmissionUrl(submission.id)).toBe(
            "https://www.share-oj.net/my/submissions/04N9rxR9eGNCjAvBNfjU8Z",
        );
        expect(buildShareOjSubmissionUrl(submission.id, "6hxOlRWKFEHO8PdlMXxVPN")).toBe(
            "https://www.share-oj.net/contests/6hxOlRWKFEHO8PdlMXxVPN/my-submissions/04N9rxR9eGNCjAvBNfjU8Z",
        );
    });

    it("lists runtimes", async () => {
        setFetch(async () =>
            jsonResponse(
                { items: [{ id: "cpp23-gcc", label: "C++23 (GCC)" }], maintenance: false },
                200,
            ),
        );

        await expect(new ShareOjClient().getRuntimes()).resolves.toEqual([
            { id: "cpp23-gcc", label: "C++23 (GCC)" },
        ]);
    });

    it("reports judge maintenance with the runtimes", async () => {
        setFetch(async () =>
            jsonResponse(
                { items: [{ id: "cpp23-gcc", label: "C++23 (GCC)" }], maintenance: true },
                200,
            ),
        );

        await expect(new ShareOjClient().getRuntimeStatus()).resolves.toEqual({
            runtimes: [{ id: "cpp23-gcc", label: "C++23 (GCC)" }],
            replacements: {},
            compatibility: [],
            maintenance: true,
        });
    });

    it("treats a missing maintenance flag as available", async () => {
        setFetch(async () => jsonResponse({ items: [] }, 200));

        await expect(new ShareOjClient().getRuntimeStatus()).resolves.toEqual({
            runtimes: [],
            replacements: {},
            compatibility: [],
            maintenance: false,
        });
    });

    it("reads runtime replacements and compatibility runtimes", async () => {
        setFetch(async () =>
            jsonResponse(
                {
                    items: [{ id: "cpp23-gcc", label: "C++23 (GCC)" }],
                    replacements: { cpp17: "cpp23-gcc", kizu025: "kizu035" },
                    compatibility: [{ id: "kizu025", label: "Kizu 0.25.0", language: "kizu" }],
                    maintenance: false,
                },
                200,
            ),
        );

        await expect(new ShareOjClient().getRuntimeStatus()).resolves.toEqual({
            runtimes: [{ id: "cpp23-gcc", label: "C++23 (GCC)" }],
            replacements: { cpp17: "cpp23-gcc", kizu025: "kizu035" },
            compatibility: [{ id: "kizu025", label: "Kizu 0.25.0" }],
            maintenance: false,
        });
    });

    it("rejects malformed runtime aliases", async () => {
        setFetch(async () => jsonResponse({ items: [], replacements: [] }, 200));
        await expect(new ShareOjClient().getRuntimeStatus()).rejects.toThrow(
            "ShareOJ runtimes response was malformed.",
        );

        setFetch(async () => jsonResponse({ items: [], compatibility: {} }, 200));
        await expect(new ShareOjClient().getRuntimeStatus()).rejects.toThrow(
            "ShareOJ runtimes response was malformed.",
        );

        setFetch(async () => jsonResponse({ items: [], replacements: { cpp17: "" } }, 200));
        await expect(new ShareOjClient().getRuntimeStatus()).rejects.toThrow(
            "ShareOJ runtimes response was malformed.",
        );

        setFetch(async () => jsonResponse({ items: [], compatibility: [{ id: "kizu025" }] }, 200));
        await expect(new ShareOjClient().getRuntimeStatus()).rejects.toThrow(
            "ShareOJ runtimes response was malformed.",
        );
    });

    it("maps API error codes to ShareOjApiError", async () => {
        setFetch(async () => jsonResponse({ error: "contest_participation_required" }, 400));

        await expect(
            new ShareOjClient().submit("tok", { problemId: "p", runtime: "r", source: "s" }),
        ).rejects.toThrow(/contest_participation_required/u);
        await expect(
            new ShareOjClient().submit("tok", { problemId: "p", runtime: "r", source: "s" }),
        ).rejects.toBeInstanceOf(ShareOjApiError);
    });

    it("carries Retry-After on a rate-limited submission", async () => {
        setFetch(
            async () =>
                new Response(JSON.stringify({ error: "submission_rate_limited" }), {
                    status: 429,
                    headers: { "Content-Type": "application/json", "Retry-After": "42" },
                }),
        );

        await expect(
            new ShareOjClient().submit("tok", { problemId: "p", runtime: "r", source: "s" }),
        ).rejects.toMatchObject({
            name: "ShareOjApiError",
            status: 429,
            code: "submission_rate_limited",
            retryAfterSeconds: 42,
        });
    });

    it("ignores an HTTP-date Retry-After", async () => {
        setFetch(
            async () =>
                new Response(JSON.stringify({ error: "submission_rate_limited" }), {
                    status: 429,
                    headers: {
                        "Content-Type": "application/json",
                        "Retry-After": "Wed, 21 Oct 2015 07:28:00 GMT",
                    },
                }),
        );

        await expect(
            new ShareOjClient().submit("tok", { problemId: "p", runtime: "r", source: "s" }),
        ).rejects.toMatchObject({ retryAfterSeconds: undefined });
    });

    it("does not follow redirects on authenticated POST requests", async () => {
        const requests: Array<{ url: string; redirect: string | undefined }> = [];
        setFetch(async (input, init) => {
            requests.push({ url: String(input), redirect: init?.redirect });
            return new Response(null, {
                status: 307,
                headers: { Location: "https://example.com/redirected" },
            });
        });
        const client = new ShareOjClient();

        await expect(client.login("user", "pw")).rejects.toMatchObject({
            name: "ShareOjApiError",
            status: 307,
        });
        await expect(
            client.continueChallenge(
                "user",
                { name: "EMAIL_OTP", session: "sess", parameters: {} },
                { EMAIL_OTP_CODE: "123456" },
            ),
        ).rejects.toMatchObject({ name: "ShareOjApiError", status: 307 });
        await expect(client.refresh("ref")).rejects.toMatchObject({
            name: "ShareOjApiError",
            status: 307,
        });
        await expect(
            client.submit("tok", { problemId: "p", runtime: "r", source: "s" }),
        ).rejects.toMatchObject({ name: "ShareOjApiError", status: 307 });

        expect(requests.map((request) => request.redirect)).toEqual([
            "manual",
            "manual",
            "manual",
            "manual",
        ]);
    });
});

describe("ShareOjClient contest problems", () => {
    const contestUrl = "https://www.share-oj.net/contests/6hxOlRWKFEHO8PdlMXxVPN/A";
    const contestId = "dc6fc9dd-4019-463a-a486-12c3fc10af59";
    const problemId = "7f4a5126-a79a-47a0-a523-4f476156ba7e";

    function mockContestFetch(options?: { problems?: unknown }): FetchHandler {
        return async (input) => {
            const url = String(input);
            if (url === `https://api.share-oj.net/contests/${contestId}`) {
                return jsonResponse({
                    id: contestId,
                    title: "ShareOJ Programming Contest vol.1",
                    problems: options?.problems ?? [{ id: problemId }],
                });
            }
            if (url === `https://api.share-oj.net/contests/${contestId}/problems/${problemId}`) {
                return jsonResponse({
                    id: problemId,
                    title: "Welcome to ShareOJ!",
                    timeLimitMs: "2000",
                    memoryLimitMb: "1024",
                });
            }
            if (url === `https://api.share-oj.net/problems/${problemId}/samples`) {
                return jsonResponse({
                    items: [{ name: "case_001.txt", input: "5\n", output: "\n" }],
                });
            }
            throw new Error(`Unexpected fetch: ${url}`);
        };
    }

    it("resolves the contest problem through the contest API and records the problem key", async () => {
        setFetch(mockContestFetch());

        const problem = await new ShareOjClient().getProblem(contestUrl);
        expect(problem.title).toBe("Welcome to ShareOJ!");
        expect(problem.url).toBe(contestUrl);
        expect(problem.key).toEqual({ platform: "shareoj", slug: encodeShareOjShortId(problemId) });
        expect(problem.samples).toEqual([{ input: "5", output: "" }]);
        expect(problem.timeLimitSeconds).toBe(2);
        expect(problem.memoryLimitMiB).toBe(1024);
    });

    it("reports an unresolvable problem when the contest hides the problem ID", async () => {
        setFetch(mockContestFetch({ problems: [{}] }));

        await expect(new ShareOjClient().getProblem(contestUrl)).rejects.toThrow(
            /could not be resolved/u,
        );
    });

    it("reports a label beyond the contest's problem list", async () => {
        setFetch(mockContestFetch({ problems: [{ id: problemId }] }));

        await expect(
            new ShareOjClient().getProblem(
                "https://www.share-oj.net/contests/6hxOlRWKFEHO8PdlMXxVPN/Z",
            ),
        ).rejects.toThrow(/could not be resolved/u);
    });
});

describe("ShareOJ submission results", () => {
    const submissionUuid = "02515831-bafa-45f1-8ab7-ff8ffd7b5c13";
    const submissionShortId = "04N9rxR9eGNCjAvBNfjU8Z";
    const contestShortId = "6hxOlRWKFEHO8PdlMXxVPN";
    const contestUuid = decodeShareOjShortId(contestShortId);
    const problemUuid = "7f4a5126-a79a-47a0-a523-4f476156ba7e";

    it("parses submission IDs and URLs", () => {
        expect(parseShareOjSubmissionId(submissionShortId)).toBe(submissionUuid);
        expect(parseShareOjSubmissionId(submissionUuid)).toBe(submissionUuid);
        expect(() => parseShareOjSubmissionId("not-an-id")).toThrow(TypeError);

        expect(
            parseShareOjSubmissionUrl(
                `https://www.share-oj.net/my/submissions/${submissionShortId}`,
            ),
        ).toEqual({
            id: submissionUuid,
            shortId: submissionShortId,
            url: `https://www.share-oj.net/my/submissions/${submissionShortId}`,
        });
        expect(
            parseShareOjSubmissionUrl(
                `https://www.share-oj.net/contests/${contestShortId}/my-submissions/${submissionShortId}`,
            ),
        ).toEqual({
            id: submissionUuid,
            shortId: submissionShortId,
            contestShortId,
            url: `https://www.share-oj.net/contests/${contestShortId}/my-submissions/${submissionShortId}`,
        });
        expect(
            parseShareOjSubmissionUrl(`https://www.share-oj.net/submissions/${submissionUuid}`),
        ).toEqual({
            id: submissionUuid,
            shortId: submissionShortId,
            url: `https://www.share-oj.net/my/submissions/${submissionShortId}`,
        });
        for (const url of [
            "https://example.com/my/submissions/04N9rxR9eGNCjAvBNfjU8Z",
            "https://www.share-oj.net/my/submissions/not-an-id",
            "https://www.share-oj.net/problems/04N9rxR9eGNCjAvBNfjU8Z",
        ]) {
            expect(() => parseShareOjSubmissionUrl(url)).toThrow(TypeError);
        }
    });

    it("normalizes API submission records", () => {
        const info = parseShareOjSubmissionInfo({
            id: submissionUuid,
            problemId: problemUuid,
            contestId: contestUuid,
            problemTitle: "Welcome",
            runtime: "cpp23-gcc",
            status: "DONE",
            createdAt: "2024-01-02T03:04:05.000Z",
            result: { verdict: "AC", cpuTimeMs: 12.6, memoryBytes: 2_097_152 },
        });
        expect(info).toEqual({
            id: submissionUuid,
            url: `https://www.share-oj.net/contests/${contestShortId}/my-submissions/${submissionShortId}`,
            problemId: problemUuid,
            problemUrl: `https://www.share-oj.net/problems/${encodeShareOjShortId(problemUuid)}`,
            contestId: contestUuid,
            contestUrl: `https://www.share-oj.net/contests/${contestShortId}`,
            problemTitle: "Welcome",
            language: "cpp23-gcc",
            verdict: "AC",
            status: "DONE",
            submittedAt: "2024-01-02T03:04:05Z",
            timeMs: 13,
            memoryKb: 2048,
            pending: false,
        });

        const queued = parseShareOjSubmissionInfo({
            id: submissionUuid,
            problemId: problemUuid,
            status: "QUEUED",
            runtime: "cpp23-gcc",
            createdAt: "not-a-date",
            result: { verdict: null, cpuTimeMs: null, memoryBytes: null },
        });
        expect(queued).toMatchObject({
            verdict: "QUEUED",
            pending: true,
            url: `https://www.share-oj.net/my/submissions/${submissionShortId}`,
        });
        expect(queued.submittedAt).toBeUndefined();
        expect(queued.timeMs).toBeUndefined();
        expect(queued.memoryKb).toBeUndefined();

        for (const value of [
            null,
            {},
            { id: "bad", problemId: problemUuid, status: "DONE" },
            { id: submissionUuid, problemId: "", status: "DONE" },
            { id: submissionUuid, problemId: problemUuid, status: "" },
        ]) {
            expect(() => parseShareOjSubmissionInfo(value)).toThrow(
                "ShareOJ submission response was malformed.",
            );
        }
    });

    it("lists and fetches the user's submissions with a bearer token", async () => {
        const requests: Array<{
            url: string;
            method: string | undefined;
            authorization: string | null;
            redirect: string | undefined;
        }> = [];
        const record = {
            id: submissionUuid,
            problemId: problemUuid,
            status: "DONE",
            runtime: "cpp23-gcc",
            createdAt: "2024-01-02T03:04:05Z",
            contestId: contestUuid,
            result: { verdict: "AC", cpuTimeMs: 5, memoryBytes: 1024 },
        };
        setFetch(async (input, init) => {
            const url = String(input);
            requests.push({
                url,
                method: init?.method,
                authorization: new Headers(init?.headers).get("Authorization"),
                redirect: init?.redirect,
            });
            return url.endsWith("/my/submissions")
                ? jsonResponse({ items: [record] })
                : jsonResponse(record);
        });

        const client = new ShareOjClient();
        const list = await client.getMySubmissions("tok", { limit: 5 });
        expect(list).toHaveLength(1);
        expect(list[0]).toMatchObject({ id: submissionUuid, verdict: "AC", timeMs: 5 });
        await expect(client.getSubmission("tok", submissionShortId)).resolves.toMatchObject({
            id: submissionUuid,
            verdict: "AC",
        });
        expect(requests).toEqual([
            {
                url: "https://api.share-oj.net/my/submissions",
                method: undefined,
                authorization: "Bearer tok",
                redirect: "manual",
            },
            {
                url: `https://api.share-oj.net/my/submissions/${submissionUuid}`,
                method: undefined,
                authorization: "Bearer tok",
                redirect: "manual",
            },
        ]);

        setFetch(async () => jsonResponse({ error: "invalid_token" }, 401));
        await expect(client.getMySubmissions("tok")).rejects.toMatchObject({
            name: "ShareOjApiError",
            status: 401,
            code: "invalid_token",
        });
        setFetch(async () => jsonResponse({ items: "bad" }));
        await expect(client.getMySubmissions("tok")).rejects.toThrow(
            "ShareOJ submissions response was malformed.",
        );
        setFetch(async () => new Response("not json", { status: 200 }));
        await expect(client.getSubmission("tok", submissionUuid)).rejects.toThrow(
            "ShareOJ submission response was malformed.",
        );
        await expect(client.getSubmission("tok", "bad-id")).rejects.toThrow(TypeError);
    });
});
