/**
 * The middleware's in-process count of redirect rule hits
 * (`specs/213-url-redirects/contracts/storefront-map.md` §5; FR-035).
 *
 * One counter per runtime, in module scope. Every redirect or "gone" the middleware answers by a
 * rule adds one to that rule's count on the request's channel. **Counting only**: the flush to
 * `POST /api/v1/storefront/url-redirects/telemetry` — through `event.waitUntil`, at most every
 * 60 s, a failed batch dropped — arrives with the not-found log (Phase 10), so this file sends
 * nothing. Counts are operational telemetry, approximate by design: a process that stops loses
 * what it had not sent.
 *
 * Bounded, because the channel code is a request header and the rule ids are the map's: at most
 * {@link MAX_HIT_CHANNELS} channels and {@link MAX_HIT_RULES_PER_CHANNEL} rules per channel (the
 * telemetry route's per-flush bound). A hit on a rule past the bound is counted as dropped; one on
 * a channel past the bound is not kept.
 */

/** The telemetry route's bound on hit entries per flush. */
export const MAX_HIT_RULES_PER_CHANNEL = 2_000;

/** How many channels are counted at once (the bound the map reader holds too). */
export const MAX_HIT_CHANNELS = 256;

export interface RedirectHitBatch {
  /** The channel the hits were counted on, as the request named it; `undefined` = the default. */
  readonly channelCode: string | undefined;
  readonly hits: readonly { readonly ruleId: string; readonly count: number; readonly lastAt: string }[];
  /** Hits on rules past the per-channel bound. */
  readonly dropped: number;
}

export interface RedirectHitAggregator {
  record(channelCode: string | undefined, ruleId: string): void;
  /** Every channel's counts since the last drain, and nothing left behind. */
  drain(): RedirectHitBatch[];
}

interface ChannelHits {
  readonly channelCode: string | undefined;
  readonly rules: Map<string, { count: number; lastAt: number }>;
  dropped: number;
}

export function createRedirectHitAggregator(deps: { readonly now: () => number }): RedirectHitAggregator {
  let channels = new Map<string, ChannelHits>();
  const keyOf = (channelCode: string | undefined) => (channelCode === undefined ? 'default' : `code:${channelCode}`);

  return {
    record(channelCode, ruleId) {
      const key = keyOf(channelCode);
      let entry = channels.get(key);
      if (entry === undefined) {
        if (channels.size >= MAX_HIT_CHANNELS) return;
        entry = { channelCode, rules: new Map(), dropped: 0 };
        channels.set(key, entry);
      }
      const at = deps.now();
      const hit = entry.rules.get(ruleId);
      if (hit !== undefined) {
        hit.count += 1;
        hit.lastAt = at;
      } else if (entry.rules.size < MAX_HIT_RULES_PER_CHANNEL) {
        entry.rules.set(ruleId, { count: 1, lastAt: at });
      } else {
        entry.dropped += 1;
      }
    },
    drain() {
      const drained = channels;
      channels = new Map();
      return [...drained.values()].map((entry) => ({
        channelCode: entry.channelCode,
        hits: [...entry.rules].map(([ruleId, hit]) => ({ ruleId, count: hit.count, lastAt: new Date(hit.lastAt).toISOString() })),
        dropped: entry.dropped,
      }));
    },
  };
}

const counter = createRedirectHitAggregator({ now: () => Date.now() });

/** Count one answer of `ruleId` on `channelCode` in this runtime's counter. */
export function recordRedirectHit(channelCode: string | undefined, ruleId: string): void {
  counter.record(channelCode, ruleId);
}
