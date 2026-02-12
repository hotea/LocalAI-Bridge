import type { Context, Next } from 'hono';

/**
 * Log each request: method, path, status, and duration.
 */
export async function requestLogger(c: Context, next: Next): Promise<void> {
  const start = Date.now();
  await next();
  const ms = Date.now() - start;
  console.log(`[${c.req.method}] ${c.req.path} → ${c.res.status} (${ms}ms)`);
}
