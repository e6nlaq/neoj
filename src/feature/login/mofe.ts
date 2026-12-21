import { confirm, input, password } from "@inquirer/prompts";
import { MofeApiError, MofeClient, type MofeAuthHeaders, type MofeTokens } from "@neoj/api/mofe";
import * as v from "valibot";

import type { LoginSession } from "@/feature/platforms";
import { readAuth, replaceAuth } from "@/lib/auth";
import { withSpinner } from "@/lib/util/spinner";

const mofeAuthSchema = v.strictObject({
    accessToken: v.pipe(v.string(), v.nonEmpty()),
    client: v.pipe(v.string(), v.nonEmpty()),
    uid: v.pipe(v.string(), v.nonEmpty()),
    expiry: v.pipe(
        v.string(),
        v.regex(/^\d+$/u),
        v.check((value) => Number.isSafeInteger(Number(value)), "Invalid Unix timestamp."),
    ),
    username: v.optional(v.pipe(v.string(), v.nonEmpty())),
});

export type MofeAuth = v.InferOutput<typeof mofeAuthSchema>;

export function getMofeAuth(auth: unknown): MofeAuth | undefined {
    if (auth === undefined) {
        return undefined;
    }

    const parsedAuth = v.safeParse(mofeAuthSchema, auth);
    if (!parsedAuth.success) {
        throw new Error("Saved MOFE authentication data is invalid.", {
            cause: parsedAuth.issues,
        });
    }

    return parsedAuth.output;
}

function isMofeTokenExpired(auth: MofeAuth): boolean {
    return Number(auth.expiry) * 1000 <= Date.now();
}

/** A saved token exists and has not passed its recorded expiry. */
export function hasMofeCredentials(auth: unknown): boolean {
    const parsedAuth = getMofeAuth(auth);
    return parsedAuth !== undefined && !isMofeTokenExpired(parsedAuth);
}

export function toMofeAuthHeaders(auth: MofeAuth): MofeAuthHeaders {
    return {
        accessToken: auth.accessToken,
        client: auth.client,
        uid: auth.uid,
    };
}

/**
 * Resolve a saved session that MOFE still accepts, or `undefined` when a
 * request should go out anonymously. Malformed saved data is treated as no
 * saved session so public downloads keep working.
 */
export async function resolveMofeAuth(
    auth: unknown,
    client: Pick<MofeClient, "validateToken"> = new MofeClient(),
): Promise<MofeAuth | undefined> {
    let saved: MofeAuth | undefined;
    try {
        saved = getMofeAuth(auth);
    } catch {
        return undefined;
    }
    if (saved === undefined || isMofeTokenExpired(saved)) {
        return undefined;
    }

    return (await client.validateToken(toMofeAuthHeaders(saved))) ? saved : undefined;
}

export async function isMofeLoggedIn(auth: unknown): Promise<boolean> {
    const saved = getMofeAuth(auth);
    if (saved === undefined || isMofeTokenExpired(saved)) {
        return false;
    }

    return await withSpinner({ text: "Checking the MOFE session…", stream: process.stderr }, () =>
        new MofeClient().validateToken(toMofeAuthHeaders(saved)),
    );
}

export async function loginToMofe(): Promise<LoginSession | undefined> {
    const auth = await readAuth();
    const savedAuth = getMofeAuth(auth.mofe);
    if (savedAuth !== undefined && (await isMofeLoggedIn(savedAuth))) {
        const shouldContinue = await confirm({
            message: "Already logged in to MOFE. Continue with a new login?",
            default: false,
        });
        if (!shouldContinue) {
            return undefined;
        }
    }

    const username = await input({
        message: "MOFE username:",
        validate: (value) => value.trim().length > 0 || "Username cannot be empty.",
    });
    const accountPassword = await password({
        message: "MOFE password:",
        mask: "*",
        validate: (value) => value.length > 0 || "Password cannot be empty.",
    });

    const name = username.trim();
    let tokens: MofeTokens;
    try {
        tokens = await withSpinner({ text: "Logging in to MOFE…", stream: process.stderr }, () =>
            new MofeClient().login(name, accountPassword),
        );
    } catch (error) {
        throw describeMofeLoginError(error);
    }

    await replaceAuth("mofe", {
        accessToken: tokens.accessToken,
        client: tokens.client,
        uid: tokens.uid,
        expiry: String(tokens.expiry),
        username: name,
    });

    return { username: name };
}

function describeMofeLoginError(error: unknown): unknown {
    if (error instanceof MofeApiError) {
        if (error.status === 401) {
            return new Error("MOFE username or password is incorrect.", { cause: error });
        }
        if (error.status === 425 || error.status === 429) {
            return new Error("MOFE is limiting login attempts. Wait a few minutes and try again.", {
                cause: error,
            });
        }
    }

    return error;
}
