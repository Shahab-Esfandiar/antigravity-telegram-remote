import CDP, { type CdpClient } from 'chrome-remote-interface';

export class CdpUnreachableError extends Error {
  readonly port: number;

  constructor(port: number, cause?: unknown) {
    super(`⚠️ Antigravity CDP (port ${port}) is not reachable. Start Antigravity with Launch Antigravity + Bot.vbs.`);
    this.name = 'CdpUnreachableError';
    this.port = port;
    if (cause) this.cause = cause;
  }
}

interface CdpTarget {
  id: string;
  type: string;
  title?: string;
  url?: string;
  webSocketDebuggerUrl?: string;
}

const TARGET_CACHE_TTL_MS = 5_000;
const RETRYABLE_CDP_RE = /ECONNREFUSED|WebSocket|Target closed|ECONNRESET|closed|not open/i;

interface PooledConnection {
  wsUrl: string;
  client: CdpClient;
}

const targetCache = new Map<number, { at: number; targets: CdpTarget[] }>();
const pooledClients = new Map<number, PooledConnection>();
const connectingClients = new Map<number, Promise<PooledConnection>>();

function invalidatePort(port: number): void {
  targetCache.delete(port);
  const existing = pooledClients.get(port);
  if (existing) {
    pooledClients.delete(port);
    void existing.client.close().catch(() => undefined);
  }
}

/** Close all cached CDP WebSocket connections cleanly (call on shutdown). */
export async function closeCdpConnections(): Promise<void> {
  targetCache.clear();
  const entries = Array.from(pooledClients.values());
  pooledClients.clear();
  await Promise.all(entries.map((e) => e.client.close().catch(() => undefined)));
}

/** Resolve all non-devtools Antigravity page targets ordered with Antigravity windows first. */
export async function resolveAllAntigravityTargets(port: number, forceRefresh = false): Promise<CdpTarget[]> {
  if (!forceRefresh) {
    const cached = targetCache.get(port);
    if (cached && Date.now() - cached.at < TARGET_CACHE_TTL_MS) {
      return cached.targets;
    }
  }

  let targets: CdpTarget[];
  try {
    targets = (await CDP.List({ host: '127.0.0.1', port })) as CdpTarget[];
  } catch (err) {
    invalidatePort(port);
    throw new CdpUnreachableError(port, err);
  }

  const pages = targets.filter(
    (t) =>
      t.type === 'page' &&
      t.webSocketDebuggerUrl &&
      !/devtools/i.test(t.url ?? '') &&
      !/^(chrome-extension|data|about):/i.test(t.url ?? ''),
  );
  if (pages.length === 0) {
    invalidatePort(port);
    throw new CdpUnreachableError(port);
  }
  pages.sort((a, b) => {
    const aScore = /antigravity/i.test(a.title ?? '') ? 0 : 1;
    const bScore = /antigravity/i.test(b.title ?? '') ? 0 : 1;
    return aScore - bScore;
  });
  targetCache.set(port, { at: Date.now(), targets: pages });
  return pages;
}

/** Resolve the primary Antigravity 2.0 Standalone page target on 127.0.0.1:<port>. */
export async function resolvePrimaryTarget(port: number, forceRefresh = false): Promise<CdpTarget> {
  const targets = await resolveAllAntigravityTargets(port, forceRefresh);
  return targets[0];
}

async function getPrimaryClient(port: number, forceRefresh = false): Promise<CdpClient> {
  if (!forceRefresh) {
    const pooled = pooledClients.get(port);
    if (pooled) return pooled.client;
    const inflight = connectingClients.get(port);
    if (inflight) return (await inflight).client;
  } else {
    invalidatePort(port);
  }

  const connectPromise = (async (): Promise<PooledConnection> => {
    const target = await resolvePrimaryTarget(port, forceRefresh);
    const wsUrl = target.webSocketDebuggerUrl!;
    const client = await CDP({ host: '127.0.0.1', port, target: wsUrl });
    client.on?.('disconnect', () => {
      if (pooledClients.get(port)?.client === client) {
        pooledClients.delete(port);
        targetCache.delete(port);
      }
    });
    const entry: PooledConnection = { wsUrl, client };
    pooledClients.set(port, entry);
    return entry;
  })();

  connectingClients.set(port, connectPromise);
  try {
    return (await connectPromise).client;
  } catch (err) {
    if (err instanceof CdpUnreachableError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    if (RETRYABLE_CDP_RE.test(msg)) {
      throw new CdpUnreachableError(port, err);
    }
    throw err;
  } finally {
    if (connectingClients.get(port) === connectPromise) {
      connectingClients.delete(port);
    }
  }
}

export async function withCdpClient<T>(port: number, fn: (client: CdpClient) => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const client = await getPrimaryClient(port, attempt > 0);
    try {
      return await fn(client);
    } catch (err) {
      if (err instanceof CdpUnreachableError) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      if (RETRYABLE_CDP_RE.test(msg)) {
        invalidatePort(port);
        if (attempt === 0) continue;
        throw new CdpUnreachableError(port, err);
      }
      throw err;
    }
  }
  throw new CdpUnreachableError(port);
}

/** Evaluate a JS expression across all Antigravity targets until accept(val) returns true. */
export async function evalAcrossTargets<T>(
  port: number,
  expression: string,
  accept: (val: T) => boolean,
): Promise<T | null> {
  const targets = await resolveAllAntigravityTargets(port);
  if (targets.length === 1) {
    const val = await evalInAntigravity<T>(port, expression).catch(() => null);
    return val !== null && accept(val) ? val : null;
  }

  for (let i = 0; i < targets.length; i++) {
    const target = targets[i];
    if (i === 0) {
      try {
        const val = await evalInAntigravity<T>(port, expression);
        if (accept(val)) return val;
      } catch {
        // try next target
      }
      continue;
    }
    let client: CdpClient | undefined;
    try {
      client = await CDP({ host: '127.0.0.1', port, target: target.webSocketDebuggerUrl });
      const res = await client.Runtime.evaluate({
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (!res.exceptionDetails) {
        const val = res.result.value as T;
        if (accept(val)) return val;
      }
    } catch {
      // try next target
    } finally {
      if (client) await client.close().catch(() => undefined);
    }
  }
  return null;
}

/** Evaluate a JS expression (sync or async) inside the active Antigravity page. */
export async function evalInAntigravity<T>(port: number, expression: string): Promise<T> {
  return withCdpClient(port, async (client) => {
    const res = await client.Runtime.evaluate({
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      const desc = res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'CDP evaluation error';
      throw new Error(desc);
    }
    return res.result.value as T;
  });
}

export async function captureScreenshotPng(port: number): Promise<Buffer> {
  return withCdpClient(port, async (client) => {
    const { Page } = client;
    await Page.enable();
    const { data } = await Page.captureScreenshot({ format: 'png' });
    return Buffer.from(data, 'base64');
  });
}

export async function checkCdpVersion(port: number): Promise<{ ok: boolean; browser?: string }> {
  try {
    const info = (await CDP.Version({ host: '127.0.0.1', port })) as { Browser?: string };
    return { ok: true, browser: info.Browser };
  } catch {
    return { ok: false };
  }
}
