import { useId, type ReactNode } from 'react';
import { AlertTriangle, ExternalLink, Info } from 'lucide-react';
import type { AdminZoneProps, FilterLandingPageMatchingProducts, FilterLandingPageWarning } from '@endora-commerce/contracts';
import { useDerivedKey } from '@endora-commerce/admin-kit/lib';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { Alert, AlertDescription, FormField, HelpTip, Input, TabPanel, Tabs, Textarea } from '@endora-commerce/admin-kit/ui';
import { AdminZone } from '@endora-commerce/admin-kit/zones';
import { LANDING_SLUG_MAX_LENGTH } from '@endora-commerce/contracts';
import type { VersionDraft } from '../lib/draft.js';
import { warningLabels } from '../lib/labels.js';

/**
 * One language version of a landing page (FR-004): its URL key, title, meta description and
 * heading, what the live check says of it — the resulting address, the approximate number of
 * matching products, the warnings, and which other languages need a look — and its two content
 * areas, which the `filter_landing_page.content.editor` zone fills one at a time. The host keeps
 * the documents; the zone only reports edits.
 */

export type ContentSlot = 'intro' | 'footer';
type ZoneProps = AdminZoneProps<'filter_landing_page.content.editor'>;
type VersionFieldName = 'slug' | 'title' | 'metaDescription' | 'heading' | 'languageCode' | 'introContent' | 'footerContent';

/**
 * What the content areas show: the canvas of one area at a time (T038 S7, Hick's Law); a sentence
 * for an operator who may not write (no canvas whose edits could not be saved, T038 B2); or a
 * sentence when nothing fills the zone.
 */
export type VersionContent =
  | { readonly kind: 'editor'; readonly slot: ContentSlot; readonly onSlotChange: (slot: ContentSlot) => void; readonly zoneProps: ZoneProps; readonly seedKey: string }
  | { readonly kind: 'readOnly' }
  | { readonly kind: 'none' };

export interface VersionPanelProps {
  readonly version: VersionDraft;
  /** Whether the version is new in this editing session: its URL key then follows its heading. */
  readonly isNew: boolean;
  /** The stored URL key, for a stored version. */
  readonly storedSlug: string | null;
  readonly storedPath: string | null;
  /** The channel's configured storefront origin, `null` where the admin does not know one. */
  readonly storefrontOrigin: string | null;
  /** The address the check answered, `undefined` while there is no answer on screen. */
  readonly checkedPath: string | null | undefined;
  /**
   * The answer on screen is for an earlier draft: kept until the next one arrives so nothing jumps,
   * marked busy and dimmed, never presented as the answer for what is typed now (T038 S2).
   */
  readonly checkStale: boolean;
  readonly products: FilterLandingPageMatchingProducts | undefined;
  /** `true` when the check answered that no count is possible (the category is unavailable). */
  readonly productsUnavailable: boolean;
  readonly warnings: readonly FilterLandingPageWarning[];
  /** Which other languages have refusals or warnings: below the fields, so nothing above them moves. */
  readonly otherLanguages: ReactNode;
  /** The operator may not write: the values are read-only, still legible and selectable. */
  readonly readOnly: boolean;
  /** A save is running. */
  readonly disabled: boolean;
  readonly canWrite: boolean;
  /** The id of the editor's form, which a single-line field joins so Enter saves; `undefined` when read-only. */
  readonly formId: string | undefined;
  readonly errorOf: (field: VersionFieldName) => string | undefined;
  readonly onChange: (next: Partial<VersionDraft>) => void;
  readonly content: VersionContent;
}

