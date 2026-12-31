import { confirm, password } from "@inquirer/prompts";
import {
    normalizeYukicoderCredential,
    YukicoderClient,
    type PollDeviceTokenOptions,
} from "@neoj/api/yukicoder";
import { consola } from "consola";
import * as v from "valibot";

import type { LoginSession } from "@/feature/platforms";
import { readAuth, replaceAuth } from "@/lib/auth";
import { loadConfig } from "@/lib/project/config";
import { openInBrowser } from "@/lib/util/browser";
import { createSpinner, withSpinner } from "@/lib/util/spinner";

const tokenAuthSchema = v.strictObject({
    method: v.literal("token"),
    token: v.pipe(v.string(), v.nonEmpty()),
    expiresAt: v.pipe(v.string(), v.isoTimestamp()),
});

const apiKeyAuthSchema = v.strictObject({
    method: v.literal("api-key"),
    apiKey: v.pipe(v.string(), v.nonEmpty()),
});

const yukicoderAuthSchema = v.variant("method", [tokenAuthSchema, apiKeyAuthSchema]);

export type YukicoderAuth = v.InferOutput<typeof yukicoderAuthSchema>;
export const yukicoderLoginMethods = ["token", "api-key"] as const;

export type YukicoderLoginMethod = (typeof yukicoderLoginMethods)[number];

export interface LoginToYukicoderOptions extends PollDeviceTokenOptions {
    method?: string;
    openUrl?: (url: string) => Promise<boolean>;
}

export function parseYukicoderLoginMethod(value: string | undefined): YukicoderLoginMethod {
    const method = value ?? "token";
    const parsed = yukicoderLoginMethods.find((candidate) => candidate === method);
    if (parsed !== undefined) {
        return parsed;
    }

    throw new Error(`Unsupported yukicoder login method: ${method}. Use "token" or "api-key".`);
}

export function getYukicoderAuth(auth: unknown): YukicoderAuth | undefined {
    if (auth === undefined) {
        return undefined;
    }

    const parsedAuth = v.safeParse(yukicoderAuthSchema, auth);
    if (!parsedAuth.success) {
        throw new Error("Saved yukicoder authentication data is invalid.", {
            cause: parsedAuth.issues,
        });
    }

    return parsedAuth.output;
}

/**
 * Read the saved API key for problem reads.
 *
 * Device tokens are submit-only, so only an `api-key` login is returned.
 * Malformed saved data is treated as no key so public problems stay available.
 */
export async function readYukicoderApiKey(): Promise<string | undefined> {
    const auth = await readAuth();
    try {
        const saved = getYukicoderAuth(auth.yukicoder);
        return saved?.method === "api-key" ? saved.apiKey : undefined;
    } catch {
        return undefined;
    }
}

function isYukicoderTokenExpired(auth: YukicoderAuth): boolean {
    return (
        auth.method === "token" &&
        Temporal.Instant.compare(Temporal.Instant.from(auth.expiresAt), Temporal.Now.instant()) <= 0
    );
}

export function hasYukicoderCredentials(auth: unknown): boolean {
    const parsedAuth = getYukicoderAuth(auth);
    return parsedAuth !== undefined && !isYukicoderTokenExpired(parsedAuth);
}

export async function isYukicoderLoggedIn(auth: unknown): Promise<boolean> {
    const parsedAuth = getYukicoderAuth(auth);
    if (parsedAuth === undefined || isYukicoderTokenExpired(parsedAuth)) {
        return false;
    }

    const credential = parsedAuth.method === "token" ? parsedAuth.token : parsedAuth.apiKey;
    return await withSpinner(
        { text: "Checking the yukicoder session…", stream: process.stderr },
        () => new YukicoderClient().checkCredential(credential),
    );
}

export async function loginToYukicoder(
    options: LoginToYukicoderOptions = {},
): Promise<LoginSession | undefined> {
    const method = parseYukicoderLoginMethod(options.method);
    const auth = await readAuth();
    const savedAuth = getYukicoderAuth(auth.yukicoder);
    if (savedAuth !== undefined && (await isYukicoderLoggedIn(savedAuth))) {
        const shouldContinue = await confirm({
            message: "Already logged in to yukicoder. Continue with a new login?",
            default: false,
        });
        if (!shouldContinue) {
            return undefined;
        }
    }

    const client = new YukicoderClient();
    if (method === "api-key") {
        const apiKey = await password({
            message: "Paste your yukicoder API key:",
            mask: "*",
            validate: (value) => value.trim().length > 0 || "API key cannot be empty.",
        });
        const credential = normalizeYukicoderCredential(apiKey);
        const user = await withSpinner(
            { text: "Checking the yukicoder API key…", stream: process.stderr },
            () => client.getAuthUser(credential),
        );
        if (user === undefined) {
            throw new Error("yukicoder API key is invalid.");
        }

        await replaceAuth("yukicoder", { method: "api-key", apiKey: credential });
        return { username: user.name };
    }

    const config = await loadConfig();
    const deviceCode = await client.requestDeviceCode("neoj");
    consola.info(`Open ${deviceCode.verificationUri} and enter this code: ${deviceCode.userCode}`);

    if (config.login.open_browser) {
        const opened = await (options.openUrl ?? openInBrowser)(deviceCode.verificationUriComplete);
        if (!opened) {
            consola.warn("Could not open the browser automatically. Open the URL above manually.");
        }
    }

    const waiting = createSpinner({
        text: "Waiting for authorization in the browser…",
        stream: process.stderr,
    });
    if (!waiting.enabled) {
        consola.info("Waiting for authorization in the browser...");
    }

    const token = await client
        .pollDeviceToken(deviceCode, { sleep: options.sleep, now: options.now })
        .finally(() => waiting.stop());
    await replaceAuth("yukicoder", {
        method: "token",
        token: token.accessToken,
        expiresAt: token.expiresAt.toString(),
    });

    return { username: await readYukicoderUsername(client, token.accessToken) };
}

/**
 * Read the display name after the token was issued. The login has already
 * succeeded, so a failed lookup only hides the name and must not undo it.
 */
async function readYukicoderUsername(
    client: YukicoderClient,
    accessToken: string,
): Promise<string | undefined> {
    try {
        return (await client.getAuthUser(accessToken))?.name;
    } catch {
        return undefined;
    }
}
