import net from 'node:net';
import {
  createSurface,
  listWorkspaces,
  MessageError,
  normalizeWebHost,
  recordWorkspace,
  rootFrom,
  type SurfaceStore,
  type TasksSurface,
} from '@tasks/surface';
import {
  dispatchRpc,
  PROTOCOL_VERSION,
  rpcResponse,
  type RpcRequest,
  type RpcResponse,
  type SurfaceLease,
} from '@tasks/rpc';
import { PortBusyError } from '@tasks/web';
import { cleanStaleSocket, daemonSocketPath, socketAlive } from './socket.js';
import { asWatchKinds, createEventsHost, eventsSubscribeError, type EventsSubscribeParams } from './events.js';
import { serveMcp } from './mcp.js';
import { createWebHost, type WebStartParams } from './web.js';

/** Rejected when a daemon is already listening on the global socket. */
export class DaemonStartError extends Error {
  constructor(message: string, readonly code: 'already_running') {
    super(message);
    this.name = 'DaemonStartError';
  }
}

export interface DaemonStatus {
  readonly pid: number;
  readonly socketPath: string;
  /** Resolved workspace roots currently holding open surfaces. */
  readonly roots: readonly string[];
  readonly connections: number;
  readonly eventSubscriptions: number;
  readonly idleMs: number;
  readonly uptimeMs: number;
}

export interface DaemonHandle {
  readonly socketPath: string;
  readonly pid: number;
  status(): DaemonStatus;
  stop(): Promise<void>;
  /** Resolves once the socket is closed and removed. */
  readonly stopped: Promise<void>;
}

export interface DaemonOptions {
  /** Idle exit delay in ms with zero connections; 0 disables idle exit. */
  readonly idleMs?: number;
}

const DEFAULT_IDLE_MS = 10 * 60 * 1000;

/**
 * The tkd socket server: one global daemon per user, hosting the RPC verb
 * table over ndjson frames for any tasks workspace. Clients name the workspace
 * (`root`) per request; the daemon caches one surface per root and serves it
 * to every consumer (CLI status/stop, `web.start` hosting, `events.subscribe`
 * watch loops). The daemon self-heals (stale socket cleanup, spawn-on-connect
 * from the client side) and idles out when nothing holds a connection.
 */