export function VersionPanel(props: VersionPanelProps) {
  const { version, disabled, readOnly, formId, errorOf, onChange } = props;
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
  const contentError = errorOf('introContent') ?? errorOf('footerContent');

  return (
    <div className="space-y-6">
      {errorOf('languageCode') === undefined ? null : (
        <Alert variant="destructive" live="polite">
          <AlertDescription>{errorOf('languageCode')}</AlertDescription>
        </Alert>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        <FormField label={t('form.field.heading')} required error={errorOf('heading')} hint={t('form.hint.heading')}>
          <Input value={version.heading} form={formId} readOnly={readOnly} disabled={disabled} maxLength={255} onChange={(event) => onChange({ heading: event.target.value })} />
        </FormField>
        <FormField label={t('form.field.slug')} required error={errorOf('slug')} hint={t('form.hint.slug')}>
          <Input
            value={version.slug}
            form={formId}
            readOnly={readOnly}
            disabled={disabled}
            spellCheck={false}
            maxLength={LANDING_SLUG_MAX_LENGTH}
            className="font-mono"
            onChange={props.isNew ? slugKey.onChange : (event) => onChange({ slug: event.target.value })}
            onBlur={props.isNew ? slugKey.onBlur : undefined}
          />
        </FormField>
        <FormField label={t('form.field.title')} required error={errorOf('title')} hint={t('form.hint.title')}>
          <Input value={version.title} form={formId} readOnly={readOnly} disabled={disabled} maxLength={160} onChange={(event) => onChange({ title: event.target.value })} />
        </FormField>
        <FormField label={t('form.field.metaDescription')} error={errorOf('metaDescription')} hint={t('form.hint.metaDescription')}>
          <Textarea value={version.metaDescription} readOnly={readOnly} disabled={disabled} maxLength={400} rows={3} onChange={(event) => onChange({ metaDescription: event.target.value })} />
        </FormField>
      </div>

      <CheckSummary {...props} address={address} slugChanged={slugChanged} />

      {props.content.kind === 'editor' ? (
        <ContentAreas content={props.content} errorOf={errorOf} />
      ) : (
        <Alert>
          <Info aria-hidden="true" className="size-4" />
          <AlertDescription>{t(props.content.kind === 'readOnly' ? 'content.readOnly' : 'content.noEditor')}</AlertDescription>
        </Alert>
      )}
      {props.content.kind === 'none' && contentError !== undefined ? (
        <Alert variant="destructive">
          <AlertDescription>{contentError}</AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}

function CheckSummary(props: VersionPanelProps & { address: string | null; slugChanged: boolean }) {
  const t = useTranslation('filter_landing_pages');
  const { products } = props;
  const approximateId = useId();
  return (
    <div className="space-y-2 rounded-md border border-border bg-muted/40 p-3 text-sm">
      {/* The check's answer: dimmed and busy while it is the previous draft's (skill §6.1). */}
      <div className={props.checkStale ? 'space-y-2 opacity-60 transition-opacity motion-reduce:transition-none' : 'space-y-2'} aria-busy={props.checkStale || undefined}>
        <p className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-muted-foreground">{t('version.address')}</span>
          {props.address === null ? <span className="text-muted-foreground">{t('version.addressPending')}</span> : <code className="break-all font-mono">{props.address}</code>}
          {/* The page the shop serves now, whatever is being typed: while the URL key differs, the line below names it. */}
          {props.storedPath === null || props.storefrontOrigin === null ? null : (
            <a href={`${props.storefrontOrigin}${props.storedPath}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 self-center text-primary underline-offset-4 hover:underline">
              {t('version.openInShop')}{' '}
              <ExternalLink size={14} aria-hidden="true" />
              <span className="sr-only">{t('version.newTab')}</span>
            </a>
          )}
        </p>
        {props.slugChanged ? <p>{t('version.slugChanged', { path: props.storedPath ?? '' })}</p> : null}
        {products === undefined ? (
          props.productsUnavailable ? <p className="text-muted-foreground">{t('check.productsUnavailable')}</p> : null
        ) : (
          <div>
            <p>{t('check.products', { count: products.count, categoryCount: products.categoryCount })}</p>
            <p className="flex items-center gap-1 text-xs text-muted-foreground">
              <span id={approximateId}>{t('check.productsApproximate')}</span>
              <HelpTip subjectId={approximateId}>{t('check.productsApproximate.help')}</HelpTip>
            </p>
          </div>
        )}
        {props.warnings.length === 0 ? null : (
          <ul className="space-y-1">
            {props.warnings.map((warning) => (
              <li key={warning.code === 'LANDING_ADDRESS_SHADOWS_REDIRECT' ? `${warning.code} ${warning.ruleId}` : warning.code} className="flex items-start gap-2 text-[var(--warn-soft-fg)]">
                <AlertTriangle size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
                <span>
                  {warning.code === 'LANDING_ADDRESS_SHADOWS_REDIRECT'
                    ? t(warning.applies === 'always' ? 'warning.LANDING_ADDRESS_SHADOWS_REDIRECT.always' : 'warning.LANDING_ADDRESS_SHADOWS_REDIRECT')
                    : warningLabels.label(t, warning.code)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {props.otherLanguages}
    </div>
  );
}

function ContentAreas({ content, errorOf }: { content: Extract<VersionContent, { kind: 'editor' }>; errorOf: VersionPanelProps['errorOf'] }): ReactNode {
  const t = useTranslation('filter_landing_pages');
  const idBase = `filter-landing-page-content-${useId().replace(/:/g, '')}`;
  const { slot, zoneProps, seedKey } = content;
  const error = errorOf(slot === 'intro' ? 'introContent' : 'footerContent');
  return (
    <section aria-label={t('content.section')} className="space-y-3">
      <Tabs
        items={[
          { value: 'intro', label: t('content.intro') },
          { value: 'footer', label: t('content.footer') },
        ]}
        value={slot}
        onValueChange={(next) => content.onSlotChange(next as ContentSlot)}
        idBase={idBase}
        aria-label={t('content.section')}
      />
      <TabPanel idBase={idBase} value={slot} tabIndex={-1} className="space-y-2">
        <p className="text-xs text-muted-foreground">{t(slot === 'intro' ? 'content.intro.help' : 'content.footer.help')}</p>
        {error === undefined ? null : (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {/* Keyed on the seed: a language, an area or a reload mounts a fresh canvas, read from the host's documents; an edit never does. */}
        <div key={`${seedKey}:${zoneProps.language}:${slot}`}>
          <AdminZone name="filter_landing_page.content.editor" props={zoneProps} />
        </div>
      </TabPanel>
    </section>
  );
}
