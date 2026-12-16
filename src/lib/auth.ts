import { consola } from "consola";
import * as v from "valibot";

import {
    createEncryptedFileAuthStore,
    createOsAuthStore,
    encryptedAuthFileExists,
    type AuthStore,
} from "@/lib/auth-store";

export type { AuthStore, AuthStoreKind } from "@/lib/auth-store";

export type AuthCredentials = Record<string, string>;
export type AuthData = Record<string, AuthCredentials>;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

const authSchema = v.pipe(
    v.unknown(),
    v.check(isRecord, "Saved authentication data must be a JSON object."),
    v.record(v.string(), v.unknown()),
);
const authProviderSchema = v.pipe(
    v.unknown(),
    v.check(isRecord, "Provider authentication data must be a JSON object."),
    v.record(v.string(), v.unknown()),
);

let injectedStore: AuthStore | undefined;
let osStoreUnavailable = false;
let fallbackNoticeShown = false;

/**
 * Overrides the authentication store. Passing `undefined` falls back to the
 * default selection and also resets the OS-store failure state.
 */
export function setAuthStoreForTesting(store: AuthStore | undefined): void {
    injectedStore = store;
    osStoreUnavailable = false;
    fallbackNoticeShown = false;
}

async function selectDefaultStore(): Promise<AuthStore> {
    const mode = process.env.NEOJ_SECRETS_BACKEND;
    if (mode === "file") {
        return createEncryptedFileAuthStore();
    }
    if (mode === "os") {
        return createOsAuthStore();
    }
    if (mode === undefined || mode === "auto") {
        if (osStoreUnavailable || (await encryptedAuthFileExists())) {
            return createEncryptedFileAuthStore();
        }
        return createOsAuthStore();
    }
    throw new Error(
        `Invalid NEOJ_SECRETS_BACKEND value: "${mode}". Supported values are "auto", "os", and "file".`,
    );
}

async function resolveStore(exclude?: AuthStore): Promise<AuthStore> {
    const primary = injectedStore ?? (await selectDefaultStore());
    if (primary === exclude) {
        return createEncryptedFileAuthStore();
    }
    return primary;
}

function validateAuthData(data: unknown): AuthData {
    const authResult = v.safeParse(authSchema, data);
    if (!authResult.success) {
        throw new Error("Saved authentication data must be a JSON object.", {
            cause: authResult.issues,
        });
    }

    const auth: AuthData = {};
    for (const [provider, providerData] of Object.entries(authResult.output)) {
        const providerResult = v.safeParse(authProviderSchema, providerData);
        if (!providerResult.success) {
            throw new Error(`Saved authentication data for ${provider} must be a JSON object.`, {
                cause: providerResult.issues,
            });
        }
        const providerAuth: AuthCredentials = {};
        for (const [key, value] of Object.entries(providerResult.output)) {
            if (typeof value !== "string") {
                throw new Error(`Saved credential "${key}" for ${provider} must be a string.`);
            }
            providerAuth[key] = value;
        }
        auth[provider] = providerAuth;
    }
    return auth;
}

/**
 * Load the auth data, falling back to the encrypted file only when the OS
 * store cannot be read.
 *
 * Mutations are never replayed on another store: a failed delete or write in
 * Keychain/Credential Manager must surface instead of being hidden by a file
 * store that would leave the OS copy behind.
 */
async function loadAuthStore(): Promise<{ store: AuthStore; auth: AuthData }> {
    const primary = await resolveStore();
    try {
        return { store: primary, auth: validateAuthData(await primary.load()) };
    } catch (error) {
        if (primary.kind !== "os") {
            throw error;
        }
        osStoreUnavailable = true;
        if (!fallbackNoticeShown) {
            fallbackNoticeShown = true;
            consola.warn(
                "The OS credential store is unavailable. Falling back to an encrypted file in the neoj data directory.",
            );
        }
        const fallback = await resolveStore(primary);
        return { store: fallback, auth: validateAuthData(await fallback.load()) };
    }
}

export async function readAuth(): Promise<AuthData> {
    const { auth } = await loadAuthStore();
    return auth;
}

export async function saveAuth(
    provider: string,
    credentials: AuthCredentials,
    options: { replace?: boolean } = {},
): Promise<void> {
    const { store, auth } = await loadAuthStore();
    const previous = auth[provider] ?? {};
    const next: AuthCredentials = options.replace
        ? { ...credentials }
        : { ...previous, ...credentials };

    if (store.replaceProvider !== undefined) {
        await store.replaceProvider(provider, next);
        return;
    }

    for (const [key, value] of Object.entries(next)) {
        if (previous[key] !== value) {
            await store.set(provider, key, value);
        }
    }
    for (const key of Object.keys(previous)) {
        if (!(key in next)) {
            await store.remove(provider, key);
        }
    }
}

export async function replaceAuth(provider: string, credentials: AuthCredentials): Promise<void> {
    await saveAuth(provider, credentials, { replace: true });
}

export async function removeAuth(providers: readonly string[]): Promise<void> {
    const { store, auth } = await loadAuthStore();
    for (const provider of providers) {
        if (store.removeProvider !== undefined) {
            await store.removeProvider(provider);
            continue;
        }
        for (const key of Object.keys(auth[provider] ?? {})) {
            await store.remove(provider, key);
        }
    }
}

export async function clearAuth(): Promise<void> {
    const primary = await resolveStore();
    await primary.removeAll();
}