export const startDaemon = async (options: DaemonOptions = {}): Promise<DaemonHandle> => {
  const idleMs = options.idleMs ?? DEFAULT_IDLE_MS;
  const socketPath = daemonSocketPath();
  if (await socketAlive(socketPath)) {
    throw new DaemonStartError(`daemon already running on ${socketPath}`, 'already_running');
  }
  await cleanStaleSocket(socketPath);

  /** Open surfaces keyed by resolved workspace root; closed at shutdown. */
  const surfaces = new Map<string, TasksSurface>();
  /** In-flight openSurface promises so concurrent provide() calls share one open. */
  const opening = new Map<string, Promise<TasksSurface>>();

  const surfaceFor = async (root: string, options: { readonly record?: boolean } = {}): Promise<TasksSurface> => {
    // Only actual tasks workspaces (a `.tasks/` directory) get surfaces; the
    // store would otherwise happily open an empty one and mask the bad root.
    if ((await rootFrom(root)) !== root) {
      throw new MessageError(`not a tasks workspace: ${root}`);
    }
    if (options.record !== false) await recordWorkspace(root);
    const cached = surfaces.get(root);
    if (cached !== undefined) return cached;
    const pending = opening.get(root);
    if (pending !== undefined) return pending;
    const opened = createSurface({ root }).then((surface) => {
      opening.delete(root);
      surfaces.set(root, surface);
      return surface;
    });
    opening.set(root, opened);
    return opened;
  };

  /** Store resolver for the events host; failures restart the loop (surfaced as restart delays). */
  const storeFor = async (root: string): Promise<SurfaceStore> => (await surfaceFor(root)).store;

  const provide = async (root: string): Promise<SurfaceLease> => ({
    surface: await surfaceFor(root),
    dispose: async () => {},
  });

  /**
   * Fan-out provider: the same cached surfaces (opened lazily on first use, shared with rooted
   * calls, closed at shutdown) but without re-recording the registry entry on every read.
   */
  const provideForFanout = async (root: string): Promise<SurfaceLease> => ({
    surface: await surfaceFor(root, { record: false }),
    dispose: async () => {},
  });
  const dispatchOptions = { workspaces: async () => (await listWorkspaces()).map(({ key, path }) => ({ key, path })) };
  /** Rooted calls keep `provide`; a rootless fan-out verb opens each registered workspace through the non-recording provider. */
  const provideFor = (request: RpcRequest) => (request.root === undefined || request.root.trim() === '' ? provideForFanout : provide);

  const events = createEventsHost(storeFor);
  // A stopped web server (web.stop, /api/stop, failed probe) re-arms the idle check.
  const web = createWebHost(surfaceFor, () => idleCheck());

  const connections = new Set<net.Socket>();
  const { promise: stopped, resolve: resolveStopped } = Promise.withResolvers<void>();
  const startedAt = Date.now();
  let stopping = false;
  let idleTimer: NodeJS.Timeout | undefined;

  const idleCheck = (): void => {
    if (stopping || idleMs === 0) return;
    if (idleTimer !== undefined) clearTimeout(idleTimer);
    if (connections.size > 0 || events.count() > 0 || web.hosting()) return;
    idleTimer = setTimeout(() => {
      idleTimer = undefined;
      void shutdown();
    }, idleMs);
    idleTimer.unref?.();
  };

  const writeResponse = (socket: net.Socket, response: RpcResponse): void => {
    if (!socket.destroyed) socket.write(`${JSON.stringify(response)}\n`);
  };

  /** Default root per connection, set by the daemon-intercepted `transport.bind`; cleared on close. */
  const boundRoots = new Map<net.Socket, string>();

  const handleFrame = async (socket: net.Socket, line: string): Promise<void> => {
    let request: RpcRequest;
    try {
      request = JSON.parse(line) as RpcRequest;
    } catch {
      return;
    }
    if (request.method === 'web.start') {
      const params = (request.params ?? {}) as Partial<WebStartParams>;
      if (typeof params.root !== 'string' || params.root === '') {
        writeResponse(socket, { v: PROTOCOL_VERSION, ...(request.id === undefined ? {} : { id: request.id }), ok: false, error: { kind: 'param_invalid', message: 'web.start: root must be a non-empty workspace path' } });
        return;
      }
      // The bind address decides who can reach an unauthenticated server: a value that is not an address is refused, never guessed at.
      const host = params.host === undefined ? undefined : typeof params.host === 'string' ? normalizeWebHost(params.host) : null;
      if (host === null) {
        writeResponse(socket, { v: PROTOCOL_VERSION, ...(request.id === undefined ? {} : { id: request.id }), ok: false, error: { kind: 'param_invalid', message: 'web.start: host must be an IP address or hostname' } });
        return;
      }
      try {
        writeResponse(socket, { v: PROTOCOL_VERSION, ...(request.id === undefined ? {} : { id: request.id }), ok: true, value: await web.start({ root: params.root, ...(params.port === undefined ? {} : { port: params.port }), ...(host === undefined ? {} : { host }), ...(params.open === undefined ? {} : { open: params.open }) }) });
      } catch (error) {
        writeResponse(socket, {
          v: PROTOCOL_VERSION,
          ...(request.id === undefined ? {} : { id: request.id }),
          ok: false,
          error: { kind: error instanceof PortBusyError ? 'port_busy' : 'internal', message: error instanceof Error ? error.message : String(error) },
        });
      }
      return;
    }
    if (request.method === 'web.stop') {
      writeResponse(socket, { v: PROTOCOL_VERSION, ...(request.id === undefined ? {} : { id: request.id }), ok: true, value: { stopped: await web.stop() } });
      return;
    }
    if (request.method === 'web.status') {
      writeResponse(socket, { v: PROTOCOL_VERSION, ...(request.id === undefined ? {} : { id: request.id }), ok: true, value: web.status() });
      return;
    }
    if (request.method === 'events.subscribe') {
      const error = eventsSubscribeError(request.params);
      if (error !== null) {
        writeResponse(socket, { v: PROTOCOL_VERSION, ...(request.id === undefined ? {} : { id: request.id }), ok: false, error: { kind: 'param_invalid', message: error } });
        return;
      }
      const params = request.params as EventsSubscribeParams;
      const kinds = asWatchKinds(params.kinds);
      await events.subscribe(socket, { ...params, ...(kinds === undefined ? {} : { kinds }) });
      writeResponse(socket, { v: PROTOCOL_VERSION, ...(request.id === undefined ? {} : { id: request.id }), ok: true, value: { subscribed: params.subscription } });
      idleCheck();
      return;
    }
    if (request.method === 'events.unsubscribe') {
      const tag = (request.params as { subscription?: string } | undefined)?.subscription;
      events.unsubscribe(socket, typeof tag === 'string' ? tag : undefined);
      writeResponse(socket, { v: PROTOCOL_VERSION, ...(request.id === undefined ? {} : { id: request.id }), ok: true, value: {} });
      return;
    }
    if (request.method === 'transport.bind') {
      const root = (request.params as { root?: unknown } | undefined)?.root;
      if (typeof root !== 'string' || root.trim() === '') {
        writeResponse(socket, { v: PROTOCOL_VERSION, ...(request.id === undefined ? {} : { id: request.id }), ok: false, error: { kind: 'root_invalid', message: 'transport.bind: root must be a non-empty workspace path' } });
        return;
      }
      boundRoots.set(socket, root);
      writeResponse(socket, { v: PROTOCOL_VERSION, ...(request.id === undefined ? {} : { id: request.id }), ok: true, value: { root } });
      return;
    }
    if (request.method === 'daemon.ping') {
      writeResponse(socket, { v: PROTOCOL_VERSION, ...(request.id === undefined ? {} : { id: request.id }), ok: true, value: status() });
      return;
    }
    if (request.method === 'daemon.stop') {
      writeResponse(socket, { v: PROTOCOL_VERSION, ...(request.id === undefined ? {} : { id: request.id }), ok: true, value: {} });
      void shutdown();
      return;
    }
    const outcome = await dispatchRpc(request, provideFor(request), { actor: process.env['USER'] ?? 'unknown' }, dispatchOptions);
    writeResponse(socket, rpcResponse(request, outcome));
  };

  const server = net.createServer((socket) => {
    connections.add(socket);
    if (idleTimer !== undefined) {
      clearTimeout(idleTimer);
      idleTimer = undefined;
    }
    let buffer = '';
    const onData = (chunk: Buffer): void => {
      buffer += chunk.toString('utf8');
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        if (line !== '') {
          let jsonrpc = false;
          try {
            const parsed: unknown = JSON.parse(line);
            jsonrpc = typeof parsed === 'object' && parsed !== null && 'jsonrpc' in parsed;
          } catch {}
          if (jsonrpc) {
            // The first `jsonrpc` line fixes the connection to MCP for good (RPC lines before it,
            // such as the `transport.bind` establishment step, were served as RPC). Hand the socket
            // over with this line and anything buffered after it.
            socket.off('data', onData);
            serveMcp(socket, buffer, { root: () => boundRoots.get(socket), provide, fanout: { provide: provideForFanout, options: dispatchOptions }, ctx: { actor: process.env['USER'] ?? 'unknown' } });
            buffer = '';
            return;
          }
        }
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf('\n');
        if (line !== '') void handleFrame(socket, line);
      }
    };
    socket.on('data', onData);
    socket.on('close', () => {
      boundRoots.delete(socket);
      connections.delete(socket);
      events.drop(socket);
      idleCheck();
    });
    socket.on('error', () => {});
  });

  const { promise: alive, resolve: resolveAlive } = Promise.withResolvers<void>();
  server.listen(socketPath, () => resolveAlive());
  await alive;

  const shutdown = async (): Promise<void> => {
    if (stopping) return;
    stopping = true;
    if (idleTimer !== undefined) clearTimeout(idleTimer);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const socket of connections) socket.destroy();
    // Hosted web (if any) unregisters its own runtime row on close; event
    // subscriptions stop with the daemon. Every cached surface closes.
    events.stopAll();
    await web.stop();
    await Promise.allSettled([...surfaces.values()].map((surface) => surface.store.close()));
    await cleanStaleSocket(socketPath);
    resolveStopped();
  };

  const status = (): DaemonStatus => ({
    pid: process.pid,
    socketPath,
    roots: [...surfaces.keys()],
    connections: connections.size,
    eventSubscriptions: events.count(),
    idleMs,
    uptimeMs: Date.now() - startedAt,
  });

  return {
    socketPath,
    pid: process.pid,
    status,
    stop: async () => {
      await shutdown();
    },
    stopped,
  };
};
