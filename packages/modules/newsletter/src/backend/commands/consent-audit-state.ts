import type { NewsletterConsentDefinition } from '../entities/newsletter-consent-definition.entity.js';

/**
 * What a consent-definition Command may record (`specs/196-newsletter-consents/`
 * `contracts/commands-and-audit.md` §1, `specs/conventions/audit-state.md` §6).
 *
 * A definition is platform configuration, so values are allowed in principle
 * (audit-state §5) — but its text is a document per language and FR-026 keeps
 * it out by size and by purpose: the entry names the languages that hold text,
 * and `changedFields` names `texts.<language>` for the ones that changed.
 */
export const NEWSLETTER_CONSENT_AUDIT_KEYS = [
  'code',
  'type',
  'required',
  'active',
  'position',
  'salesChannelIds',
  'languages',
  'reviewed',
  'changedFields',
] as const;

export type NewsletterConsentAuditKey = (typeof NEWSLETTER_CONSENT_AUDIT_KEYS)[number];

/** A type alias, not an interface, so it is an audit state (`Record<string, unknown>`). */
export type ConsentDefinitionSnapshot = {
  readonly code: string;
  readonly type: string;
  readonly required: boolean;
  readonly active: boolean;
  readonly position: number;
  readonly salesChannelIds: string[];
  readonly languages: string[];
  readonly reviewed: boolean;
};

/** The definition as an audit entry carries it: names, flags and ids, never text. */
export function consentDefinitionSnapshot(
  definition: NewsletterConsentDefinition,
  salesChannelIds: readonly string[],
): ConsentDefinitionSnapshot {
  return {
    code: definition.code,
    type: definition.type,
    required: definition.required,
    active: definition.active,
    position: definition.position,
    salesChannelIds: [...salesChannelIds].sort(),
    languages: Object.keys(definition.texts).sort(),
    reviewed: Boolean(definition.reviewedAt),
  };
}
