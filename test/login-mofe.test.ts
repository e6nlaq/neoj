import { afterEach, describe, expect, it } from "bun:test";

import {
    getMofeAuth,
    hasMofeCredentials,
    isMofeLoggedIn,
    resolveMofeAuth,
    toMofeAuthHeaders,
} from "@/feature/login/mofe";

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

function savedAuth(overrides: Record<string, unknown> = {}) {
    return {
        accessToken: "tok",
        client: "client-id",
        uid: "alice",
        expiry: String(Math.floor(Date.now() / 1000) + 3600),
        username: "alice",
        ...overrides,
    };
}

afterEach(() => {
    globalThis.fetch = originalFetch;
});

describe("MOFE auth data", () => {
    it("validates saved credentials", () => {
        expect(getMofeAuth(undefined)).toBeUndefined();
        expect(getMofeAuth(savedAuth())).toEqual(savedAuth());
        expect(
            getMofeAuth({
                accessToken: "tok",
                client: "client-id",
                uid: "alice",
                expiry: "4102444800",
            }),
        ).toEqual({
            accessToken: "tok",
            client: "client-id",
            uid: "alice",
            expiry: "4102444800",
        });

        for (const invalid of [
            { ...savedAuth(), password: "secret" },
            { ...savedAuth(), accessToken: "" },
            { ...savedAuth(), expiry: "soon" },
            { accessToken: "tok" },
            { ...savedAuth(), uid: 42 },
        ]) {
            expect(() => getMofeAuth(invalid)).toThrow(
                "Saved MOFE authentication data is invalid.",
            );
        }
    });

    it("maps saved credentials to request headers without the expiry", () => {
        expect(toMofeAuthHeaders(getMofeAuth(savedAuth())!)).toEqual({
            accessToken: "tok",
            client: "client-id",
            uid: "alice",
        });
    });

    it("reports unexpired credentials offline", () => {
        expect(hasMofeCredentials(undefined)).toBe(false);
        expect(hasMofeCredentials(savedAuth())).toBe(true);
        expect(hasMofeCredentials(savedAuth({ expiry: "1" }))).toBe(false);
        expect(() => hasMofeCredentials({ ...savedAuth(), expiry: "bad" })).toThrow(
            "Saved MOFE authentication data is invalid.",
        );
    });
});

describe("MOFE login state", () => {
    it("validates an unexpired token against /auth/validate_token", async () => {
        const requests: Array<{ url: string; headers: Headers }> = [];
        setFetch(async (input, init) => {
            requests.push({ url: String(input), headers: new Headers(init?.headers) });
            return jsonResponse({ data: { id: 1 } });
        });

        await expect(isMofeLoggedIn(savedAuth())).resolves.toBe(true);
        expect(requests).toHaveLength(1);
        expect(requests[0]?.url).toBe("https://api.mofecoder.com/api/auth/validate_token");
        expect(requests[0]?.headers.get("access-token")).toBe("tok");
        expect(requests[0]?.headers.get("client")).toBe("client-id");
        expect(requests[0]?.headers.get("uid")).toBe("alice");
    });

    it("reports a 401 as logged out and other failures as errors", async () => {
        setFetch(async () => jsonResponse({ error: "invalid" }, 401));
        await expect(isMofeLoggedIn(savedAuth())).resolves.toBe(false);

        setFetch(async () => jsonResponse({ error: "server error" }, 500));
        await expect(isMofeLoggedIn(savedAuth())).rejects.toThrow(
            "MOFE request failed (500): server error",
        );
    });

    it("treats expired saved credentials as logged out without fetching", async () => {
        let fetched = false;
        setFetch(async () => {
            fetched = true;
            return jsonResponse({});
        });

        await expect(isMofeLoggedIn(savedAuth({ expiry: "1" }))).resolves.toBe(false);
        expect(fetched).toBe(false);
    });

    it("throws on malformed saved credentials", async () => {
        await expect(isMofeLoggedIn({ accessToken: "tok" })).rejects.toThrow(
            "Saved MOFE authentication data is invalid.",
        );
    });
});

describe("resolveMofeAuth", () => {
    it("returns validated saved credentials for public requests", async () => {
        const auth = getMofeAuth(savedAuth());
        let fetched = false;
        setFetch(async () => {
            fetched = true;
            return jsonResponse({ data: { id: 1 } });
        });

        await expect(resolveMofeAuth(auth)).resolves.toEqual(auth);
        expect(fetched).toBe(true);
    });

    it("falls back to anonymous when missing, expired, malformed, or rejected", async () => {
        expect(await resolveMofeAuth(undefined)).toBeUndefined();
        expect(await resolveMofeAuth({ accessToken: "tok" })).toBeUndefined();

        let fetched = false;
        setFetch(async () => {
            fetched = true;
            return jsonResponse({ error: "invalid" }, 401);
        });
        await expect(resolveMofeAuth(savedAuth({ expiry: "1" }))).resolves.toBeUndefined();
        expect(fetched).toBe(false);

        await expect(resolveMofeAuth(savedAuth())).resolves.toBeUndefined();
    });
});
