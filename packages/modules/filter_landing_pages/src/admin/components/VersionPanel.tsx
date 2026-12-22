import { useId, type ReactNode } from 'react';
import { Trash2 } from 'lucide-react';
import type { AdminZoneProps, FilterLandingPageMatchingProducts, FilterLandingPageWarning } from '@endora-commerce/contracts';
import { useDerivedKey } from '@endora-commerce/admin-kit/lib';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { Alert, AlertDescription, Button, FormField, Input, Textarea } from '@endora-commerce/admin-kit/ui';
import { AdminZone } from '@endora-commerce/admin-kit/zones';
import { LANDING_SLUG_MAX_LENGTH } from '@endora-commerce/contracts';
import type { VersionDraft } from '../lib/draft.js';
import { warningLabels } from '../lib/labels.js';

/**
 * One language version of a landing page (FR-004): its address, title, meta description and
 * heading, what the live check says of it — the resulting address, the approximate number of
 * matching products, the warnings — and its two content areas, which the
 * `filter_landing_page.content.editor` zone fills. The host keeps the documents; the zone only
 * reports edits.
 */

export type ContentSlot = 'intro' | 'footer';
type ZoneProps = AdminZoneProps<'filter_landing_page.content.editor'>;

export interface VersionPanelProps {
  readonly version: VersionDraft;
  /** Whether the version is new in this editing session: its address then follows its heading. */
  readonly isNew: boolean;
  /** The stored address, for a stored version. */
  readonly storedSlug: string | null;
  readonly storedPath: string | null;
  /** The address the current check answered, `undefined` while there is no current answer. */
  readonly checkedPath: string | null | undefined;
  readonly products: FilterLandingPageMatchingProducts | undefined;
  /** `true` when the check answered that no count is possible (the category is unavailable). */
  readonly productsUnavailable: boolean;
  readonly warnings: readonly FilterLandingPageWarning[];
  readonly disabled: boolean;
  readonly canWrite: boolean;
  readonly canRemove: boolean;
  readonly errorOf: (field: 'slug' | 'title' | 'metaDescription' | 'heading' | 'languageCode' | 'introContent' | 'footerContent') => string | undefined;
  readonly onChange: (next: Partial<VersionDraft>) => void;
  readonly onRemove: () => void;
  /** The zone's props per slot, one stable object per seed; `null` when nothing fills the zone. */
  readonly zoneProps: Readonly<Record<ContentSlot, ZoneProps>> | null;
  /** The key that re-seeds the canvases: a reload of the stored page. */
  readonly seedKey: string;
}

