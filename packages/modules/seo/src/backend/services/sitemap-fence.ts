import type { EntityManager } from '@mikro-orm/postgresql';

/**
 * The fence of a channel's sitemap (`specs/217-sitemap-index/data-model.md` § *Fencing*).
 *
 * The Redis lease says who *should* write; `sitemap_channel_state.build_token` decides who *can*.
 * Every write of a holder is conditional on its token in the same transaction, so a holder that lost
 * the channel while it was working — and does not know yet — changes nothing.
 */

/** This holder no longer has the channel: stop, write nothing, record nothing. */
export class SitemapLeaseLostError extends Error {
  override readonly name = 'SitemapLeaseLostError';
  constructor() {
    super('The sitemap channel is held by another builder.');
  }
}

export interface SitemapHolder {
  readonly channelId: string;
  readonly token: string;
  /** The database's `now()` when the token was taken, as text: a `Date` would drop its microseconds. */
  readonly passStart: string;
  /** Saves work; the token is what safety rests on. */
  readonly isLeaseLost: () => boolean;
}

/**
 * Take the token by compare-and-set. `null` when somebody else took it in between. Waits for a write
 * the previous holder has open, and every later write of that holder finds its token gone.
 */
export async function takeSitemapToken(em: EntityManager, channelId: string, token: string): Promise<string | null> {
  await em.execute(`insert into sitemap_channel_state (sales_channel_id) values (?) on conflict do nothing`, [channelId]);
  const [previous] = await em.execute<Array<{ build_token: string | null }>>(
    `select build_token from sitemap_channel_state where sales_channel_id = ?`,
    [channelId],
  );
  const taken = await em.execute<Array<{ started: string }>>(
    `update sitemap_channel_state set build_token = ?, pass_started_at = now(), updated_at = now()
      where sales_channel_id = ? and build_token is not distinct from ?::uuid returning now()::text as started`,
    [token, channelId, previous?.build_token ?? null],
  );
  return taken[0]?.started ?? null;
}

/** Run a holder's write. Rolls back with {@link SitemapLeaseLostError} when the token is not its own. */
export async function fencedWrite<T>(em: EntityManager, holder: SitemapHolder, write: (tx: EntityManager) => Promise<T>): Promise<T> {
  if (holder.isLeaseLost()) throw new SitemapLeaseLostError();
  return em.transactional(async (tx) => {
    const held = await tx.execute<unknown[]>(
      `select 1 from sitemap_channel_state where sales_channel_id = ? and build_token = ? for share`,
      [holder.channelId, holder.token],
    );
    if (held.length === 0) throw new SitemapLeaseLostError();
    return write(tx);
  });
}

/** Update the channel's own state row, and answer it. `set` is this module's own SQL, never input. */
export async function fencedStateUpdate<T>(
  em: EntityManager,
  holder: SitemapHolder,
  set: string,
  params: readonly unknown[] = [],
): Promise<T> {
  if (holder.isLeaseLost()) throw new SitemapLeaseLostError();
  const rows = await em.execute<T[]>(
    `update sitemap_channel_state set ${set}, updated_at = now() where sales_channel_id = ? and build_token = ? returning *`,
    [...params, holder.channelId, holder.token],
  );
  if (rows.length === 0) throw new SitemapLeaseLostError();
  return rows[0]!;
}
