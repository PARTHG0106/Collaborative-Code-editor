import { describe, expect, it, vi } from 'vitest';
import { STARTUP_RETRY_DELAYS_MS, withStartupRetries } from './startupRetry.js';

describe('post-migration API readiness retries', () => {
  it('retries transient pool failures and succeeds within the bounded backoff', async () => {
    const operation = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error('connection reset'), { code: 'ECONNRESET' }))
      .mockRejectedValueOnce(Object.assign(new Error('Prisma cannot reach the database'), { code: 'P1001' }))
      .mockResolvedValue('ready');
    const wait = vi.fn(async (_milliseconds: number) => {});
    const warn = vi.fn();

    await expect(withStartupRetries(operation, { wait, warn })).resolves.toBe('ready');

    expect(operation).toHaveBeenCalledTimes(3);
    expect(wait.mock.calls).toEqual([[1_000], [2_000]]);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('connection reset');
  });

  it('does not retry invalid credentials or a missing database', async () => {
    for (const code of ['28P01', '3D000', 'P1003']) {
      const failure = Object.assign(new Error('connection configuration rejected'), { code });
      const operation = vi.fn().mockRejectedValue(failure);
      const wait = vi.fn(async (_milliseconds: number) => {});
      await expect(withStartupRetries(operation, { wait })).rejects.toBe(failure);
      expect(operation).toHaveBeenCalledTimes(1);
      expect(wait).not.toHaveBeenCalled();
    }
  });

  it('stops after the complete transient retry budget', async () => {
    const failure = Object.assign(new Error('connection refused'), { code: 'ECONNREFUSED' });
    const operation = vi.fn().mockRejectedValue(failure);
    const wait = vi.fn(async (_milliseconds: number) => {});

    await expect(withStartupRetries(operation, { wait })).rejects.toBe(failure);

    expect(operation).toHaveBeenCalledTimes(STARTUP_RETRY_DELAYS_MS.length + 1);
    expect(wait.mock.calls).toEqual(STARTUP_RETRY_DELAYS_MS.map(delay => [delay]));
  });
});
