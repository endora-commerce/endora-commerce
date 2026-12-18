import type { ReactNode } from 'react';
import { Alert, AlertDescription } from '@endora-commerce/admin-kit/ui';
import { loadChannelLanguages, type ChannelLanguagesState, type ContentLanguageOffer } from '@endora-commerce/admin-kit/components';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { preferredContentLanguage } from '@endora-commerce/admin-kit/lib';

/**
 * The sales channels' languages for a content screen (category or product
 * content, #1507), read beside the document; never rejects — a list that
 * cannot be read is `failed`, and `offerContentLanguages` falls back on it.
 */
export function readChannelLanguages(): Promise<ChannelLanguagesState> {
  return loadChannelLanguages().then(
    (languages) => ({ languages, status: 'ready' as const }),
    () => ({ languages: [], status: 'failed' as const }),
  );
}

/**
 * The canonical tag a bare admin language keys content by, the two the admin
 * keyed names by before #2597. Names and content are matched by exact tag
 * first (the storefront's pick, the CSV export's `name_en` column), so a name
 * stored under a bare `pl` loses to `en-US` on a `pl-PL` channel.
 */
const CANONICAL_CONTENT_LANGUAGE: Readonly<Record<string, string>> = { en: 'en-US', pl: 'pl-PL' };

/**
 * The field a per-language form falls back on while the channels' languages are
 * unknown (#2597; review of #2718, decision B): a stored code of the admin's
 * language when there is one, so the strip does not add `de` beside a stored
 * `de-AT`; else the admin language's canonical tag (`en` → `en-US`,
 * `pl` → `pl-PL`); only then the admin language itself (`de`), which is never
 * narrowed to `en` / `pl`.
 *
 * The channels' default languages are not a rung here: the offer only falls
 * back while no channel has been read (loading, refused, or none active).
 */
export function contentLanguageFallback(stored: readonly string[], adminLanguage: string): string[] {
  const storedMatch = preferredContentLanguage(stored, adminLanguage);
  if (storedMatch !== null && primaryOf(storedMatch) === primaryOf(adminLanguage)) return [storedMatch];
  return [CANONICAL_CONTENT_LANGUAGE[adminLanguage.toLowerCase()] ?? adminLanguage];
}

function primaryOf(tag: string): string {
  return tag.split(/[-_]/, 1)[0]!.toLowerCase();
}

/** The languages a content screen's tab strip offers: the editable ones, then the flagged ones. */
export function offeredLanguages(offer: ContentLanguageOffer): string[] {
  return [...offer.editable, ...offer.outside];
}

/**
 * The line under a content screen's language strip: which tabs are outside
 * every channel (read-only), or why the strip does not follow the channels.
 * Nothing when there is nothing to say. The strip itself names codes only, so
 * the flag is said here in words, never by a colour on the tab (WCAG 1.4.1).
 */
export function ContentLanguageNotes({ offer }: { offer: ContentLanguageOffer }): ReactNode {
  const t = useTranslation('catalog');
  const degraded = offer.degraded === 'failed' || offer.degraded === 'noChannels' ? offer.degraded : null;
  if (offer.outside.length === 0 && degraded === null) return null;
  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      {degraded ? <p>{t(`contentLanguages.${degraded}`)}</p> : null}
      {offer.outside.length > 0 ? (
        <p>{t('contentLanguages.outside.list', { languages: offer.outside.join(', ') })}</p>
      ) : null}
    </div>
  );
}

/**
 * In place of the canvas for a language no channel offers: the stored document
 * stays in the envelope and is saved back unchanged, but it is not edited — the
 * zone has no read-only mode to show it in, and an editable canvas whose edits
 * were dropped would be worse than none.
 */
export function OutsideLanguageNotice({ language }: { language: string }): ReactNode {
  const t = useTranslation('catalog');
  return (
    <Alert>
      <AlertDescription>{t('contentLanguages.outside.notice', { language })}</AlertDescription>
    </Alert>
  );
}
