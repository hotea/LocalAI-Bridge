import type { ErrorHandler } from 'hono';

/**
 * Hono onError handler — returns an OpenAI-compatible error response.
 */
export const errorHandler: ErrorHandler = (err, c) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error('[error]', message);

  return c.json(
    {
      error: {
        message,
        type: 'internal_error',
        code: 500,
      },
    },
    500,
  );
};
