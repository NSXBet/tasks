/**
 * The one request guard of `tk web` (tasks-htre). The server is a localhost
 * tool with no login, so the browser is the attacker's way in: any web page
 * can make the user's browser send requests to `localhost:<port>`. Two rules
 * close that, applied to every request before any route runs:
 *
 * 1. **Host** (all methods): the `Host` header must name loopback —
 *    `localhost`, `127.0.0.1` or `[::1]` — and its port, when it carries one,
 *    must be the port this server listens on. A server started with `--host`
 *    on a non-default address also answers to that address, and to nothing
 *    else (`hostAllowlist`): the name given, or — for a wildcard bind, which
 *    names no address — this machine's own interface addresses. DNS rebinding points an
 *    attacker's domain at 127.0.0.1 so their page becomes "same-origin" with
 *    this server; the browser still sends the attacker's domain as `Host`, so
 *    the request is refused here. The name is the lock; a missing port is
 *    tolerated because some non-browser clients leave it out (lune's
 *    `net.request`, which the Luau client runs on, sends a bare `localhost`).
 *
 * 2. **State changes** (every method except GET/HEAD) need all of:
 *    - `Content-Type: application/json`. A page can only send a cross-origin
 *      request without a CORS preflight when the content type is one of
 *      `text/plain`, `application/x-www-form-urlencoded` or
 *      `multipart/form-data` (forms, `fetch` no-cors, `sendBeacon`). JSON
 *      forces a preflight `OPTIONS`, which this server never approves (it is
 *      refused here too, and no response carries `Access-Control-Allow-*`),
 *      so the real request is never sent.
 *    - `Sec-Fetch-Site`, when present, is `same-origin` or `none`.
 *    - `Origin`, when present, is this server's own origin (`http://<Host>`).
 *
 *    Non-browser clients (the CLI's `fetch`, curl, scripts) send neither
 *    `Sec-Fetch-Site` nor `Origin`; they pass on the content type alone. That
 *    does not reopen the hole: a browser cannot produce "JSON content type, no
 *    preflight" cross-origin, and it cannot strip `Origin` from a cross-origin
 *    POST — both headers are forbidden to page script. The two header checks
 *    are defence in depth on top of the content-type rule, not the only lock.
 *
 * GETs are not origin-checked: no response carries CORS headers, so another
 * origin can trigger a GET but never read it, and the one state-changing GET
 * (`?ws=` workspace links) has its own `Sec-Fetch-Site` rule in `workspaceLink`.
 *
 * A refusal is always a 403 with a JSON `{ error: { kind: "forbidden" } }` body.
 */
import { isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { isWildcardHost } from "@tasks/surface";

const HOST_HEADER = /^(\[[0-9a-f:.]+\]|[a-z0-9._-]+)(?::(\d{1,5}))?$/;
const LOOPBACK_NAMES: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Decides whether the name in a `Host` header (lower-case, no port, IPv6 in brackets) is this server. */
export type HostAllowlist = (name: string) => boolean;

/** The default: loopback names only. */
export const loopbackOnly: HostAllowlist = (name) => LOOPBACK_NAMES.has(name);

const bracketed = (address: string): string => (isIP(address) === 6 ? `[${address}]` : address);

/** This machine's interface addresses as `Host` names: IPv4 always, IPv6 too for a `::` bind (zone ids dropped). */
const interfaceNames = (ipv6: boolean): ReadonlySet<string> => {
  const names = new Set<string>();
  for (const list of Object.values(networkInterfaces())) {
    for (const entry of list ?? []) {
      if (entry.family === "IPv4") names.add(entry.address);
      else if (ipv6) names.add(`[${entry.address.split("%", 1)[0]!.toLowerCase()}]`);
    }
  }
  return names;
};

/**
 * The `Host` names a server bound to `bindHost` answers to: loopback always,
 * plus only what the bind adds —
 * - the default `127.0.0.1` (or `::1`): nothing;
 * - a specific address or hostname: that one name;
 * - a wildcard (`0.0.0.0`, `::`): this machine's interface addresses, since
 *   nobody can address the wildcard itself. They are re-read when a name
 *   misses (at most once a second), so a new DHCP lease does not need a
 *   restart. A DNS name for the machine is not in the list — bind that name
 *   with `--host <name>` to serve it.
 * A rebinding attacker's own domain is in none of these, so the DNS-rebinding
 * lock holds for every bind.
 */
export const hostAllowlist = (bindHost: string): HostAllowlist => {
  const host = bindHost.toLowerCase();
  if (isWildcardHost(host)) {
    const ipv6 = host !== "0.0.0.0";
    let names = interfaceNames(ipv6);
    let readAt = Date.now();
    return (name) => {
      if (LOOPBACK_NAMES.has(name) || names.has(name)) return true;
      if (Date.now() - readAt < 1000) return false;
      names = interfaceNames(ipv6);
      readAt = Date.now();
      return names.has(name);
    };
  }
  const own = bracketed(host);
  return (name) => LOOPBACK_NAMES.has(name) || name === own;
};

const forbidden = (message: string): Response =>
  new Response(JSON.stringify({ error: { kind: "forbidden", message } }), {
    status: 403,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

/**
 * Returns the 403 to send, or null when the request may proceed to the routes.
 * `allowed` is the Host allowlist (loopback names unless the server was bound
 * elsewhere); `url` is where the refusal tells the caller to go.
 */
export const guardRequest = (request: Request, port: number, allowed: HostAllowlist = loopbackOnly, url = `http://localhost:${port}`): Response | null => {
  const host = (request.headers.get("host") ?? "").trim().toLowerCase();
  const match = HOST_HEADER.exec(host);
  if (match === null || !allowed(match[1]!) || (match[2] !== undefined && Number(match[2]) !== port)) {
    return forbidden(`host ${host === "" ? "(missing)" : JSON.stringify(host)} is not this tk web server — open it as ${url}`);
  }
  if (request.method === "GET" || request.method === "HEAD") return null;

  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin" && site !== "none") {
    return forbidden(`cross-site request refused (sec-fetch-site: ${site}) — tk web only accepts changes from its own pages`);
  }
  const origin = request.headers.get("origin");
  if (origin !== null && origin.toLowerCase() !== `http://${host}`) {
    return forbidden(`cross-origin request refused (origin: ${origin}) — tk web only accepts changes from its own pages`);
  }
  const type = (request.headers.get("content-type") ?? "").split(";", 1)[0]!.trim().toLowerCase();
  if (type !== "application/json") {
    return forbidden(`${request.method} needs content-type: application/json (got ${type === "" ? "none" : type})`);
  }
  return null;
};
