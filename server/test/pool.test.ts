import { afterEach, describe, expect, it, vi } from 'vitest';
import type pg from 'pg';

describe('database pool lifecycle', () => {
  let pool: pg.Pool | undefined;

  afterEach(async () => {
    await pool?.end();
    pool = undefined;
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('registers idle-client cleanup with a short timeout on Vercel', async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://localhost/pool_test');
    vi.stubEnv('VERCEL', '1');
    ({ pool } = await import('../src/db/pool.js'));

    expect(pool.options.max).toBe(3);
    expect(pool.options.idleTimeoutMillis).toBe(5_000);
    // The real @vercel/functions helper listens for clients returning to the pool.
    expect(pool.listenerCount('release')).toBe(1);
    expect(pool.totalCount).toBe(0);
  });

  it('preserves the local pool size and default idle timeout', async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://localhost/pool_test');
    vi.stubEnv('VERCEL', '');
    ({ pool } = await import('../src/db/pool.js'));

    expect(pool.options.max).toBe(10);
    expect(pool.options.idleTimeoutMillis).toBe(10_000);
    expect(pool.listenerCount('release')).toBe(0);
  });
});
