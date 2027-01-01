import type { SqlFragment } from '@endora-commerce/contracts';

/** How old an answer may be for a reader that said a recent one is enough. */
export const RECENT_ANSWER_MS = 60_000;

/**
 * The answers of a read over the whole stock, kept for a minute per visibility (issue #4013). The
 * home page asks for two such reads each time the panel is opened, and with tens of thousands of
 * products one takes about two seconds. Calls that arrive while the read runs share it; a read that
 * failed is not kept. `visible` is the caller's product predicate as SQL: two administrators share
 * an answer only when they may see the same products.
 */
export class RecentAnswers<T> {
  readonly #kept = new Map<string, { at: number; answer: Promise<T> }>();

  get(visible: SqlFragment, read: () => Promise<T>): Promise<T> {
    const now = Date.now();
    for (const [key, { at }] of this.#kept) if (now - at >= RECENT_ANSWER_MS) this.#kept.delete(key);
    const key = JSON.stringify([visible.sql, visible.params]);
    const kept = this.#kept.get(key);
    if (kept) return kept.answer;
    const one = { at: now, answer: read() };
    this.#kept.set(key, one);
    one.answer.catch(() => {
      if (this.#kept.get(key) === one) this.#kept.delete(key);
    });
    return one.answer;
  }
}
