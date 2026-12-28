import type { Organization } from '../entities/organization.entity.js';
import type { RegistryPlSources } from './company-registry-port.js';
import { normalizeTaxId } from './tax-id.js';

/**
 * Issue #1878 — when a tax-ID lookup the registry did not answer is repeated.
 *
 * Constants rather than settings, as `limits.ts` has them: nobody has asked to
 * tune them, and a deployment that must can overlay this file (Principle XV).
 */

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

/** The wait before each automatic attempt, counted from the attempt before it. */
export const TAX_ID_RETRY_DELAYS_MS = [5 * MINUTE_MS, 30 * MINUTE_MS, 2 * HOUR_MS, 12 * HOUR_MS] as const;
export const TAX_ID_RETRY_MAX_ATTEMPTS = TAX_ID_RETRY_DELAYS_MS.length;
/** Nothing is scheduled later than this after the first unanswered lookup. */
export const TAX_ID_RETRY_GIVE_UP_AFTER_MS = 72 * HOUR_MS;
/** The wait when the registry says it is unavailable, which uses no attempt. */
export const TAX_ID_RETRY_UNAVAILABLE_DELAY_MS = 30 * MINUTE_MS;

/** How often due retries are looked for, and how many one run takes, one call at a time. */
export const TAX_ID_RETRY_SWEEP_EVERY_MS = 5 * MINUTE_MS;
export const TAX_ID_RETRY_BATCH = 20;
export const TAX_ID_RETRY_CALL_GAP_MS = 1000;
/** How long a worker keeps an Organization it took; past it, another may take it. */
export const TAX_ID_RETRY_LEASE_MS = 10 * MINUTE_MS;
/** VIES answers slowly for some countries (5.9 s measured for Germany, #1878). */
export const TAX_ID_RETRY_TIMEOUT_MS = 10_000;

export interface TaxIdRetryTarget {
  readonly provider: 'mf_pl' | 'vies';
  /** The registries' spelling: `EL` for Greece. */
  readonly country: string;
  /** Without the country prefix. */
  readonly number: string;
}

/**
 * The registry that can answer for this tax ID; `null` when none can. A Polish
 * number has none while the setting for Polish sources is `gus`: the operator
 * excluded the White List, and GUS does not say whether a company pays VAT.
 */
export function taxIdRetryTarget(
  taxId: string | null | undefined,
  country: string | null | undefined,
  plSources: RegistryPlSources | null,
): TaxIdRetryTarget | null {
  if (!taxId) return null;
  const normalized = normalizeTaxId({ taxId, country: country ?? '' });
  if (normalized.kind !== 'ok') return null;
  if (normalized.country === 'PL' && plSources === 'gus') return null;
  return {
    provider: normalized.country === 'PL' ? 'mf_pl' : 'vies',
    country: normalized.country,
    number: normalized.taxId,
  };
}

/**
 * When to look again after the attempt numbered `attempts` (0: the lookup that
 * started it) went unanswered; `null` when that was the last one.
 */
export function nextTaxIdRetryAt(attempts: number, since: Date, now: Date): Date | null {
  const delay = TAX_ID_RETRY_DELAYS_MS[attempts];
  return delay === undefined ? null : withinRetryLimit(new Date(now.getTime() + delay), since);
}

/** `at`, or `null` when that is past the limit counted from the first unanswered lookup. */
export function withinRetryLimit(at: Date, since: Date): Date | null {
  return at.getTime() > since.getTime() + TAX_ID_RETRY_GIVE_UP_AFTER_MS ? null : at;
}

type RetryState = Pick<Organization, 'taxIdRetryAt' | 'taxIdRetryAttempts' | 'taxIdRetrySince'>;

/** The lookup that was not answered, as far as repeating it goes. */
export interface UnansweredLookup {
  readonly errorKind: string | null;
  /** The setting for Polish sources; `null` when the caller has none to ask. */
  readonly plSources: RegistryPlSources | null;
}

/** Schedules the first automatic attempt after a lookup that was not answered; the caller flushes. */
export function startTaxIdRetry(
  org: RetryState & Pick<Organization, 'status' | 'taxId' | 'registeredAddress'>,
  lookup: UnansweredLookup,
  now: Date,
): void {
  const live = org.status === 'pending_verification' || org.status === 'active';
  // `provider_not_wired`: this composition has no client for the registry, so asking again cannot help.
  const askable =
    lookup.errorKind !== 'provider_not_wired' &&
    taxIdRetryTarget(org.taxId, org.registeredAddress?.country, lookup.plSources) !== null;
  if (!live || !askable) {
    clearTaxIdRetry(org);
    return;
  }
  org.taxIdRetryAt = nextTaxIdRetryAt(0, now, now);
  org.taxIdRetryAttempts = 0;
  org.taxIdRetrySince = now;
}

/**
 * Ends the automatic attempts: the registry answered, the tax ID is another one,
 * or an operator took the Organization over. An answer that is under way is then
 * not stored (`organization.tax_id_validation`). The caller flushes.
 */
export function clearTaxIdRetry(org: RetryState): void {
  org.taxIdRetryAt = null;
  org.taxIdRetryAttempts = 0;
  org.taxIdRetrySince = null;
}
