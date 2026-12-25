import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  type InlineRichText,
  type LanguageReadPort,
  type NewsletterConsentRequiredDetails,
  type NewsletterConsentType,
  type PublicNewsletterConsent,
} from '@endora-commerce/contracts';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import { HttpError } from '@endora-commerce/platform/http';
import { NewsletterConsentDefinition } from '../entities/newsletter-consent-definition.entity.js';
import { withPrivacyPolicyLink } from './privacy-policy-link.js';

/** The membership bridge's entity type for a consent definition. */
export const NEWSLETTER_CONSENT_MEMBER_TYPE = 'newsletter-consent-definition' as const;

/** One consent as it is shown: the text in the language it is shown in. */
export interface RenderedConsent {
  readonly code: string;
  readonly type: NewsletterConsentType;
  readonly required: boolean;
  readonly position: number;
  readonly text: InlineRichText;
  readonly language: string;
}

/** What a granted consent's record snapshots. */
export interface ConsentGrant {
  readonly code: string;
  readonly type: NewsletterConsentType;
  readonly text: InlineRichText;
  readonly language: string;
}

export interface ConsentSubmission {
  /** Always concrete: the caller resolves the explicit channel, else the system default (FR-003). */
  readonly channelId: string;
  /** The page language; the platform default when absent or untranslated. */
  readonly language: string | undefined;
  /** As the client sent them: de-duplicated and filtered here (FR-009). */
  readonly codes: readonly string[];
  /** False for an operator-created subscriber: the operator attests (FR-023). */
  readonly enforce: boolean;
}

export interface NewsletterConsentCatalogDeps {
  readonly emFactory: () => EntityManager;
  readonly membership: Pick<SalesChannelMembershipPort, 'filterEntityIdsAvailableInChannel'>;
  readonly languages: Pick<LanguageReadPort, 'getDefault'>;
  /** The channel's privacy policy address; `null` where it has none. */
  readonly privacyPolicyUrl: (channelId: string) => Promise<string | null>;
}

/**
 * Which consents apply to a request, how their text is shown, and what a
 * submission gave or left out (`specs/196-newsletter-consents/` research R-6).
 *
 * The public read and the subscribe path both go through {@link render}, so the
 * text a record snapshots is the text the person was shown. Channel narrowing
 * is the platform's `filterEntityIdsAvailableInChannel` and nothing else: the
 * bridge is registered `emptyMeansEveryChannel`, so an unbound definition is in
 * every channel and a bound one in its channels only (Principle XII).
 */
export class NewsletterConsentCatalog {
  constructor(private readonly deps: NewsletterConsentCatalogDeps) {}

  /** Active definitions offered in `channelId`, by position then code. */
  async applicable(channelId: string): Promise<NewsletterConsentDefinition[]> {
    const active = await this.deps.emFactory().find(NewsletterConsentDefinition, { active: true });
    if (active.length === 0) return [];
    const offered = new Set(
      await this.deps.membership.filterEntityIdsAvailableInChannel(
        channelId,
        NEWSLETTER_CONSENT_MEMBER_TYPE,
        active.map((definition) => definition.id),
      ),
    );
    return active
      .filter((definition) => offered.has(definition.id))
      .sort((a, b) => a.position - b.position || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
  }

  /**
   * Each definition's text in `requestedLanguage` when it has one, else in the
   * platform default language, else in `en-US`, with the language actually used.
   * A text nobody has reviewed yet links to the privacy policy of `channelId`.
   */
  async render(
    definitions: readonly NewsletterConsentDefinition[],
    requestedLanguage: string | undefined,
    channelId: string,
  ): Promise<RenderedConsent[]> {
    if (definitions.length === 0) return [];
    const defaultLanguage = (await this.deps.languages.getDefault())?.code ?? null;
    const policyUrl = definitions.some((definition) => !definition.reviewedAt) ? await this.deps.privacyPolicyUrl(channelId) : null;
    return definitions.map((definition) => {
      const language = pickLanguage(definition.texts, requestedLanguage, defaultLanguage);
      return {
        code: definition.code,
        type: definition.type,
        required: definition.required,
        position: definition.position,
        text: definition.reviewedAt ? definition.texts[language]! : withPrivacyPolicyLink(definition.texts[language]!, policyUrl),
        language,
      };
    });
  }

  /** `GET /api/v1/newsletter/consents` — exactly the FR-004 members. */
  async publicList(channelId: string, language: string | undefined): Promise<PublicNewsletterConsent[]> {
    const rendered = await this.render(await this.applicable(channelId), language, channelId);
    return rendered.map(({ code, type, required, position, text, language: shownIn }) => ({
      code,
      type,
      required,
      position,
      text,
      language: shownIn,
    }));
  }

  /**
   * The given applicable codes as grants, and — when enforcing — every
   * required applicable code that was not given, in definition order.
   */
  async resolveSubmission(
    submission: ConsentSubmission,
  ): Promise<{ missing: string[]; grants: ConsentGrant[] }> {
    const applicable = await this.applicable(submission.channelId);
    const given = new Set(submission.codes);
    const missing = submission.enforce
      ? applicable.filter((definition) => definition.required && !given.has(definition.code)).map((d) => d.code)
      : [];
    const granted = applicable.filter((definition) => given.has(definition.code));
    const rendered = await this.render(granted, submission.language, submission.channelId);
    return {
      missing,
      grants: rendered.map(({ code, type, text, language }) => ({ code, type, text, language })),
    };
  }
}

/**
 * The refusal of a submission that left a required consent out (FR-008):
 * `422 NEWSLETTER_CONSENT_REQUIRED`, naming every missing code in definition
 * order. Thrown before any write, so a refused submission creates and changes
 * nothing. `details.missingConsentCodes`, never `details.code`, which the
 * envelope reads as a refusal token.
 */
export function assertConsentsGiven(missing: readonly string[]): void {
  if (missing.length === 0) return;
  const details: NewsletterConsentRequiredDetails = { missingConsentCodes: [...missing] };
  throw new HttpError(422, ERROR_CODES.NEWSLETTER_CONSENT_REQUIRED, 'Tick every required consent to subscribe.', details);
}

/** The language answered when neither the requested nor the default one has text. */
const FALLBACK_LANGUAGE = 'en-US';

function pickLanguage(
  texts: Readonly<Record<string, InlineRichText>>,
  requested: string | undefined,
  platformDefault: string | null,
): string {
  if (requested !== undefined && texts[requested] !== undefined) return requested;
  if (platformDefault !== null && texts[platformDefault] !== undefined) return platformDefault;
  // A definition always holds the default language's text when it is saved; a
  // default language changed since (or one the seed does not ship) is answered
  // in `en-US` when it is held, as the catalog's localisation fallback does,
  // and only then with the first language held.
  if (texts[FALLBACK_LANGUAGE] !== undefined) return FALLBACK_LANGUAGE;
  return Object.keys(texts).sort()[0]!;
}
