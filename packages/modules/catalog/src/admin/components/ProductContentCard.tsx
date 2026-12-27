import { useId, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { AdminProductContentLanguageStatus } from '@endora-commerce/contracts';
import { Badge, Button } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';

/**
 * Why a content card offers no **Edit content** link, or `null` when it does
 * (contracts/admin-surfaces.md §4).
 *
 * - `saveFirst` — the product is being created; there is nothing to attach
 *   content to yet (FR-026).
 * - `saveSetFirst` — the Details tab chose another attribute set than the one
 *   saved; the content screen judges membership against the saved set.
 * - `noEditor` — nothing contributes a Page Builder (the CMS is off, or the
 *   operator lacks its read code); the status stays visible (FR-050).
 * - `readOnly` — the attribute's admin access is read-only (issue #1336, feature
 *   175 FR-036): the summary stays, the content is not edited from the panel.
 */
export type ProductContentCardBlocker = 'saveFirst' | 'saveSetFirst' | 'noEditor' | 'readOnly' | null;

export interface ProductContentCardProps {
  productId: string | null | undefined;
  attributeKey: string;
  label: string;
  /**
   * The sales channels' languages, then any other stored one (#1507) — the
   * list the product content screen offers, so the two cannot disagree.
   */
  languages: readonly string[];
  /** The stored languages' summaries — never the documents (research R-3). */
  stored: readonly AdminProductContentLanguageStatus[];
  /** The language whose summary is shown first, when it is filled. */
  preferredLanguage: string;
  blocker: ProductContentCardBlocker;
}

/**
 * One Page Builder content attribute on the product's Attributes tab (feature
 * 172, FR-020): its label, a filled/empty chip per language, a one-line summary
 * of what is stored, and **Edit content**, which opens the product content
 * screen. Never an input and never an inline canvas — a document is edited on a
 * page of its own.
 */
export function ProductContentCard({
  productId,
  attributeKey,
  label,
  languages,
  stored,
  preferredLanguage,
  blocker,
}: ProductContentCardProps): ReactNode {
  const t = useTranslation('catalog');
  const blockerId = useId();
  const byLanguage = new Map(stored.map((status) => [status.language, status]));
  const shown = byLanguage.get(preferredLanguage) ?? stored[0];

  return (
    <section
      data-content-attribute={attributeKey}
      aria-label={label}
      aria-describedby={blocker ? blockerId : undefined}
      className="col-span-full rounded-md border p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-2">
          {/* Issue #1490 (UX audit CAT-11): the card is a field of the Attributes tab, captioned
              like the fields beside it, not an `h3` — the tab has no `h2` for it to sit under, so
              the heading skipped a level. The region keeps its name for landmark navigation. */}
          <p className="text-sm font-medium">
            {label} <span className="font-mono font-normal text-muted-foreground">({attributeKey})</span>
          </p>
          <ul className="flex flex-wrap gap-2" aria-label={t('productContent.card.languages')}>
            {languages.map((language) => (
              <li key={language}>
                <Badge variant={byLanguage.has(language) ? 'success' : 'outline'}>
                  {t(byLanguage.has(language) ? 'productContent.card.filled' : 'productContent.card.empty', {
                    language,
                  })}
                </Badge>
              </li>
            ))}
          </ul>
          <p className="text-sm text-muted-foreground">
            {shown
              ? t('productContent.card.summary', { blocks: shown.blocks, excerpt: shown.excerpt ?? '' })
              : t('productContent.card.emptySummary')}
          </p>
          {blocker ? <p id={blockerId} className="text-sm text-muted-foreground">{t(`productContent.card.${blocker}`)}</p> : null}
        </div>
        {blocker === null && productId ? (
          <Button asChild variant="outline" size="sm">
            <Link to={`/catalog/products/${productId}/content/${attributeKey}`}>{t('productContent.card.edit')}</Link>
          </Button>
        ) : null}
      </div>
    </section>
  );
}
