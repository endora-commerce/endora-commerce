import {
  FORM_LAYOUT_CHANGED_CHANNEL,
  type FormLayoutChangedMessage,
  type FormLayoutOverrideRow,
  type FormLayoutOverrideSource,
} from '@endora-commerce/contracts';
import { enterSystemScope, subscribeWhenReady, type HandshakeAwareSubscriber } from '@endora-commerce/platform/kernel';

/** How long the cache stands without an announcement: the bound on a lost subscription (FR-097). */
export const FORM_LAYOUT_CACHE_TTL_MS = 60_000;

/** The part of an ioredis connection the cache publishes with. */
export interface FormLayoutPublisher {
  publish(channel: string, message: string): Promise<unknown>;
}

/** The part of the shared ioredis subscriber the cache listens on; `Redis` satisfies it. */
export interface FormLayoutSubscriber extends HandshakeAwareSubscriber {
  on(event: 'message', listener: (channel: string, message: string) => void): unknown;
}

/**
 * The operator layer's in-process cache, and its provider of
 * `formLayoutOverrideSource` (`specs/193-admin-form-extensions/`
 * `contracts/operator-form-layout.md` §4, FR-097).
 *
 * `listAll` answers every stored row, read once per TTL. After a committed
 * `set`, `reset` or `rekey`, {@link announce} drops the local copy and then
 * publishes `{ formId }` on `b2b:form-layout:changed`; every process's
 * subscriber, this one's included, drops its copy, and the platform's form
 * registry bumps its effective-forms generation on the same message. This is
 * the write-then-announce shape of `SalesChannelAccessCache` (D-93). A lost
 * subscription leaves a presentation lag of at most the TTL, and nothing an
 * API enforces is read from here (FR-100).
 *
 * A fill that began before an invalidation and finished after it read the
 * table as it was: it is answered to its caller and not stored.
 */
export interface FormLayoutOverrideCacheOptions {
  /** The connection `b2b:form-layout:changed` is published on; absent, only this process drops its copy. */
  readonly publisher?: FormLayoutPublisher;
  readonly now?: () => number;
  readonly log?: { warn(object: Record<string, unknown>, message: string): void };
}

export class FormLayoutOverrideCache implements FormLayoutOverrideSource {
  #entry: { rows: readonly FormLayoutOverrideRow[]; at: number } | undefined;
  #generation = 0;
  #started = false;
  readonly #publisher: FormLayoutPublisher | undefined;
  readonly #now: () => number;
  readonly #log: FormLayoutOverrideCacheOptions['log'];

  constructor(
    private readonly load: () => Promise<readonly FormLayoutOverrideRow[]>,
    options: FormLayoutOverrideCacheOptions = {},
  ) {
    this.#publisher = options.publisher;
    this.#now = options.now ?? (() => Date.now());
    this.#log = options.log;
  }

  async listAll(): Promise<readonly FormLayoutOverrideRow[]> {
    const entry = this.#entry;
    if (entry !== undefined && this.#now() - entry.at < FORM_LAYOUT_CACHE_TTL_MS) return entry.rows;
    const generation = this.#generation;
    const rows = await this.load();
    if (generation === this.#generation) this.#entry = { rows, at: this.#now() };
    return rows;
  }

  /** Drop this process's copy. */
  invalidateLocal(): void {
    this.#generation += 1;
    this.#entry = undefined;
  }

  /**
   * After a commit: drop the local copy, then tell every process. The caller
   * awaits it, so the committed request answers once the announcement is
   * handed to Redis. With the platform's `maxRetriesPerRequest: null` a
   * `publish` on a lost connection is queued, not rejected, and the request
   * waits for the reconnection, as every other cache's announcement does; a
   * publish that does reject is logged with the form, and the other
   * processes catch up within the TTL.
   */
  async announce(formId: string): Promise<void> {
    this.invalidateLocal();
    if (this.#publisher === undefined) return;
    const message: FormLayoutChangedMessage = { formId };
    try {
      await this.#publisher.publish(FORM_LAYOUT_CHANGED_CHANNEL, JSON.stringify(message));
    } catch (error) {
      this.#log?.warn(
        { err: error, formId },
        '[custom_fields] could not announce b2b:form-layout:changed; other processes see the change within the cache TTL',
      );
    }
  }

  /** Listen on the shared subscriber. Idempotent. */
  async start(subscriber: FormLayoutSubscriber): Promise<void> {
    if (this.#started) return;
    this.#started = true;
    subscriber.on('message', (channel) => {
      if (channel !== FORM_LAYOUT_CHANGED_CHANNEL) return;
      // A pub/sub callback has no caller to inherit a scope from, so it opens
      // its own around the drop; nothing here reads a tenant-scoped row.
      void enterSystemScope('form layout changed', () => this.invalidateLocal(), { entryPoint: 'message' }).catch(() => {
        // Degraded: the TTL bounds this process's lag.
      });
    });
    await subscribeWhenReady(subscriber, FORM_LAYOUT_CHANGED_CHANNEL);
  }
}
