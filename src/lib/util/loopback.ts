/**
 * Whether the `Host` header names the loopback server.
 *
 * A page that resolves its own domain to 127.0.0.1 (DNS rebinding) sends its
 * own host here, so refusing every other value keeps the server off the public
 * internet even while it listens on loopback.
 */
export function isAllowedLoopbackHost(host: string | null, port: number): boolean {
    return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
}
