import { afterEach, describe, expect, it } from "bun:test";

import { USER_AGENT } from "@neoj/api";
import {
    fetchYukicoderContestUrl,
    isYukicoderJudgingStatus,
    normalizeYukicoderCredential,
    parseYukicoderContestPage,
    parseYukicoderProblemLimits,
    parseYukicoderProblemRoute,
    parseYukicoderProblemUrl,
    YukicoderClient,
    YukicoderProblemRequestError,
    YukicoderSubmissionRequestError,
    type YukicoderDeviceCode,
} from "@neoj/api/yukicoder";

const originalFetch = globalThis.fetch;
type FetchHandler = (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch>;

function setFetch(handler: FetchHandler): void {
    globalThis.fetch = Object.assign(handler, { preconnect: originalFetch.preconnect });
}

function jsonResponse(value: unknown, status = 200): Response {
    return new Response(JSON.stringify(value), {
        status,
        headers: { "Content-Type": "application/json" },
    });
}

const deviceCode: YukicoderDeviceCode = {
    deviceCode: "ydc_secret",
    userCode: "WDJB-MJHT",
    verificationUri: "https://yukicoder.me/device",
    verificationUriComplete: "https://yukicoder.me/device?user_code=WDJB-MJHT",
    expiresIn: 600,
    interval: 5,
};

afterEach(() => {
    globalThis.fetch = originalFetch;
});

describe("parseYukicoderProblemUrl", () => {
    it("accepts problem number and problem id URLs", () => {
        expect(parseYukicoderProblemUrl("https://yukicoder.me/problems/no/480").pathname).toBe(
            "/problems/no/480",
        );
        expect(
            parseYukicoderProblemUrl("https://yukicoder.me/problems/1/?from=list#sample").pathname,
        ).toBe("/problems/1/");
    });

    it("rejects other origins and pages", () => {
        for (const url of [
            "https://example.com/problems/no/480",
            "https://yukicoder.me/problems",
            "https://yukicoder.me/contests/157",
            "https://user:pass@yukicoder.me/problems/no/480",
            "not a url",
        ]) {
            expect(() => parseYukicoderProblemUrl(url)).toThrow(
                "Expected a yukicoder problem URL.",
            );
        }
    });

    it("rejects a route without a safe positive problem number", () => {
        expect(parseYukicoderProblemRoute("https://yukicoder.me/problems/no/480")).toEqual({
            kind: "no",
            number: 480,
        });
        expect(() => parseYukicoderProblemRoute("https://yukicoder.me/problems/no/0")).toThrow(
            "valid problem number",
        );
        expect(() =>
            parseYukicoderProblemRoute("https://yukicoder.me/problems/no/99999999999999999999"),
        ).toThrow("valid problem number");
    });
});

describe("parseYukicoderContestPage", () => {
    it("ignores links that are not yukicoder problem URLs", () => {
        const html = `
            <table class="contest-problems-table"><tbody>
                <tr><td class="col-index">A</td><td class="col-no">1</td><td class="col-title"><a href="https://example.com/problems/no/1"><span class="problem-title">External</span></a></td></tr>
                <tr><td class="col-index">B</td><td class="col-no">2</td><td class="col-title"><a href="/users/someone"><span class="problem-title">User</span></a></td></tr>
                <tr><td class="col-index">C</td><td class="col-no">3</td><td class="col-title"><a href="https://yukicoder.me/problems/no/3"><span class="problem-title">Good</span></a></td></tr>
                <tr><td class="col-index">D</td><td class="col-no">No.99999999999999999999</td><td class="col-title"><span class="problem-title">Huge</span></td></tr>
            </tbody></table>
        `;

        expect(parseYukicoderContestPage(html, "364").problems).toEqual([
            {
                label: "C",
                title: "Good",
                url: "https://yukicoder.me/problems/no/3",
            },
        ]);
    });
});

describe("normalizeYukicoderCredential", () => {
    it("trims whitespace and removes a Bearer prefix", () => {
        expect(normalizeYukicoderCredential("  Bearer ysb_token  ")).toBe("ysb_token");
    });

    it("rejects empty and whitespace-containing credentials", () => {
        expect(() => normalizeYukicoderCredential("   ")).toThrow(
            "yukicoder credential cannot be empty.",
        );
        expect(() => normalizeYukicoderCredential("abc def")).toThrow(
            "yukicoder credential contains invalid characters.",
        );
    });
});

describe("parseYukicoderProblemLimits", () => {
    it("reads the time and memory limits from the problem header", () => {
        expect(
            parseYukicoderProblemLimits(
                '<div class="problem-header-main">実行時間制限 : 1ケース 5.000秒 / メモリ制限 : 1024 MB</div>',
            ),
        ).toEqual({ timeLimitSeconds: 5, memoryLimitMiB: 1024 });
    });

    it("returns no limits when the header is missing or malformed", () => {
        expect(parseYukicoderProblemLimits("<html><body>No header</body></html>")).toEqual({});
        expect(
            parseYukicoderProblemLimits('<div class="problem-header-main">No limits</div>'),
        ).toEqual({});
    });
});

describe("YukicoderClient", () => {
    describe("getProblem", () => {
        it("fetches the title, samples, and limits", async () => {
            const requests: Array<{ url: string; userAgent: string | null }> = [];
            setFetch(async (input, init) => {
                const url = String(input);
                requests.push({
                    url,
                    userAgent: new Headers(init?.headers).get("User-Agent"),
                });
                if (url === "https://yukicoder.me/problems/no/480") {
                    return new Response(
                        '<div class="problem-header-main">実行時間制限 : 1ケース 5.000秒 / メモリ制限 : 1024 MB</div>',
                        { status: 200, headers: { "Content-Type": "text/html" } },
                    );
                }
                if (url.endsWith("/samples")) {
                    return jsonResponse({
                        samples: [
                            { name: "サンプル1", input: "3\n", output: "6\n" },
                            { name: "サンプル2", input: "1 & 2\n", output: "3 < 4\n" },
                        ],
                    });
                }
                return jsonResponse({ No: 480, Title: "合計", ContestId: 157 });
            });

            const problem = await new YukicoderClient().getProblem(
                "https://yukicoder.me/problems/no/480",
            );

            expect(problem).toEqual({
                url: "https://yukicoder.me/problems/no/480",
                title: "No.480 合計",
                samples: [
                    { input: "3", output: "6" },
                    { input: "1 & 2", output: "3 < 4" },
                ],
                timeLimitSeconds: 5,
                memoryLimitMiB: 1024,
            });
            expect(requests).toEqual([
                {
                    url: "https://yukicoder.me/api/v1/problems/no/480",
                    userAgent: USER_AGENT,
                },
                {
                    url: "https://yukicoder.me/api/v1/problems/no/480/samples",
                    userAgent: USER_AGENT,
                },
                {
                    url: "https://yukicoder.me/problems/no/480",
                    userAgent: USER_AGENT,
                },
            ]);
        });

        it("sends a saved API key to both problem requests", async () => {
            const authorizations: Array<string | null> = [];
            setFetch(async (input, init) => {
                authorizations.push(new Headers(init?.headers).get("Authorization"));
                if (String(input).endsWith("/samples")) {
                    return jsonResponse({ samples: [] });
                }
                return jsonResponse({ No: 480, Title: "合計" });
            });

            const problem = await new YukicoderClient().getProblem(
                "https://yukicoder.me/problems/no/480",
                "  Bearer ysb_key  ",
            );

            expect(problem.title).toBe("No.480 合計");
            expect(authorizations).toEqual(["Bearer ysb_key", "Bearer ysb_key", null]);
        });

        it("uses the problem ID in API routes but keeps the number in the title", async () => {
            const requested: string[] = [];
            setFetch(async (input) => {
                const url = String(input);
                requested.push(new URL(url).pathname);
                if (url.endsWith("/samples")) {
                    return jsonResponse({ samples: [{ input: "1\n", output: "2\n" }] });
                }
                return jsonResponse({ No: 480, ProblemId: 1480, Title: "合計" });
            });

            const problem = await new YukicoderClient().getProblem(
                "https://yukicoder.me/problems/1480",
            );

            expect(problem.title).toBe("No.480 合計");
            expect(problem.samples).toEqual([{ input: "1", output: "2" }]);
            expect(requested).toEqual([
                "/api/v1/problems/1480",
                "/api/v1/problems/1480/samples",
                "/problems/1480",
            ]);
        });

        it("ignores a failed problem page when reading limits", async () => {
            setFetch(async (input) => {
                const url = String(input);
                if (url === "https://yukicoder.me/problems/no/480") {
                    return new Response("server error", { status: 500 });
                }
                if (url.endsWith("/samples")) {
                    return jsonResponse({ samples: [{ input: "1\n", output: "2\n" }] });
                }
                return jsonResponse({ No: 480, Title: "合計" });
            });

            const problem = await new YukicoderClient().getProblem(
                "https://yukicoder.me/problems/no/480",
            );

            expect(problem.title).toBe("No.480 合計");
            expect(problem.timeLimitSeconds).toBeUndefined();
            expect(problem.memoryLimitMiB).toBeUndefined();
        });

        it("accepts an unpublished problem without a problem number", async () => {
            setFetch(async (input) => {
                if (String(input).endsWith("/samples")) {
                    return jsonResponse({
                        samples: [{ name: "サンプル1", input: "3\n1 2 3\n", output: "6\n" }],
                    });
                }
                return jsonResponse({
                    No: null,
                    ProblemId: 12251,
                    Title: "let's tuning sum version",
                    ContestId: null,
                    Date: null,
                    WIP: true,
                });
            });

            const problem = await new YukicoderClient().getProblem(
                "https://yukicoder.me/problems/12251",
                "ysb_key",
            );

            expect(problem).toEqual({
                url: "https://yukicoder.me/problems/12251",
                title: "let's tuning sum version",
                samples: [{ input: "3\n1 2 3", output: "6" }],
            });
        });

        it("normalizes CRLF line endings in API samples", async () => {
            setFetch(async (input) => {
                if (String(input).endsWith("/samples")) {
                    return jsonResponse({
                        samples: [{ input: "1\r\n2\n", output: "3\r\n4\n" }],
                    });
                }
                return jsonResponse({ No: 480, Title: "合計" });
            });

            const problem = await new YukicoderClient().getProblem(
                "https://yukicoder.me/problems/no/480",
            );

            expect(problem.samples[0]).toEqual({ input: "1\n2", output: "3\n4" });
        });

        it("returns no samples when the API reports none", async () => {
            setFetch(async (input) => {
                if (String(input).endsWith("/samples")) {
                    return jsonResponse({ samples: [] });
                }
                return jsonResponse({ No: 5000, Title: "特殊ジャッジテスト" });
            });

            const problem = await new YukicoderClient().getProblem(
                "https://yukicoder.me/problems/no/5000",
            );

            expect(problem.samples).toEqual([]);
        });

        it("throws when the API reports no title", async () => {
            setFetch(async (input) => {
                if (String(input).endsWith("/samples")) {
                    return jsonResponse({ samples: [] });
                }
                return jsonResponse({ No: 480 });
            });

            await expect(
                new YukicoderClient().getProblem("https://yukicoder.me/problems/no/480"),
            ).rejects.toThrow("yukicoder problem title was not found in the response.");
        });

        it("rejects invalid sample responses", async () => {
            setFetch(async (input) => {
                if (String(input).endsWith("/samples")) {
                    return jsonResponse({ samples: [{ input: "3\n" }] });
                }
                return jsonResponse({ No: 480, Title: "合計" });
            });

            await expect(
                new YukicoderClient().getProblem("https://yukicoder.me/problems/no/480"),
            ).rejects.toThrow("yukicoder problem samples response was invalid.");
        });

        it("throws when the problem request fails", async () => {
            setFetch(async () => new Response("Not found", { status: 404 }));

            await expect(
                new YukicoderClient().getProblem("https://yukicoder.me/problems/no/480"),
            ).rejects.toBeInstanceOf(YukicoderProblemRequestError);
            await expect(
                new YukicoderClient().getProblem("https://yukicoder.me/problems/no/480"),
            ).rejects.toMatchObject({
                message:
                    'yukicoder problem request failed (404). If this is an unpublished problem, run "neoj login yukicoder --method api-key" and try again.',
                status: 404,
            });
        });

        it("throws when the samples request fails", async () => {
            setFetch(async (input) => {
                if (String(input).endsWith("/samples")) {
                    return new Response("Not found", { status: 404 });
                }
                return jsonResponse({ No: 480, Title: "合計" });
            });

            await expect(
                new YukicoderClient().getProblem("https://yukicoder.me/problems/no/480"),
            ).rejects.toMatchObject({
                message:
                    'yukicoder problem request failed (404). If this is an unpublished problem, run "neoj login yukicoder --method api-key" and try again.',
                status: 404,
            });
        });

        it("hints at API key login for unauthenticated forbidden responses", async () => {
            setFetch(async () => new Response("Forbidden", { status: 403 }));

            await expect(
                new YukicoderClient().getProblem("https://yukicoder.me/problems/no/480"),
            ).rejects.toMatchObject({
                status: 403,
                message:
                    'yukicoder problem request failed (403). If this is an unpublished problem, run "neoj login yukicoder --method api-key" and try again.',
            });
        });

        it("asks to re-login when a saved API key is rejected", async () => {
            setFetch(async () => new Response("Unauthorized", { status: 401 }));

            const error = await new YukicoderClient()
                .getProblem("https://yukicoder.me/problems/no/480", "bad-key")
                .catch((cause) => cause);

            expect(error).toBeInstanceOf(YukicoderProblemRequestError);
            expect(error).toMatchObject({
                status: 401,
                message:
                    'yukicoder rejected the problem request (401). Run "neoj login yukicoder --method api-key" and try again.',
            });
        });

        it("treats the full problem list returned for an unknown number as not found", async () => {
            setFetch(async (input) => {
                if (String(input).endsWith("/samples")) {
                    return jsonResponse({ samples: [] });
                }
                return jsonResponse([{ No: 1, Title: "サンプル" }]);
            });

            await expect(
                new YukicoderClient().getProblem("https://yukicoder.me/problems/no/8134"),
            ).rejects.toMatchObject({
                status: 404,
                message:
                    'yukicoder problem request failed (404). If this is an unpublished problem, run "neoj login yukicoder --method api-key" and try again.',
            });
        });

        it("reports a problem unavailable to the saved API key", async () => {
            setFetch(async (input) => {
                if (String(input).endsWith("/samples")) {
                    return jsonResponse({ samples: [] });
                }
                return jsonResponse([{ No: 1, Title: "サンプル" }]);
            });

            await expect(
                new YukicoderClient().getProblem(
                    "https://yukicoder.me/problems/no/8134",
                    "ysb_key",
                ),
            ).rejects.toMatchObject({
                status: 404,
                message:
                    "yukicoder problem request failed (404). The problem was not found or is not available to this account.",
            });
        });

        it("rejects unsupported URLs without fetching", async () => {
            let fetched = false;
            setFetch(async () => {
                fetched = true;
                return jsonResponse({ No: 480, Title: "合計" });
            });

            await expect(
                new YukicoderClient().getProblem("https://example.com/problems/no/480"),
            ).rejects.toThrow("Expected a yukicoder problem URL.");
            expect(fetched).toBe(false);
        });
    });

    describe("getProblemSummary", () => {
        it("sends an optional API key to the summary endpoint", async () => {
            const authorizations: Array<string | null> = [];
            setFetch(async (_input, init) => {
                authorizations.push(new Headers(init?.headers).get("Authorization"));
                return jsonResponse({ No: 480, Title: "合計", ContestId: 157 });
            });

            await expect(
                new YukicoderClient().getProblemSummary(
                    "https://yukicoder.me/problems/no/480",
                    "ysb_key",
                ),
            ).resolves.toEqual({ number: 480, title: "合計", contestId: 157 });
            expect(authorizations).toEqual(["Bearer ysb_key"]);
        });

        it("omits the number and contest for an unpublished problem", async () => {
            setFetch(async () =>
                jsonResponse({
                    No: null,
                    ProblemId: 12251,
                    Title: "let's tuning sum version",
                    ContestId: null,
                }),
            );

            await expect(
                new YukicoderClient().getProblemSummary(
                    "https://yukicoder.me/problems/12251",
                    "ysb_key",
                ),
            ).resolves.toEqual({ title: "let's tuning sum version" });
        });

        it("treats a full problem list response as a missing problem", async () => {
            setFetch(async () => jsonResponse([{ No: 1, Title: "サンプル" }]));

            await expect(
                new YukicoderClient().getProblemSummary(
                    "https://yukicoder.me/problems/no/8134",
                    "ysb_key",
                ),
            ).rejects.toMatchObject({
                status: 404,
                message:
                    "yukicoder problem request failed (404). The problem was not found or is not available to this account.",
            });
        });
    });

    describe("requestDeviceCode", () => {
        it("requests a device code with the CLI name", async () => {
            const requests: Array<{ url: string; method: string | undefined; body: string }> = [];
            setFetch(async (input, init) => {
                requests.push({
                    url: String(input),
                    method: init?.method,
                    body: String(init?.body),
                });
                return jsonResponse({
                    device_code: "ydc_secret",
                    user_code: "WDJB-MJHT",
                    verification_uri: "https://yukicoder.me/device",
                    verification_uri_complete: "https://yukicoder.me/device?user_code=WDJB-MJHT",
                    expires_in: 600,
                    interval: 5,
                });
            });

            await expect(new YukicoderClient().requestDeviceCode("neoj")).resolves.toEqual(
                deviceCode,
            );
            expect(requests).toEqual([
                {
                    url: "https://yukicoder.me/api/v1/device/code",
                    method: "POST",
                    body: "client_name=neoj",
                },
            ]);
        });

        it("reports a failed device code request", async () => {
            setFetch(async () => new Response("error", { status: 500 }));

            await expect(new YukicoderClient().requestDeviceCode("neoj")).rejects.toThrow(
                "yukicoder device authorization request failed (500).",
            );
        });

        it("rejects a verification URL outside yukicoder", async () => {
            setFetch(async () =>
                jsonResponse({
                    device_code: "ydc_secret",
                    user_code: "WDJB-MJHT",
                    verification_uri: "https://example.com/device",
                    expires_in: 600,
                    interval: 5,
                }),
            );

            await expect(new YukicoderClient().requestDeviceCode("neoj")).rejects.toThrow(
                "yukicoder device authorization response was invalid.",
            );
        });
    });

    describe("pollDeviceToken", () => {
        function clock(): { now: () => number; sleep: (ms: number) => Promise<void> } {
            let time = 0;
            return {
                now: () => time,
                sleep: async (ms) => {
                    time += ms;
                },
            };
        }

        it("polls until the token is issued and records its expiry", async () => {
            let attempts = 0;
            setFetch(async (input, init) => {
                expect(String(input)).toBe("https://yukicoder.me/api/v1/device/token");
                expect(String(init?.body)).toContain(
                    "grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Adevice_code",
                );
                attempts += 1;
                if (attempts === 1) {
                    return jsonResponse({ error: "authorization_pending" }, 400);
                }

                return jsonResponse({
                    access_token: "ysb_token",
                    token_type: "Bearer",
                    expires_in: 86_400,
                    scope: "submit",
                });
            });

            const { now, sleep } = clock();
            const token = await new YukicoderClient().pollDeviceToken(deviceCode, {
                now,
                sleep,
            });

            expect(token).toEqual({
                accessToken: "ysb_token",
                expiresAt: Temporal.Instant.fromEpochMilliseconds(10_000 + 86_400_000),
            });
        });

        it("extends the interval when the server asks to slow down", async () => {
            const delays: number[] = [];
            let time = 0;
            let attempts = 0;
            setFetch(async () => {
                attempts += 1;
                return attempts === 1
                    ? jsonResponse({ error: "slow_down" }, 400)
                    : jsonResponse({ access_token: "ysb_token", expires_in: 86_400 });
            });

            await new YukicoderClient().pollDeviceToken(deviceCode, {
                now: () => time,
                sleep: async (ms) => {
                    delays.push(ms);
                    time += ms;
                },
            });

            expect(delays).toEqual([5_000, 10_000]);
        });

        it("stops with an actionable message for terminal errors", async () => {
            const cases = [
                ["access_denied", "yukicoder authorization was denied."],
                [
                    "expired_token",
                    'yukicoder device code expired. Run "neoj login yukicoder" again.',
                ],
                ["invalid_grant", "yukicoder device code is invalid or was already used."],
                [
                    "unsupported_grant_type",
                    "yukicoder rejected the device authorization grant type.",
                ],
                ["unexpected", "yukicoder device authorization failed: unexpected"],
            ] as const;

            for (const [error, message] of cases) {
                setFetch(async () => jsonResponse({ error, error_description: error }, 400));
                const { now, sleep } = clock();

                await expect(
                    new YukicoderClient().pollDeviceToken(deviceCode, { now, sleep }),
                ).rejects.toThrow(message);
            }
        });

        it("times out when authorization never completes", async () => {
            setFetch(async () => jsonResponse({ error: "authorization_pending" }, 400));
            const { now, sleep } = clock();

            await expect(
                new YukicoderClient().pollDeviceToken(
                    { ...deviceCode, expiresIn: 10, interval: 5 },
                    { now, sleep },
                ),
            ).rejects.toThrow(
                'yukicoder device authorization timed out. Run "neoj login yukicoder" again.',
            );
        });
    });

    describe("checkCredential", () => {
        it("sends the Bearer token and accepts a 200 response", async () => {
            const requests: Array<{ url: string; authorization: string | null }> = [];
            setFetch(async (input, init) => {
                requests.push({
                    url: String(input),
                    authorization: new Headers(init?.headers).get("Authorization"),
                });
                return jsonResponse({ Id: 1, Name: "user" });
            });

            await expect(new YukicoderClient().checkCredential("Bearer ysb_token")).resolves.toBe(
                true,
            );
            expect(requests).toEqual([
                {
                    url: "https://yukicoder.me/api/v1/authUser",
                    authorization: "Bearer ysb_token",
                },
            ]);
        });

        it("returns false for rejected credentials", async () => {
            for (const status of [401, 403]) {
                setFetch(async () => new Response("denied", { status }));
                await expect(new YukicoderClient().checkCredential("ysb_token")).resolves.toBe(
                    false,
                );
            }
        });

        it("reports connection failures and server errors", async () => {
            setFetch(async () => {
                throw new TypeError("fetch failed");
            });
            await expect(new YukicoderClient().checkCredential("ysb_token")).rejects.toThrow(
                "Failed to connect to yukicoder.",
            );

            setFetch(async () => new Response("error", { status: 500 }));
            await expect(new YukicoderClient().checkCredential("ysb_token")).rejects.toThrow(
                "yukicoder login check failed (500).",
            );
        });

        it("reports timeouts as timeouts", async () => {
            setFetch(async () => {
                throw new DOMException("The operation timed out.", "TimeoutError");
            });

            await expect(new YukicoderClient().checkCredential("ysb_token")).rejects.toThrow(
                "yukicoder request timed out after 15 seconds. Check your connection and try again.",
            );
        });
    });

    describe("getAuthUser", () => {
        it("reads the account id and display name", async () => {
            setFetch(async (input, init) => {
                expect(String(input)).toBe("https://yukicoder.me/api/v1/authUser");
                expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer ysb_token");
                return jsonResponse({ Id: 7, Name: "yuki2006", Solved: 313, langId: "cpp23" });
            });

            await expect(new YukicoderClient().getAuthUser("ysb_token")).resolves.toEqual({
                id: 7,
                name: "yuki2006",
            });
        });

        it("returns undefined for rejected credentials", async () => {
            for (const status of [401, 403]) {
                setFetch(async () => new Response("denied", { status }));
                await expect(
                    new YukicoderClient().getAuthUser("ysb_token"),
                ).resolves.toBeUndefined();
            }
        });

        it("keeps the credential valid when the account fields are missing", async () => {
            setFetch(async () => jsonResponse({ unexpected: true }));

            await expect(new YukicoderClient().getAuthUser("ysb_token")).resolves.toEqual({
                id: undefined,
                name: undefined,
            });
        });

        it("accepts a non-JSON body as a valid credential without a name", async () => {
            setFetch(async () => new Response("<html>ok</html>", { status: 200 }));

            await expect(new YukicoderClient().getAuthUser("ysb_token")).resolves.toEqual({
                id: undefined,
                name: undefined,
            });
        });

        it("reports server errors", async () => {
            setFetch(async () => new Response("error", { status: 500 }));

            await expect(new YukicoderClient().getAuthUser("ysb_token")).rejects.toThrow(
                "yukicoder login check failed (500).",
            );
        });
    });
});

describe("fetchYukicoderContestUrl", () => {
    it("uses the URL form to request the matching problem", async () => {
        const requests: string[] = [];
        setFetch(async (input) => {
            requests.push(String(input));
            return jsonResponse({ No: 12, ContestId: 12 });
        });

        await expect(
            fetchYukicoderContestUrl("https://yukicoder.me/problems/no/12"),
        ).resolves.toHaveProperty("href", "https://yukicoder.me/contests/12");
        await expect(
            fetchYukicoderContestUrl("https://yukicoder.me/problems/12"),
        ).resolves.toHaveProperty("href", "https://yukicoder.me/contests/12");
        expect(requests).toEqual([
            "https://yukicoder.me/api/v1/problems/no/12",
            "https://yukicoder.me/api/v1/problems/12",
        ]);
    });

    it("sends an optional API key to the summary endpoint", async () => {
        const authorizations: Array<string | null> = [];
        setFetch(async (_input, init) => {
            authorizations.push(new Headers(init?.headers).get("Authorization"));
            return jsonResponse({ No: 12, ContestId: 12 });
        });

        await expect(
            fetchYukicoderContestUrl("https://yukicoder.me/problems/no/12", "ysb_key"),
        ).resolves.toHaveProperty("href", "https://yukicoder.me/contests/12");
        expect(authorizations).toEqual(["Bearer ysb_key"]);
    });

    it("reports problem API failures with the status-carrying error", async () => {
        setFetch(async () => new Response("error", { status: 503 }));

        const error = await fetchYukicoderContestUrl("https://yukicoder.me/problems/12").catch(
            (cause) => cause,
        );

        expect(error).toBeInstanceOf(YukicoderProblemRequestError);
        expect(error).toMatchObject({
            status: 503,
            message: "yukicoder problem request failed (503).",
        });
    });

    it("rejects a problem summary without a valid number", async () => {
        setFetch(async () => jsonResponse({ No: 0, ContestId: 12 }));

        await expect(fetchYukicoderContestUrl("https://yukicoder.me/problems/12")).rejects.toThrow(
            "yukicoder problem response was invalid.",
        );
    });
});

describe("YukicoderClient language and submission requests", () => {
    const problemUrl = "https://yukicoder.me/problems/no/480";

    it("lists languages from the public endpoint", async () => {
        const requests: Array<{ url: string; method: string | undefined }> = [];
        setFetch(async (input, init) => {
            requests.push({ url: String(input), method: init?.method });
            return jsonResponse([
                { Id: 5001, Name: "C++17", Ver: "g++ 12.2" },
                { Id: "5002", Name: "Python", Ver: null },
                { Id: 5003, Name: "C#", Ver: "dotnet 8" },
            ]);
        });

        const languages = await new YukicoderClient().getLanguages();

        expect(requests).toEqual([
            { url: "https://yukicoder.me/api/v1/languages", method: undefined },
        ]);
        expect(languages).toEqual([
            { id: "5001", name: "C++17", version: "g++ 12.2" },
            { id: "5002", name: "Python", version: undefined },
            { id: "5003", name: "C#", version: "dotnet 8" },
        ]);
    });

    it("reports language request failures", async () => {
        setFetch(async () => new Response("error", { status: 500 }));
        await expect(new YukicoderClient().getLanguages()).rejects.toThrow(
            "yukicoder language request failed (500).",
        );

        setFetch(async () => new Response("not json", { status: 200 }));
        await expect(new YukicoderClient().getLanguages()).rejects.toThrow(
            "yukicoder language response was not valid JSON.",
        );

        setFetch(async () => jsonResponse({}));
        await expect(new YukicoderClient().getLanguages()).rejects.toThrow(
            "yukicoder language response was invalid.",
        );
    });

    it("posts the source as multipart form data with the bearer credential", async () => {
        const requests: Array<{
            url: string;
            method: string | undefined;
            authorization: string | null;
            userAgent: string | null;
            body: FormData | undefined;
        }> = [];
        setFetch(async (input, init) => {
            requests.push({
                url: String(input),
                method: init?.method,
                authorization: new Headers(init?.headers).get("Authorization"),
                userAgent: new Headers(init?.headers).get("User-Agent"),
                body: init?.body instanceof FormData ? init.body : undefined,
            });
            return jsonResponse({ SubmissionId: 266299 }, 201);
        });

        const result = await new YukicoderClient().submit(
            problemUrl,
            "Bearer ysb_token",
            "5001",
            "int main() {}",
        );

        expect(result).toEqual({
            submissionId: "266299",
            submissionUrl: "https://yukicoder.me/submissions/266299",
        });
        expect(requests).toHaveLength(1);
        expect(requests[0]?.url).toBe("https://yukicoder.me/api/v1/problems/no/480/submit");
        expect(requests[0]?.method).toBe("POST");
        expect(requests[0]?.authorization).toBe("Bearer ysb_token");
        expect(requests[0]?.userAgent).toBe(USER_AGENT);
        expect(requests[0]?.body?.get("lang")).toBe("5001");
        expect(requests[0]?.body?.get("source")).toBe("int main() {}");
    });

    it("resolves a /problems/<ProblemId> URL to its problem No before submitting", async () => {
        const requests: Array<{ url: string; method: string | undefined }> = [];
        setFetch(async (input, init) => {
            const url = String(input);
            requests.push({ url, method: init?.method });
            if (url === "https://yukicoder.me/api/v1/problems/12") {
                return jsonResponse({ No: 9000, ProblemId: 12, ContestId: null });
            }
            return jsonResponse({ SubmissionId: 266299 }, 201);
        });

        await new YukicoderClient().submit(
            "https://yukicoder.me/problems/12",
            "ysb_token",
            "5001",
            "source",
        );

        expect(requests).toEqual([
            { url: "https://yukicoder.me/api/v1/problems/12", method: undefined },
            {
                url: "https://yukicoder.me/api/v1/problems/no/9000/submit",
                method: "POST",
            },
        ]);
    });

    it("reports a failure to resolve a /problems/<ProblemId> URL", async () => {
        setFetch(async () => new Response("error", { status: 404 }));
        await expect(
            new YukicoderClient().submit(
                "https://yukicoder.me/problems/12",
                "ysb_token",
                "5001",
                "source",
            ),
        ).rejects.toThrow("yukicoder problem request failed (404).");
    });

    it("rejects an invalid credential with an actionable message", async () => {
        for (const status of [401, 403]) {
            setFetch(async () => new Response("denied", { status }));
            await expect(
                new YukicoderClient().submit(problemUrl, "ysb_token", "5001", "source"),
            ).rejects.toThrow(
                'yukicoder rejected the submission because the login is not valid. Run "neoj login yukicoder" and try again.',
            );
        }
    });

    it("reports an unknown language ID when the login is still valid", async () => {
        setFetch(async (input) => {
            const url = String(input);
            if (url.endsWith("/v1/authUser")) {
                return jsonResponse({ Id: 1, Name: "user" });
            }
            if (url.endsWith("/v1/languages")) {
                return jsonResponse([{ Id: "cpp23", Name: "C++23" }]);
            }
            return new Response("denied", { status: 403 });
        });

        await expect(
            new YukicoderClient().submit(problemUrl, "ysb_token", "5001", "source"),
        ).rejects.toThrow(
            'yukicoder does not recognize the language ID "5001". Set a valid ID with "neoj languages yukicoder", --platform-language, or languages.<key>.submit.yukicoder.',
        );
    });

    it("does not blame the login when the credential is valid but the request is rejected", async () => {
        setFetch(async (input) => {
            const url = String(input);
            if (url.endsWith("/v1/authUser")) {
                return jsonResponse({ Id: 1, Name: "user" });
            }
            if (url.endsWith("/v1/languages")) {
                return jsonResponse([{ Id: "5001", Name: "C++17" }]);
            }
            return new Response("denied", { status: 403 });
        });

        await expect(
            new YukicoderClient().submit(problemUrl, "ysb_token", "5001", "source"),
        ).rejects.toThrow(
            'yukicoder rejected the submission (403) even though the login is valid. Check the language ID ("5001") and the source, then try again.',
        );
    });

    it("asks for a login again when the credential cannot be verified after a rejection", async () => {
        setFetch(async (input) => {
            const url = String(input);
            if (url.endsWith("/v1/authUser")) {
                return new Response("error", { status: 500 });
            }
            return new Response("denied", { status: 401 });
        });

        await expect(
            new YukicoderClient().submit(problemUrl, "ysb_token", "5001", "source"),
        ).rejects.toThrow(
            'yukicoder rejected the submission (401) and the login could not be verified. Run "neoj login yukicoder" and try again, or check the language ID ("5001").',
        );
    });

    it("reports other submission failures", async () => {
        setFetch(async () => new Response("error", { status: 500 }));
        await expect(
            new YukicoderClient().submit(problemUrl, "ysb_token", "5001", "source"),
        ).rejects.toThrow("yukicoder submission failed (500).");

        setFetch(async () => jsonResponse({}, 200));
        await expect(
            new YukicoderClient().submit(problemUrl, "ysb_token", "5001", "source"),
        ).rejects.toThrow("yukicoder submission response was invalid.");
    });

    it("does not run diagnostic requests after a rate-limited submission", async () => {
        const requests: string[] = [];
        setFetch(async (input) => {
            requests.push(String(input));
            return new Response(JSON.stringify({ error: "rate_limited" }), {
                status: 429,
                headers: { "Content-Type": "application/json", "Retry-After": "42" },
            });
        });

        await expect(
            new YukicoderClient().submit(problemUrl, "ysb_token", "5001", "source"),
        ).rejects.toThrow(
            "yukicoder rate-limited the submission (429). Wait 42 seconds and try again.",
        );
        expect(requests).toEqual(["https://yukicoder.me/api/v1/problems/no/480/submit"]);

        setFetch(async () => new Response(null, { status: 429 }));
        await expect(
            new YukicoderClient().submit(problemUrl, "ysb_token", "5001", "source"),
        ).rejects.toThrow("yukicoder rate-limited the submission (429).");
    });

    it("does not follow redirects on device-flow and submission POST requests", async () => {
        const requests: Array<{
            url: string;
            method: string | undefined;
            redirect: string | undefined;
        }> = [];
        setFetch(async (input, init) => {
            requests.push({
                url: String(input),
                method: init?.method,
                redirect: init?.redirect,
            });
            return new Response(null, {
                status: 307,
                headers: { Location: "https://example.com/redirected" },
            });
        });
        const client = new YukicoderClient();

        await expect(client.requestDeviceCode("neoj")).rejects.toThrow(
            "yukicoder device authorization request failed (307).",
        );
        await expect(
            client.pollDeviceToken(
                { ...deviceCode, expiresIn: 10, interval: 1 },
                { now: () => 0, sleep: async () => {} },
            ),
        ).rejects.toThrow("yukicoder device token request failed (307).");
        await expect(client.submit(problemUrl, "ysb_token", "5001", "source")).rejects.toThrow(
            "yukicoder submission failed (307).",
        );

        expect(requests).toEqual([
            {
                url: "https://yukicoder.me/api/v1/device/code",
                method: "POST",
                redirect: "manual",
            },
            {
                url: "https://yukicoder.me/api/v1/device/token",
                method: "POST",
                redirect: "manual",
            },
            {
                url: "https://yukicoder.me/api/v1/problems/no/480/submit",
                method: "POST",
                redirect: "manual",
            },
        ]);
    });
});

describe("YukicoderClient submission results", () => {
    it("lists statuses and detects the judging category", async () => {
        const requests: string[] = [];
        setFetch(async (input, init) => {
            requests.push(String(input));
            expect(new Headers(init?.headers).get("User-Agent")).toBe(USER_AGENT);
            return jsonResponse([
                { id: "AC", category: "success", description: "Accepted" },
                { id: "WJ", category: "judging", description: null },
                { id: "WA", category: "wrong", description: "Wrong Answer" },
            ]);
        });

        const statuses = await new YukicoderClient().getStatuses();
        expect(statuses).toEqual([
            { id: "AC", category: "success", description: "Accepted" },
            { id: "WJ", category: "judging" },
            { id: "WA", category: "wrong", description: "Wrong Answer" },
        ]);
        expect(requests).toEqual(["https://yukicoder.me/api/v1/statuses"]);
        expect(isYukicoderJudgingStatus(statuses, "wj")).toBe(true);
        expect(isYukicoderJudgingStatus(statuses, "AC")).toBe(false);
        expect(isYukicoderJudgingStatus(statuses, "UNKNOWN")).toBe(false);

        setFetch(async () => new Response("error", { status: 500 }));
        await expect(new YukicoderClient().getStatuses()).rejects.toThrow(
            "yukicoder status request failed (500).",
        );
        setFetch(async () => jsonResponse({}));
        await expect(new YukicoderClient().getStatuses()).rejects.toThrow(
            "yukicoder status response was invalid.",
        );
        setFetch(async () => new Response("not json"));
        await expect(new YukicoderClient().getStatuses()).rejects.toThrow(
            "yukicoder status response was not valid JSON.",
        );
    });

    it("reads a submission through the official API with a bearer API key", async () => {
        const requests: Array<{ url: string; authorization: string | null }> = [];
        setFetch(async (input, init) => {
            requests.push({
                url: String(input),
                authorization: new Headers(init?.headers).get("Authorization"),
            });
            return jsonResponse({
                submissionId: 266299,
                problemId: 480,
                submitterId: 123,
                langId: 5001,
                status: "AC",
                firstStatus: "WJ",
                runTimeMs: 12,
                score: 100,
                date: "2024-01-02 03:04:05",
            });
        });

        await expect(
            new YukicoderClient().getSubmission("266299", "Bearer api-key"),
        ).resolves.toEqual({
            id: "266299",
            problemId: "480",
            problemUrl: "https://yukicoder.me/problems/480",
            languageId: "5001",
            verdict: "AC",
            firstStatus: "WJ",
            timeMs: 12,
            score: 100,
            submittedAt: Temporal.Instant.from("2024-01-02T03:04:05+09:00").toString(),
        });
        expect(requests).toEqual([
            {
                url: "https://yukicoder.me/api/v1/submissions/266299",
                authorization: "Bearer api-key",
            },
        ]);

        setFetch(async () => jsonResponse({ submissionId: 266299, status: "WJ", date: null }));
        const pending = await new YukicoderClient().getSubmission(266299, "api-key");
        expect(pending).toEqual({
            id: "266299",
            verdict: "WJ",
        });

        await expect(new YukicoderClient().getSubmission("abc", "api-key")).rejects.toThrow(
            'Expected a yukicoder submission ID: "abc".',
        );
        await expect(new YukicoderClient().getSubmission("266299", "   ")).rejects.toThrow(
            "yukicoder credential cannot be empty.",
        );
    });

    it("reports unauthorized, forbidden, and malformed submission responses", async () => {
        for (const status of [401, 403]) {
            setFetch(async () => new Response("denied", { status }));
            const error = await new YukicoderClient()
                .getSubmission("266299", "api-key")
                .catch((caught: unknown) => caught);
            expect(error).toBeInstanceOf(YukicoderSubmissionRequestError);
            expect((error as YukicoderSubmissionRequestError).status).toBe(status);
        }

        setFetch(async () => new Response("not json"));
        await expect(new YukicoderClient().getSubmission("266299", "api-key")).rejects.toThrow(
            "yukicoder submission response was not valid JSON.",
        );

        setFetch(async () => jsonResponse({}));
        await expect(new YukicoderClient().getSubmission("266299", "api-key")).rejects.toThrow(
            "yukicoder submission response was invalid.",
        );

        setFetch(async () => {
            throw new TypeError("fetch failed");
        });
        await expect(new YukicoderClient().getSubmission("266299", "api-key")).rejects.toThrow(
            "Failed to connect to yukicoder.",
        );
    });
});
