/**
 * The one request guard of `tk web` (tasks-htre). The server is a localhost
 * tool with no login, so the browser is the attacker's way in: any web page
 * can make the user's browser send requests to `localhost:<port>`. Two rules
 * close that, applied to every request before any route runs:
 *
 * 1. **Host** (all methods): the `Host` header must name loopback —
 *    `localhost`, `127.0.0.1` or `[::1]` — and its port, when it carries one,
 *    must be the port this server listens on. DNS rebinding points an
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

const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(?::(\d{1,5}))?$/;

const forbidden = (message: string): Response =>
  new Response(JSON.stringify({ error: { kind: "forbidden", message } }), {
    status: 403,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

/** Returns the 403 to send, or null when the request may proceed to the routes. */
export const guardRequest = (request: Request, port: number): Response | null => {
  const host = (request.headers.get("host") ?? "").trim().toLowerCase();
  const match = LOOPBACK_HOST.exec(host);
  if (match === null || (match[2] !== undefined && Number(match[2]) !== port)) {
    return forbidden(`host ${host === "" ? "(missing)" : JSON.stringify(host)} is not this tk web server — open it as http://localhost:${port}`);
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
