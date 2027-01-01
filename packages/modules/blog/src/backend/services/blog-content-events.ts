import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { BLOG_CONTENT_CHANGED_EVENT, type BlogContentChangedEvent } from '@endora-commerce/contracts';
import type { EventBus } from '@endora-commerce/platform/events';

/**
 * `blog.content_changed.v1` (`specs/217-sitemap-index/contracts/sitemap-sources.md` §3): what the
 * blog's writes report once they committed. `null` = every channel.
 */
export type BlogContentChanged = (salesChannelIds: readonly string[] | null) => Promise<void>;

/**
 * Publishes the event once the surrounding scope completed (at once outside one), and waits for its
 * handlers, as `cms` does for its own content event. The bus is read per call.
 */
export function createBlogContentChanged(bus: () => Pick<EventBus, 'afterScope' | 'run' | 'emit'>): BlogContentChanged {
  return async (salesChannelIds) => {
    const events = bus();
    await events.afterScope(() =>
      events.run(async () => {
        const payload: BlogContentChangedEvent = {
          eventId: randomUUID(),
          occurredAt: new Date().toISOString(),
          salesChannelIds: salesChannelIds === null ? null : [...salesChannelIds],
        };
        events.emit(BLOG_CONTENT_CHANGED_EVENT, payload);
      }),
    );
  };
}

/**
 * Runs `write` in one transaction and, once it committed, reports the channels the written entities
 * were assigned to before or after it. A failed write reports nothing.
 */
export async function writeAndReport<T>(
  em: EntityManager,
  input: {
    readonly channelsOf: (tx: EntityManager) => Promise<readonly string[]>;
    readonly changed?: BlogContentChanged | undefined;
  },
  write: (tx: EntityManager) => Promise<T>,
): Promise<T> {
  const channels = new Set<string>();
  const result = await em.transactional(async (tx) => {
    for (const id of await input.channelsOf(tx)) channels.add(id);
    const out = await write(tx);
    for (const id of await input.channelsOf(tx)) channels.add(id);
    return out;
  });
  await input.changed?.([...channels].sort());
  return result;
}