export function VersionPanel(props: VersionPanelProps) {
  const { version, disabled, errorOf, onChange } = props;
  const t = useTranslation('filter_landing_pages');
  const slugKey = useDerivedKey({
    source: version.heading,
    value: version.slug,
    onChange: (slug) => onChange({ slug }),
    enabled: props.isNew && props.canWrite,
    maxLength: LANDING_SLUG_MAX_LENGTH,
  });
  const slugChanged = props.storedSlug !== null && props.storedPath !== null && version.slug.trim() !== props.storedSlug;
  const address = props.checkedPath !== undefined ? props.checkedPath : version.slug.trim() === props.storedSlug ? props.storedPath : null;

  return (
    <div className="space-y-6">
      {errorOf('languageCode') === undefined ? null : (
        <Alert variant="destructive">
          <AlertDescription>{errorOf('languageCode')}</AlertDescription>
        </Alert>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        <FormField label={t('form.field.heading')} required error={errorOf('heading')} hint={t('form.hint.heading')}>
          <Input value={version.heading} disabled={disabled} maxLength={255} onChange={(event) => onChange({ heading: event.target.value })} />
        </FormField>
        <FormField label={t('form.field.slug')} required error={errorOf('slug')} hint={t('form.hint.slug')}>
          <Input
            value={version.slug}
            disabled={disabled}
            spellCheck={false}
            maxLength={LANDING_SLUG_MAX_LENGTH}
            className="font-mono"
            onChange={props.isNew ? slugKey.onChange : (event) => onChange({ slug: event.target.value })}
            onBlur={props.isNew ? slugKey.onBlur : undefined}
          />
        </FormField>
        <FormField label={t('form.field.title')} required error={errorOf('title')} hint={t('form.hint.title')}>
          <Input value={version.title} disabled={disabled} maxLength={160} onChange={(event) => onChange({ title: event.target.value })} />
        </FormField>
        <FormField label={t('form.field.metaDescription')} error={errorOf('metaDescription')} hint={t('form.hint.metaDescription')}>
          <Textarea value={version.metaDescription} disabled={disabled} maxLength={400} rows={3} onChange={(event) => onChange({ metaDescription: event.target.value })} />
        </FormField>
      </div>

      <CheckSummary {...props} address={address} slugChanged={slugChanged} />

      {props.zoneProps === null ? (
        <Alert>
          <AlertDescription>{t('content.noEditor')}</AlertDescription>
        </Alert>
      ) : (
        <>
          <ContentArea slot="intro" error={errorOf('introContent')} zoneProps={props.zoneProps.intro} seedKey={props.seedKey} />
          <ContentArea slot="footer" error={errorOf('footerContent')} zoneProps={props.zoneProps.footer} seedKey={props.seedKey} />
        </>
      )}
      {props.zoneProps === null && (errorOf('introContent') ?? errorOf('footerContent')) !== undefined ? (
        <Alert variant="destructive">
          <AlertDescription>{errorOf('introContent') ?? errorOf('footerContent')}</AlertDescription>
        </Alert>
      ) : null}

      {props.canWrite ? (
        <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
          <Button type="button" variant="outline" size="sm" className="text-destructive hover:text-destructive" disabled={disabled || !props.canRemove} onClick={props.onRemove}>
            <Trash2 aria-hidden="true" /> {t('version.remove')}
          </Button>
          <span className="text-xs text-muted-foreground">{props.canRemove ? t('version.removeHint') : t('version.lastOne')}</span>
        </div>
      ) : null}
    </div>
  );
}

function CheckSummary(props: VersionPanelProps & { address: string | null; slugChanged: boolean }) {
  const t = useTranslation('filter_landing_pages');
  const { products } = props;
  return (
    <div className="space-y-2 rounded-md border border-border bg-muted/40 p-3 text-sm">
      <p className="flex flex-wrap items-baseline gap-x-2">
        <span className="text-muted-foreground">{t('version.address')}</span>
        {props.address === null ? <span className="text-muted-foreground">{t('version.addressPending')}</span> : <code className="break-all font-mono">{props.address}</code>}
      </p>
      {props.slugChanged ? <p>{t('version.slugChanged', { path: props.storedPath ?? '' })}</p> : null}
      {products === undefined ? (
        props.productsUnavailable ? <p className="text-muted-foreground">{t('check.productsUnavailable')}</p> : null
      ) : (
        <div>
          <p>{t('check.products', { count: products.count, categoryCount: products.categoryCount })}</p>
          <p className="text-xs text-muted-foreground">{t('check.productsApproximate')}</p>
        </div>
      )}
      {props.warnings.length === 0 ? null : (
        <ul className="space-y-1">
          {props.warnings.map((warning) => (
            <li key={warning.code} className="text-[var(--warn-soft-fg)]">
              {warning.code === 'LANDING_ADDRESS_SHADOWS_REDIRECT'
                ? t(warning.applies === 'always' ? 'warning.LANDING_ADDRESS_SHADOWS_REDIRECT.always' : 'warning.LANDING_ADDRESS_SHADOWS_REDIRECT')
                : warningLabels.label(t, warning.code)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ContentArea({ slot, error, zoneProps, seedKey }: { slot: ContentSlot; error: string | undefined; zoneProps: ZoneProps; seedKey: string }): ReactNode {
  const t = useTranslation('filter_landing_pages');
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="space-y-2">
      <h3 id={headingId} className="text-sm font-semibold">
        {t(slot === 'intro' ? 'content.intro' : 'content.footer')}
      </h3>
      <p className="text-xs text-muted-foreground">{t(slot === 'intro' ? 'content.intro.help' : 'content.footer.help')}</p>
      {error === undefined ? null : (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {/* Keyed on the seed: a language, an area or a reload mounts a fresh canvas; an edit never does. */}
      <div key={`${seedKey}:${zoneProps.language}:${slot}`}>
        <AdminZone name="filter_landing_page.content.editor" props={zoneProps} />
      </div>
    </section>
  );
}
