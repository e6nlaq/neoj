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

/** The userscript source served by `neoj userscript install`. */
export { userscriptSource };
