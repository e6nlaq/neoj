import userscriptSource from "@/assets/userscript/neoj.user.js" with { type: "text" };

/**
 * How long to keep serving the userscript after the browser downloads it.
 *
 * The download is recorded when the request starts, so the manager may still be
 * reading the response. Stopping the server immediately truncates it.
 */
export const userscriptServeGraceMs = 3_000;

const versionPattern = /^\/\/ @version\s+(\S+)\s*$/mu;

/** The version the userscript declares in its metadata block. */
export function parseUserscriptVersion(source: string): string {
    const match = versionPattern.exec(source);
    if (match === null) {
        throw new Error("The userscript does not declare an @version.");
    }

    return match[1] as string;
}

/**
 * The version the userscript announces to the bridge server.
 *
 * The script ships with the CLI, so both carry the same version. The text
 * import lets Bun bundle the source into the npm package and the standalone
 * binary; `test/submit-bridge.test.ts` keeps the version in sync with
 * `package.json`.
 */
export const userscriptVersion = parseUserscriptVersion(userscriptSource);

/** Placeholder replaced with the saved token before serving the script. */
export const userscriptTokenPlaceholder = "__NEOJ_SERVE_TOKEN__";
const serveTokenPattern = /^[0-9a-f]{32}$/u;

/**
 * Fill the persistent-server token into the userscript source.
 *
 * The checked-in script keeps a placeholder so the token stays out of the
 * repository; every served copy carries the user's saved token.
 */
export function renderUserscriptSource(token: string): string {
    if (!serveTokenPattern.test(token)) {
        throw new Error("The neoj serve token must be 32 lowercase hexadecimal characters.");
    }
    const quotedPlaceholder = `"${userscriptTokenPlaceholder}"`;
    if (!userscriptSource.includes(quotedPlaceholder)) {
        throw new Error("The userscript does not declare the neoj serve token placeholder.");
    }

    return userscriptSource.replaceAll(quotedPlaceholder, `"${token}"`);
}

/** The checked-in userscript source, with the token placeholder left in place. */
export { userscriptSource };
