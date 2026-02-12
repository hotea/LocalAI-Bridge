import type { Context, Next } from 'hono';

const ALLOWED = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/**
 * Reject requests that do not originate from localhost.
 * Defence-in-depth alongside binding to 127.0.0.1.
 */
export async function localOnly(c: Context, next: Next): Promise<Response | void> {
  // Hono on node-server exposes the remote address via env
  const info = c.env?.incoming;
  const remoteAddr: string | undefined = info?.socket?.remoteAddress;

  if (remoteAddr && !ALLOWED.has(remoteAddr)) {
    return c.json(
      { error: { message: 'Forbidden: only local requests allowed', type: 'forbidden', code: 403 } },
      403,
    );
  }

  await next();
}
