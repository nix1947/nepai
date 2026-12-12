import type express from 'express';
import zlib from 'zlib';

export interface SerializedResponseEntry {
  jsonBuffer: Buffer;
  gzipBuffer: Buffer;
  expiresAt: number;
}

export function serializeResponseEntry(payload: unknown, ttlMs: number): SerializedResponseEntry {
  const jsonBuffer = Buffer.from(JSON.stringify(payload), 'utf8');
  const gzipBuffer =
    jsonBuffer.length >= 512 ? zlib.gzipSync(jsonBuffer, { level: 3 }) : jsonBuffer;
  return {
    jsonBuffer,
    gzipBuffer,
    expiresAt: Date.now() + ttlMs,
  };
}

export function sendSerializedEntry(
  req: express.Request,
  res: express.Response,
  entry: SerializedResponseEntry
): void {
  const acceptEncoding = String(req.headers['accept-encoding'] || '').toLowerCase();
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Vary', 'Accept-Encoding');

  if (entry.gzipBuffer !== entry.jsonBuffer && acceptEncoding.includes('gzip')) {
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Content-Length', String(entry.gzipBuffer.length));
    res.send(entry.gzipBuffer);
    return;
  }

  res.setHeader('Content-Length', String(entry.jsonBuffer.length));
  res.send(entry.jsonBuffer);
}

/**
 * Lightweight bounded LRU cache storing pre-serialized + pre-gzipped JSON buffers
 * so repeated API reads (even 750 KB - 1.5 MB payloads) respond in ~0.2-1 ms.
 */
export class SerializedResponseCache {
  private readonly map = new Map<string, SerializedResponseEntry>();
  private readonly maxEntries: number;

  constructor(maxEntries = 32) {
    this.maxEntries = Math.max(4, maxEntries);
  }

  public get(key: string): SerializedResponseEntry | null {
    const hit = this.map.get(key);
    if (!hit) return null;
    if (hit.expiresAt <= Date.now()) {
      this.map.delete(key);
      return null;
    }
    // Refresh LRU order
    this.map.delete(key);
    this.map.set(key, hit);
    return hit;
  }

  public set(key: string, payload: unknown, ttlMs: number): SerializedResponseEntry {
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey !== undefined) this.map.delete(oldestKey);
    }
    const entry = serializeResponseEntry(payload, ttlMs);
    this.map.set(key, entry);
    return entry;
  }

  public clear(): void {
    this.map.clear();
  }
}

/**
 * Express middleware compressing dynamic JSON responses >= 1 KB when the client accepts gzip
 * and no Content-Encoding is already set. Skips SSE streams cleanly.
 */
export function apiGzipMiddleware(): express.RequestHandler {
  return (req, res, next) => {
    if (!req.path.startsWith('/api/')) {
      next();
      return;
    }
    const accept = String(req.headers['accept-encoding'] || '').toLowerCase();
    if (!accept.includes('gzip')) {
      next();
      return;
    }

    const origJson = res.json.bind(res);
    res.json = ((body: unknown) => {
      if (res.headersSent || res.getHeader('Content-Encoding')) {
        return origJson(body);
      }
      const ct = String(res.getHeader('Content-Type') || '');
      if (ct.includes('text/event-stream')) {
        return origJson(body);
      }
      const rawBuf = Buffer.from(JSON.stringify(body), 'utf8');
      if (rawBuf.length < 1024) {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Length', String(rawBuf.length));
        return res.send(rawBuf);
      }
      const gz = zlib.gzipSync(rawBuf, { level: 3 });
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.setHeader('Content-Length', String(gz.length));
      return res.send(gz);
    }) as express.Response['json'];

    next();
  };
}
