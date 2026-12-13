/**
 * Retry only the connection checks that happen after migrations.
 *
 * A container can finish migrations while the application pooler is still
 * becoming ready. The migration script has its own bounded policy, so this
 * helper deliberately does not wrap migration commands or transactions.
 */
export const STARTUP_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 15_000] as const;

const TRANSIENT_CODES = new Set([
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  '08001',
  '08006',
  '53300',
  '57P01',
  '57P02',
  '57P03',
  'P1001',
  'P1002',
  'P1017',
]);

export function isTransientStartupError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { code?: unknown; message?: unknown };
  if (typeof candidate.code === 'string' && TRANSIENT_CODES.has(candidate.code)) return true;
  return !candidate.code && (
    candidate.message === 'timeout expired' ||
    candidate.message === 'Connection terminated unexpectedly'
  );
}

export interface StartupRetryHooks {
  wait?: (milliseconds: number) => Promise<void>;
  warn?: (message: string) => void;
}

export async function withStartupRetries<T>(
  operation: () => Promise<T>,
  { wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)), warn = console.warn }: StartupRetryHooks = {},
): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      const delay = STARTUP_RETRY_DELAYS_MS[attempt];
      if (!isTransientStartupError(error) || delay === undefined) throw error;
      warn('Database unavailable during API readiness. Retrying in ' + delay / 1000 + 's (' + (attempt + 1) + '/' + STARTUP_RETRY_DELAYS_MS.length + ').');
      await wait(delay);
    }
  }
}
