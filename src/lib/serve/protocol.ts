/**
 * Wire constants for the persistent server that receives problems from the
 * browser userscript.
 */

/** The fixed loopback port the installed userscript sends downloads to. */
export const servePort = 38421;

/** The endpoint the userscript posts `{ url, html }` to. */
export const serveDownloadPath = "/v1/download";

/** The endpoint the userscript downloads an updated script from. */
export const serveUserscriptPath = "/v1/userscript.user.js";

/** The endpoint `neoj serve` uses to report the project it is serving. */
export const serveStatusPath = "/v1/status";

/** Marker in the status response that identifies a running `neoj serve`. */
export const serveServiceName = "neoj-serve";

/**
 * Origins whose problem pages may call `neoj serve`.
 *
 * Both AOJ origins and both MOFE hosts are listed because the supported URL
 * forms use each of them.
 */
export const serveOrigins: ReadonlySet<string> = new Set([
    "https://atcoder.jp",
    "https://codeforces.com",
    "https://yukicoder.me",
    "https://judge.u-aizu.ac.jp",
    "https://onlinejudge.u-aizu.ac.jp",
    "https://mofecoder.com",
    "https://www.mofecoder.com",
    "https://www.share-oj.net",
]);

export function isAllowedServeOrigin(origin: string | null): origin is string {
    return origin !== null && serveOrigins.has(origin);
}
