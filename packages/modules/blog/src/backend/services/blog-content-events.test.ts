import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { BLOG_CONTENT_CHANGED_EVENT, blogContentChangedEventSchema } from '@endora-commerce/contracts';
import { createBlogContentChanged, writeAndReport } from './blog-content-events.js';

/**
 * `specs/217-sitemap-index/` T043 — `blog.content_changed.v1` leaves after the write committed, names
 * the channels the entity was assigned to before or after it, and does not leave when the write
 * failed. The write sites themselves are held by `backend/test/integration/blog/content-events.test.ts`.
 */

/** An entity manager whose transaction records when it committed, and whose channel reads answer in turn. */
function fakeEm(log: string[]) {
  const tx = { name: 'tx' } as unknown as EntityManager;
  const em = {
    async transactional<T>(fn: (tx: EntityManager) => Promise<T>): Promise<T> {
      log.push('begin');
      const result = await fn(tx);
      log.push('commit');
      return result;
    },
  } as unknown as EntityManager;
  return { em, tx };
}

describe('writeAndReport', () => {
  it('reports the channels before and after the write, once it committed', async () => {
    const log: string[] = [];
    const { em, tx } = fakeEm(log);
    const answers = [['b', 'a'], ['c', 'a']];
    const changed = vi.fn(async (ids: readonly string[] | null) => {
      log.push(`changed ${JSON.stringify(ids)}`);
    });
    const result = await writeAndReport(
      em,
      {
        channelsOf: async (seen) => {
          expect(seen).toBe(tx);
          return answers.shift()!;
        },
        changed,
      },
      async () => {
        log.push('write');
        return 42;
      },
    );
    expect(result).toBe(42);
    expect(log).toEqual(['begin', 'write', 'commit', 'changed ["a","b","c"]']);
  });

  it('reports nothing when the write fails', async () => {
    const log: string[] = [];
    const { em } = fakeEm(log);
    const changed = vi.fn(async () => undefined);
    await expect(
      writeAndReport(em, { channelsOf: async () => ['a'], changed }, async () => {
        throw new Error('version conflict');
      }),
    ).rejects.toThrow('version conflict');
    expect(changed).not.toHaveBeenCalled();
  });

  it('writes without reporting when nobody listens', async () => {
    const { em } = fakeEm([]);
    await expect(writeAndReport(em, { channelsOf: async () => ['a'] }, async () => 'done')).resolves.toBe('done');
  });
});

describe('createBlogContentChanged', () => {
  it('publishes the event once the surrounding scope completed, with its envelope', async () => {
    const deferred: Array<() => void | Promise<void>> = [];
    const emitted: Array<[string, unknown]> = [];
    const bus = {
      afterScope: (fn: () => void | Promise<void>) => {
        deferred.push(fn);
        return Promise.resolve();
      },
      run: async <T>(fn: () => Promise<T>) => fn(),
      emit: (name: string, payload: unknown) => {
        emitted.push([name, payload]);
      },
    };
    const changed = createBlogContentChanged(() => bus as never);

    await changed(['00000000-0000-4000-8000-000000000001']);
    await changed(null);
    expect(emitted).toEqual([]);
    for (const fn of deferred) await fn();

    expect(emitted.map(([name]) => name)).toEqual([BLOG_CONTENT_CHANGED_EVENT, BLOG_CONTENT_CHANGED_EVENT]);
    const [first, second] = emitted.map(([, payload]) => blogContentChangedEventSchema.parse(payload));
    expect(first!.salesChannelIds).toEqual(['00000000-0000-4000-8000-000000000001']);
    expect(second!.salesChannelIds).toBeNull();
    expect(first!.eventId).not.toBe(second!.eventId);
    expect(new Date(first!.occurredAt).toISOString()).toBe(first!.occurredAt);
  });
});
