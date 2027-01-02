import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it, vi } from 'vitest';
import { assertSlugAvailable } from './blog-slug-collision.js';

const CHANNEL = 'abcdef00-0000-4000-8000-00000000000a';

/** The advisory lock keys a check takes. */
async function lockKeys(channelId: string): Promise<unknown[]> {
  const execute = vi.fn(async (_sql: string, _params?: unknown[]): Promise<unknown[]> => []);
  await assertSlugAvailable({ execute } as unknown as EntityManager, { slug: 'news', salesChannelIds: [channelId], kind: 'post' });
  return execute.mock.calls.filter(([sql]) => sql.includes('pg_advisory_xact_lock')).map(([, params]) => params?.[0]);
}

describe('assertSlugAvailable', () => {
  it('takes one lock per channel and slug, whatever letter case the channel id is in', async () => {
    const stored = await lockKeys(CHANNEL);
    expect(stored).toHaveLength(1);
    expect(await lockKeys(CHANNEL.toUpperCase())).toEqual(stored);
  });
});
