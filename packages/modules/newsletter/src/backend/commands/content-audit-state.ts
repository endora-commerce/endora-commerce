import type { NewsletterAutomation } from '../entities/newsletter-automation.entity.js';
import type { NewsletterCampaign } from '../entities/newsletter-campaign.entity.js';
import type { NewsletterCustomField } from '../entities/newsletter-custom-field.entity.js';
import type { NewsletterEmailBlock } from '../entities/newsletter-email-block.entity.js';
import type { NewsletterTag } from '../entities/newsletter-tag.entity.js';

/**
 * What a tag, custom-field, e-mail block, campaign or automation Command may
 * record (issue #1395, `specs/conventions/audit-state.md` §1 and §6).
 *
 * These records are platform configuration (`@GlobalEntity`), so §5 would allow
 * values — but the audit log is read platform-wide, and the module keeps the
 * D-288 shape it was swept to in #1024: ids, codes, statuses, flags, counts,
 * versions, timestamps and the names of what changed. Never a name, label,
 * description, subject, step or content.
 */
export const NEWSLETTER_CONTENT_AUDIT_KEYS = [
  'code',
  'key',
  'type',
  'active',
  'isSystem',
  'status',
  'targetType',
  'targetTagIds',
  'triggerType',
  'triggerTagIds',
  'salesChannelId',
  'language',
  'audienceByChannel',
  'audienceByLanguage',
  'trackingEnabled',
  'reentryPolicy',
  'stepCount',
  'scheduledAt',
  'subscriberCount',
  'version',
  'changedFields',
] as const;

export type NewsletterContentAuditKey = (typeof NEWSLETTER_CONTENT_AUDIT_KEYS)[number];

/** Type aliases, not interfaces, so each is an audit state (`Record<string, unknown>`). */
export type TagSnapshot = { readonly code: string };

export type CustomFieldSnapshot = { readonly key: string; readonly type: string };

export type EmailBlockSnapshot = {
  readonly code: string;
  readonly active: boolean;
  readonly isSystem: boolean;
  readonly version: number;
};

export type CampaignSnapshot = {
  readonly status: string;
  readonly targetType: string;
  readonly targetTagIds: string[];
  readonly salesChannelId: string | null;
  readonly language: string;
  readonly audienceByChannel: boolean;
  readonly audienceByLanguage: boolean;
  readonly trackingEnabled: boolean;
  readonly scheduledAt: string | null;
  readonly version: number;
};

export type AutomationSnapshot = {
  readonly status: string;
  readonly triggerType: string;
  readonly triggerTagIds: string[];
  readonly salesChannelId: string | null;
  readonly language: string;
  readonly reentryPolicy: string;
  readonly stepCount: number;
  readonly version: number;
};

export function tagSnapshot(tag: NewsletterTag): TagSnapshot {
  return { code: tag.code };
}

export function customFieldSnapshot(field: NewsletterCustomField): CustomFieldSnapshot {
  return { key: field.key, type: field.type };
}

export function emailBlockSnapshot(block: NewsletterEmailBlock): EmailBlockSnapshot {
  return { code: block.code, active: block.active, isSystem: block.isSystem, version: block.version };
}

export function campaignSnapshot(campaign: NewsletterCampaign): CampaignSnapshot {
  return {
    status: campaign.status,
    targetType: campaign.targetType,
    targetTagIds: [...campaign.targetTagIds],
    salesChannelId: campaign.salesChannelId ?? null,
    language: campaign.language,
    audienceByChannel: campaign.audienceByChannel,
    audienceByLanguage: campaign.audienceByLanguage,
    trackingEnabled: campaign.trackingEnabled,
    scheduledAt: campaign.scheduledAt ? campaign.scheduledAt.toISOString() : null,
    version: campaign.version,
  };
}

export function automationSnapshot(automation: NewsletterAutomation): AutomationSnapshot {
  return {
    status: automation.status,
    triggerType: automation.triggerType,
    triggerTagIds: [...automation.triggerTagIds],
    salesChannelId: automation.salesChannelId ?? null,
    language: automation.language,
    reentryPolicy: automation.reentryPolicy,
    stepCount: automation.steps.length,
    version: automation.version,
  };
}

/**
 * Records which fields an update changed, comparing by value: JSON for the
 * structured ones (content, steps, tag-id lists), identity for the rest.
 */
export class ChangedFields {
  readonly #names = new Set<string>();

  note(name: string, before: unknown, after: unknown): void {
    if (!sameValue(before, after)) this.#names.add(name);
  }

  get sorted(): string[] {
    return [...this.#names].sort();
  }
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || a === undefined || b === undefined) return (a ?? null) === (b ?? null);
  if (typeof a === 'object' || typeof b === 'object') return JSON.stringify(a) === JSON.stringify(b);
  return false;
}
