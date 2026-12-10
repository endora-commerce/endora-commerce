import { useCallback, useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, History, Plus, Trash2 } from 'lucide-react';
import {
  applyAmountAdjustment,
  applySignedPercent,
  type AdminZoneProps,
  type BasePriceTier,
  type BasePricesForCurrency,
  type BasePricesWrite,
  type PriceBookSummary,
  type ProductBasePrices as ProductBasePricesAnswer,
  type VariantBaseRow,
} from '@endora-commerce/contracts';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { ApiError, useAuth, useSaveParticipant, type ParticipantIssues, type SaveParticipantHandlers } from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription, Button, EditorSection, Input, Select } from '@endora-commerce/admin-kit/ui';
import { errorMessage } from '../lib/api-errors.js';
import { audienceLabel } from '../lib/book-labels.js';
import { kindLabel, priceKindText, refusalText } from '../lib/grid-labels.js';
import { formatPriceCell, parsePriceCell, type PriceCellLanguage } from '../lib/price-cell.js';
import { usePriceBooksApi } from '../lib/use-price-books-api.js';

/**
 * The product editor's base prices (feature 161, US3 — FR-019–FR-021, FR-030;
 * `research.md` R7), contributed to the end of the Pricing tab,
 * `product.editor.pricing.after`.
 *
 * One line per currency a sales channel offers: the product's tiers — the
 * first always from quantity 1, the others from a start above the one before —
 * and, for a configurable product, each variant *inherits* the product's price
 * or has its own (a fixed price, a signed percentage or a signed amount), with
 * the resulting price shown as a **preview** computed by the contracts'
 * decimal helpers, so it rounds as the server does (G17).
 *
 * **It saves with the product editor's one Save** (feature 180, FR-020 — 161
 * FR-020's original wording restored; issue #407). The panel is a save
 * participant (`useSaveParticipant`, key `base-prices`): its drafts live in the
 * editor's save session, so a tab switch keeps them, the editor's Save counts
 * them, and the editor's one guard asks about them. The Save first runs the
 * panel's own checks and the server's pre-check (`?dryRun=true`, FR-021), then
 * writes one `PUT …/base-prices/:productId` of the currencies changed, after
 * the editor's own write (OQ-2 = A). It has no Save, no prompt and no
 * "Applies immediately" badge of its own any more. A base price is everyone's,
 * so a caller the server marks not `writable` (G11) sees the prices and no
 * control (FR-028) and never has unsaved changes.
 *
 * Each currency with a stored base book links to that book's price history of
 * this product (issue #470 stage 4), for a reader of the history's code.
 *
 * Below it, read-only, the books that price the product directly (G1, FR-021).
 *
 * **No `match`**: the place has one host and one mount (Z13), as this
 * module's other zones; `admin/test/modules/price_lists/price-lists-zones.test.tsx`
 * asserts it absent.
 */
export type ProductBasePricesProps = AdminZoneProps<'product.editor.pricing.after'>;

/** One base book's price history of one product (issue #470 stage 4): the book page's history tab. */
const priceHistoryHref = (bookId: string, productId: string): string =>
  `/price-lists/${encodeURIComponent(bookId)}?${new URLSearchParams({ tab: 'history', product: productId }).toString()}`;

type VariantMode = 'inherit' | 'fixed' | 'percent' | 'amount';
/** A variant's own quantity tiers, kept as stored: edited in the price grid, never here. */
type VariantState = VariantMode | 'tiers';

interface TierDraft {
  readonly key: number;
  readonly start: string;
  readonly price: string;
}

interface VariantDraft {
  readonly mode: VariantState;
  readonly value: string;
  /** The stored tiers of a fixed variant price, sent back unchanged while its value is. */
  readonly stored: readonly BasePriceTier[] | null;
}

interface CurrencyDraft {
  /**
   * Where the lowest tier starts: 1, or the stored start when the lowest
   * stored tier begins above 1 — shown as stored, never replaced by an empty
   * "from 1" line (Checkpoint 6 review).
   */
  readonly firstStart: number;
  /** The price of the lowest tier. */
  readonly first: string;
  readonly more: readonly TierDraft[];
  readonly variants: Readonly<Record<string, VariantDraft>>;
}

type Drafts = Readonly<Record<string, CurrencyDraft>>;

let tierKey = 0;

function draftOf(prices: ProductBasePricesAnswer, currencies: readonly string[], variantIds: readonly string[], language: PriceCellLanguage): Drafts {
  const out: Record<string, CurrencyDraft> = {};
  const fixed = (amount: string): string => formatPriceCell({ type: 'fixed', amount }, language);
  for (const code of currencies) {
    const stored = prices.byCurrency[code];
    const tiers = [...(stored?.product ?? [])].sort((a, b) => a.minQuantity - b.minQuantity);
    const first = tiers[0];
    const variants: Record<string, VariantDraft> = {};
    for (const vid of variantIds) {
      const row = stored?.variants[vid] ?? null;
      variants[vid] =
        row === null
          ? { mode: 'inherit', value: '', stored: null }
          : row.type === 'fixed'
            ? row.tiers.length === 1 && row.tiers[0]!.minQuantity === 1 && row.tiers[0]!.maxQuantity === null
              ? { mode: 'fixed', value: fixed(row.tiers[0]!.amount), stored: row.tiers }
              : { mode: 'tiers', value: '', stored: row.tiers }
            : row.type === 'percent'
              ? { mode: 'percent', value: formatPriceCell({ type: 'percent', percent: row.percent }, language), stored: null }
              : { mode: 'amount', value: formatPriceCell({ type: 'amount', amount: row.amount }, language), stored: null };
    }
    out[code] = {
      firstStart: first?.minQuantity ?? 1,
      first: first ? fixed(first.amount) : '',
      more: tiers
        .slice(1)
        .map((tier) => ({ key: ++tierKey, start: String(tier.minQuantity), price: fixed(tier.amount) })),
      variants,
    };
  }
  return out;
}

/** The comparable content of a currency's draft (tier keys aside). */
const contentOf = (draft: CurrencyDraft | undefined): string =>
  JSON.stringify(draft ? [draft.firstStart, draft.first, draft.more.map((tier) => [tier.start, tier.price]), draft.variants] : null);

/** A typed variant value with the sign and `%` its mode implies (Postel). */
function variantText(mode: VariantState, value: string): string {
  const text = value.trim().replace(/[−‒–]/g, '-');
  if (mode === 'fixed' || text === '') return text;
  const signed = /^[+-]/.test(text) ? text : `+${text}`;
  return mode === 'percent' && !signed.endsWith('%') ? `${signed}%` : signed;
}

interface Planned {
  readonly body: BasePricesForCurrency | null;
  readonly errors: Record<string, string>;
}

type Translate = (key: string, params?: Record<string, string | number>) => string;

/** One currency's body, or the errors that stop it (keys `code:…`). */
function planCurrency(
  code: string,
  draft: CurrencyDraft,
  productId: string,
  t: Translate,
  language: PriceCellLanguage,
): Planned {
  const found: Record<string, string> = {};
  const amountOf = (text: string, key: string): string | null => {
    const parsed = parsePriceCell(text, { selection: { productId } });
    if (parsed.kind === 'empty') return null;
    if (parsed.kind === 'invalid') {
      found[key] = refusalText(t, parsed);
      return null;
    }
    if (parsed.price.type !== 'fixed') {
      found[key] = t('basePrices.error.fixedOnly');
      return null;
    }
    return parsed.price.amount;
  };
  const tiers: { min: number; amount: string }[] = [];
  const first = amountOf(draft.first, `${code}:first`);
  if (first !== null) tiers.push({ min: draft.firstStart, amount: first });
  let previous = draft.firstStart;
  for (const tier of draft.more) {
    const start = Number(tier.start.trim());
    const startOk = tier.start.trim() !== '' && Number.isInteger(start) && start > previous;
    if (!startOk) found[`${code}:start:${tier.key}`] = t('basePrices.error.ascending');
    else previous = start;
    const priceKey = `${code}:price:${tier.key}`;
    const amount = amountOf(tier.price, priceKey);
    if (amount === null && !found[priceKey]) found[priceKey] = t('basePrices.error.priceRequired');
    if (amount !== null && startOk) tiers.push({ min: start, amount });
  }
  if (first === null && draft.more.length > 0 && !found[`${code}:first`]) found[`${code}:first`] = t('basePrices.error.priceRequired');
  const variants: Record<string, VariantBaseRow | null> = {};
  for (const [vid, variant] of Object.entries(draft.variants)) {
    if (variant.mode === 'inherit') {
      variants[vid] = null;
      continue;
    }
    if (variant.mode === 'tiers') {
      // Sent back exactly as stored.
      variants[vid] = { type: 'fixed', tiers: [...variant.stored!] };
      continue;
    }
    const key = `${code}:variant:${vid}`;
    const parsed = parsePriceCell(variantText(variant.mode, variant.value), { selection: { variantId: vid } });
    if (parsed.kind !== 'price' || parsed.price.type !== variant.mode) {
      found[key] = parsed.kind === 'invalid' ? refusalText(t, parsed) : t('basePrices.error.variantValue');
      continue;
    }
    const price = parsed.price;
    if (price.type === 'fixed') {
      const unchanged = variant.stored !== null && formatPriceCell({ type: 'fixed', amount: variant.stored[0]!.amount }, language) === variant.value;
      variants[vid] = {
        type: 'fixed',
        tiers: unchanged ? [...variant.stored!] : [{ minQuantity: 1, maxQuantity: null, amount: price.amount }],
      };
    } else if (price.type === 'percent') {
      variants[vid] = { type: 'percent', percent: price.percent };
    } else {
      variants[vid] = { type: 'amount', amount: price.amount };
    }
  }
  if (Object.keys(found).length > 0) return { body: null, errors: found };
  const product = tiers.map((tier, index) => ({
    minQuantity: tier.min,
    maxQuantity: tiers[index + 1] ? tiers[index + 1]!.min - 1 : null,
    amount: tier.amount,
  }));
  return { body: { product, variants }, errors: {} };
}

/** The currencies whose draft differs from what is saved. */
function changedCurrencies(drafts: Drafts, baseline: Drafts): string[] {
  return Object.keys(drafts).filter((code) => contentOf(drafts[code]) !== contentOf(baseline[code]));
}

/** The write of every changed currency, or the errors that stop it. */
function planWrite(
  drafts: Drafts,
  baseline: Drafts,
  productId: string,
  t: Translate,
  language: PriceCellLanguage,
): { readonly write: BasePricesWrite; readonly errors: Record<string, string> } {
  const byCurrency: Record<string, BasePricesForCurrency> = {};
  const errors: Record<string, string> = {};
  for (const code of changedCurrencies(drafts, baseline)) {
    const planned = planCurrency(code, drafts[code]!, productId, t, language);
    Object.assign(errors, planned.errors);
    if (planned.body) byCurrency[code] = planned.body;
  }
  return { write: { byCurrency }, errors };
}

/** The variant ids a read names, in any currency. */
function variantIdsOf(prices: ProductBasePricesAnswer): string[] {
  const ids = new Set<string>();
  for (const entry of Object.values(prices.byCurrency)) for (const vid of Object.keys(entry.variants)) ids.add(vid);
  return [...ids];
}

export function ProductBasePrices({ productId, saveSession }: ProductBasePricesProps): ReactNode {
  const t = useTranslation('price_lists');
  const api = usePriceBooksApi();
  const { language: adminLanguage } = useTranslationContext();
  const language: PriceCellLanguage = adminLanguage === 'pl' ? 'pl' : 'en';
  const { hasPermission } = useAuth();
  const id = useId();
  const mayReadCatalog = hasPermission('catalog:read');
  // The price-history routes' own code (#470 stage 4); the zone opens on it too.
  const mayReadHistory = hasPermission('price_lists:read');

  const [answer, setAnswer] = useState<ProductBasePricesAnswer | null>(null);
  const [currencies, setCurrencies] = useState<string[]>([]);
  const [skus, setSkus] = useState<Record<string, string>>({});
  const [books, setBooks] = useState<PriceBookSummary[] | null>(null);
  /** The drafts of the last read: the participant's baseline (state, so its identity is stable). */
  const [loaded, setLoaded] = useState<Drafts | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const variantIds = useMemo(() => {
    const ids = new Set<string>();
    for (const entry of Object.values(answer?.byCurrency ?? {})) for (const vid of Object.keys(entry.variants)) ids.add(vid);
    return [...ids].sort((a, b) => (skus[a] ?? a).localeCompare(skus[b] ?? b));
  }, [answer, skus]);

  const reset = useCallback(
    (prices: ProductBasePricesAnswer, codes: readonly string[]): void => {
      setLoaded(draftOf(prices, codes, variantIdsOf(prices), language));
    },
    [language],
  );

  useEffect(() => {
    let cancelled = false;
    setLoadError(null);
    void Promise.all([api.basePrices(productId), api.targets.currencies()])
      .then(([prices, offered]) => {
        if (cancelled) return;
        const codes = [...new Set([...offered.map((c) => c.code), ...Object.keys(prices.byCurrency)])].sort();
        setAnswer(prices);
        setCurrencies(codes);
        reset(prices, codes);
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(errorMessage(err, ''));
      });
    // The variants' SKUs, through the catalogue's admin read; ids stand in without it.
    if (mayReadCatalog) {
      void api
        .productVariants(productId)
        .then((variants) => {
          if (!cancelled) setSkus(Object.fromEntries(variants.map((v) => [v.id, v.sku])));
        })
        .catch(() => undefined);
    }
    void api
      .list({ productId, page: 1, pageSize: 200 })
      .then((list) => {
        if (!cancelled) setBooks(list.data.filter((book) => !book.isSystem));
      })
      .catch(() => {
        if (!cancelled) setBooks([]);
      });
    return (): void => {
      cancelled = true;
    };
  }, [api, productId, attempt, reset, mayReadCatalog]);

  const writable = answer?.writable === true;

  // Feature 180 — the part this panel plays in the editor's one Save. Pure of component state
  // but for the read it refreshes after a write: the session may run it from another tab.
  const handlers = useMemo<SaveParticipantHandlers<Drafts>>(
    () => ({
      changeCount: (drafts, baseline) => changedCurrencies(drafts, baseline).length,
      validate: async (drafts, _ctx, baseline): Promise<ParticipantIssues> => {
        const { write, errors } = planWrite(drafts, baseline, productId, t, language);
        if (Object.keys(errors).length > 0) return { fields: errors };
        try {
          await api.checkBasePrices(productId, write);
          return { fields: {} };
        } catch (err) {
          // A refusal of the rules is this part's problem; anything else (the module switched
          // off, the network) is the session's to describe.
          if (err instanceof ApiError && err.status >= 400 && err.status < 500 && err.envelope.error.code !== 'MODULE_DISABLED') {
            return { fields: {}, message: errorMessage(err, t('basePrices.error.save')) };
          }
          throw err;
        }
      },
      save: async (drafts, _ctx, baseline): Promise<Drafts> => {
        const { write } = planWrite(drafts, baseline, productId, t, language);
        const saved = await api.writeBasePrices(productId, write);
        const next = draftOf(saved, Object.keys(drafts), variantIdsOf(saved), language);
        setAnswer(saved);
        setLoaded(next);
        return next;
      },
    }),
    [api, productId, t, language],
  );
  const participant = useSaveParticipant<Drafts>(
    saveSession,
    { key: 'base-prices', label: t('basePrices.partLabel'), writable, loaded },
    handlers,
  );
  const drafts: Drafts = participant.draft ?? loaded ?? {};
  const errors: Readonly<Record<string, string>> = participant.issues?.fields ?? {};
  const refusal = participant.error ?? participant.issues?.message ?? null;

  const anyPrice = Object.values(answer?.byCurrency ?? {}).some((entry) => entry.product.length > 0);
  const label = (vid: string): string => skus[vid] ?? vid.slice(0, 8);

  return (
    // Issue #1490 (UX audit CAT-11): the Pricing tab's two sections are kit `EditorSection`s, `h2`,
    // divided by a rule as on every other tab of the editor — not two headings spaced apart by hand.
    <div className="space-y-(--section-gap)">
      <EditorSection title={t('basePrices.title')}>
        {loadError !== null ? (
          <Alert variant="destructive">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
              <span>
                {t('basePrices.error.load')}
                {loadError ? <span className="block text-xs">{loadError}</span> : null}
              </span>
              <Button type="button" size="sm" variant="outline" onClick={(): void => setAttempt((n) => n + 1)}>
                {t('priceBooks.common.retry')}
              </Button>
            </AlertDescription>
          </Alert>
        ) : answer === null ? (
          <div aria-busy="true" className="space-y-2">
            <p className="sr-only">{t('basePrices.loading')}</p>
            <div className="h-24 rounded bg-muted motion-safe:animate-pulse" aria-hidden="true" />
          </div>
        ) : (
          <div className="space-y-4">
            {/* What a base price is, said once — where there is none yet (issue #1459). */}
            {anyPrice ? null : (
              <>
                <p className="text-sm text-muted-foreground">{t('basePrices.description')}</p>
                <Alert variant="warning">
                  <AlertTriangle aria-hidden="true" />
                  <AlertDescription>{t('basePrices.notOrderable')}</AlertDescription>
                </Alert>
              </>
            )}
            {writable ? null : <p className="text-sm text-muted-foreground">{t('basePrices.readOnly')}</p>}
            {refusal ? (
              <Alert variant="destructive">
                <AlertDescription>{refusal}</AlertDescription>
              </Alert>
            ) : null}
            {currencies.filter((code) => drafts[code] !== undefined).map((code) => (
              <CurrencyLine
                key={code}
                id={`${id}-${code}`}
                code={code}
                draft={drafts[code]!}
                stored={answer.byCurrency[code]}
                writable={writable}
                errors={errors}
                language={language}
                variantIds={variantIds}
                variantLabel={label}
                historyHref={mayReadHistory && answer.byCurrency[code] ? priceHistoryHref(answer.byCurrency[code].bookId, productId) : null}
                onChange={(next): void => participant.setDraft((current) => ({ ...current, [code]: next }))}
              />
            ))}
            {/* Issue #1529 (CAT-19): no Discard of the panel's own. The editor's one Save and its
                Save / Discard / Stay question are the one way to keep or drop these drafts. */}
          </div>
        )}
      </EditorSection>
      <BooksPricingProduct productId={productId} books={books} language={language} />
    </div>
  );
}

function BasePriceNote({ children }: { readonly children: ReactNode }): ReactNode {
  return (
    <p data-slot="base-price-note" className="flex items-start gap-1.5 text-xs text-[var(--warn-soft-fg)]">
      <AlertTriangle className="mt-px size-3.5 shrink-0" aria-hidden="true" />
      <span>{children}</span>
    </p>
  );
}

function CurrencyLine(props: {
  readonly id: string;
  readonly code: string;
  readonly draft: CurrencyDraft;
  readonly stored: ProductBasePricesAnswer['byCurrency'][string] | undefined;
  readonly writable: boolean;
  readonly errors: Readonly<Record<string, string>>;
  readonly language: PriceCellLanguage;
  readonly variantIds: readonly string[];
  readonly variantLabel: (id: string) => string;
  /** The base book's history of this product, where a base book is stored in this currency; else `null`. */
  readonly historyHref: string | null;
  readonly onChange: (next: CurrencyDraft) => void;
}): ReactNode {
  const t = useTranslation('price_lists');
  const { code, draft, errors } = props;
  const errorId = (key: string): string => `${props.id}-${key.replace(/[^a-z0-9]/gi, '-')}-error`;
  const fieldError = (key: string): { 'aria-invalid'?: true; 'aria-describedby'?: string } =>
    errors[key] ? { 'aria-invalid': true, 'aria-describedby': errorId(key) } : {};
  const errorText = (key: string): ReactNode =>
    errors[key] ? (
      <p id={errorId(key)} className="text-xs text-destructive">
        {errors[key]}
      </p>
    ) : null;

  // The product's price from 1 in this currency, for the variants' previews.
  const parsedBase = parsePriceCell(draft.first, { selection: { productId: code } });
  const base = draft.firstStart === 1 && parsedBase.kind === 'price' && parsedBase.price.type === 'fixed' ? parsedBase.price.amount : null;
  const money = (amount: string): string => formatPriceCell({ type: 'fixed', amount }, props.language);
  const noPrice = draft.first.trim() === '' && draft.more.length === 0 && !props.stored?.product.length;

  return (
    <fieldset className="space-y-3 rounded-md border p-4" aria-label={code}>
      <legend className="px-1 text-sm font-semibold">{code}</legend>
      {props.historyHref ? (
        <Link
          to={props.historyHref}
          className="inline-flex min-h-11 items-center gap-1 text-xs underline underline-offset-2 sm:min-h-0"
        >
          <History aria-hidden="true" className="size-3.5" />
          {t('basePrices.history', { currency: code })}
        </Link>
      ) : null}
      {props.writable ? (
        <div className="space-y-2">
          <div className="grid max-w-md grid-cols-[8rem_1fr] items-start gap-2">
            <span className="pt-2 text-sm">{t('basePrices.from', { start: draft.firstStart })}</span>
            <div className="space-y-1">
              <Input
                aria-label={t('basePrices.firstPrice', { start: draft.firstStart, currency: code })}
                inputMode="decimal"
                value={draft.first}
                onChange={(event): void => props.onChange({ ...draft, first: event.target.value })}
                {...fieldError(`${code}:first`)}
              />
              {errorText(`${code}:first`)}
            </div>
          </div>
          {draft.more.map((tier, index) => {
            const update = (patch: Partial<TierDraft>): void =>
              props.onChange({ ...draft, more: draft.more.map((other) => (other.key === tier.key ? { ...other, ...patch } : other)) });
            return (
              <div key={tier.key} className="grid max-w-md grid-cols-[8rem_1fr_auto] items-start gap-2">
                <div className="space-y-1">
                  <Input
                    aria-label={t('basePrices.tierStart', { n: index + 2, currency: code })}
                    inputMode="numeric"
                    value={tier.start}
                    onChange={(event): void => update({ start: event.target.value })}
                    {...fieldError(`${code}:start:${tier.key}`)}
                  />
                  {errorText(`${code}:start:${tier.key}`)}
                </div>
                <div className="space-y-1">
                  <Input
                    aria-label={t('basePrices.tierPrice', { n: index + 2, currency: code })}
                    inputMode="decimal"
                    value={tier.price}
                    onChange={(event): void => update({ price: event.target.value })}
                    {...fieldError(`${code}:price:${tier.key}`)}
                  />
                  {errorText(`${code}:price:${tier.key}`)}
                </div>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label={t('basePrices.removeTier', { n: index + 2, currency: code })}
                  onClick={(): void => props.onChange({ ...draft, more: draft.more.filter((other) => other.key !== tier.key) })}
                >
                  <Trash2 aria-hidden="true" />
                </Button>
              </div>
            );
          })}
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-label={t('basePrices.addTier', { currency: code })}
            onClick={(): void => props.onChange({ ...draft, more: [...draft.more, { key: ++tierKey, start: '', price: '' }] })}
          >
            <Plus aria-hidden="true" />
            {t('basePrices.addTierShort')}
          </Button>
        </div>
      ) : (
        <ul className="text-sm">
          {(props.stored?.product ?? []).map((tier) => (
            <li key={tier.minQuantity}>{t('basePrices.tierText', { start: tier.minQuantity, price: money(tier.amount) })}</li>
          ))}
        </ul>
      )}
      {/* Issue #1529 (CAT-19): the warning token, which every theme defines, and an icon, so the
          warning is not carried by colour alone. */}
      {noPrice ? <BasePriceNote>{t('basePrices.noPriceIn', { currency: code })}</BasePriceNote> : null}
      {!noPrice && draft.firstStart > 1 ? (
        <BasePriceNote>{t('basePrices.notOrderableBelow', { start: draft.firstStart, currency: code })}</BasePriceNote>
      ) : null}

      {props.variantIds.length > 0 ? (
        <div className="space-y-2 border-t pt-3">
          <p className="text-sm font-medium">{t('basePrices.variants')}</p>
          {props.variantIds.map((vid) => {
            const variant = draft.variants[vid] ?? { mode: 'inherit' as const, value: '', stored: null };
            const name = props.variantLabel(vid);
            const key = `${code}:variant:${vid}`;
            return (
              <fieldset key={vid} className="grid gap-2 sm:grid-cols-[10rem_12rem_1fr] sm:items-start" aria-label={t('basePrices.variant', { sku: name })}>
                <span className="pt-2 text-sm">{name}</span>
                {variant.mode === 'tiers' ? (
                  <span className="space-y-0.5 text-sm sm:col-span-2">
                    {(variant.stored ?? []).map((tier) => (
                      <span key={tier.minQuantity} className="block">
                        {t('basePrices.tierText', { start: tier.minQuantity, price: money(tier.amount) })}
                      </span>
                    ))}
                    <span className="block text-xs text-muted-foreground">{t('basePrices.variantTiers')}</span>
                    {props.stored?.bookId ? (
                      <Link to={`/price-lists/${props.stored.bookId}?tab=prices`} className="text-xs underline underline-offset-2">
                        {t('basePrices.openBaseBook')}
                      </Link>
                    ) : null}
                  </span>
                ) : props.writable ? (
                  <>
                    <Select
                      aria-label={t('basePrices.variantMode', { sku: name })}
                      value={variant.mode}
                      onChange={(event): void =>
                        props.onChange({
                          ...draft,
                          variants: { ...draft.variants, [vid]: { mode: event.target.value as VariantMode, value: '', stored: null } },
                        })
                      }
                    >
                      {(['inherit', 'fixed', 'percent', 'amount'] as const).map((mode) => (
                        <option key={mode} value={mode}>
                          {t(`basePrices.mode.${mode}`)}
                        </option>
                      ))}
                    </Select>
                    <div className="space-y-1">
                      {variant.mode === 'inherit' ? null : (
                        <Input
                          aria-label={t(`basePrices.value.${variant.mode as VariantMode}`, { sku: name })}
                          inputMode="decimal"
                          value={variant.value}
                          onChange={(event): void =>
                            props.onChange({ ...draft, variants: { ...draft.variants, [vid]: { ...variant, value: event.target.value } } })
                          }
                          {...fieldError(key)}
                        />
                      )}
                      {errorText(key)}
                      <VariantPreview variant={variant} base={base} money={money} vid={vid} />
                    </div>
                  </>
                ) : (
                  <span className="text-sm sm:col-span-2">
                    {variant.mode === 'inherit' ? null : variant.value}
                    <VariantPreview variant={variant} base={base} money={money} vid={vid} />
                  </span>
                )}
              </fieldset>
            );
          })}
        </div>
      ) : null}
    </fieldset>
  );
}

/** What a variant pays at quantity 1, labelled as a preview (FR-030). */
function VariantPreview(props: {
  readonly variant: VariantDraft;
  readonly base: string | null;
  readonly money: (amount: string) => string;
  readonly vid: string;
}): ReactNode {
  const t = useTranslation('price_lists');
  const { variant, base } = props;
  let text: string | null = null;
  if (variant.mode === 'inherit') {
    text = base !== null ? t('basePrices.inherits', { price: props.money(base) }) : t('basePrices.inheritsNothing');
  } else if (variant.mode === 'percent' || variant.mode === 'amount') {
    const parsed = parsePriceCell(variantText(variant.mode, variant.value), { selection: { variantId: props.vid } });
    if (parsed.kind === 'price' && parsed.price.type === variant.mode) {
      if (base === null) {
        text = t('basePrices.noBaseToAdjust');
      } else {
        const result =
          parsed.price.type === 'percent' ? applySignedPercent(base, parsed.price.percent) : parsed.price.type === 'amount' ? applyAmountAdjustment(base, parsed.price.amount) : null;
        text = result === null ? t('basePrices.belowZero') : t('basePrices.preview', { price: props.money(result) });
      }
    }
  }
  return text ? <span className="block text-xs text-muted-foreground">{text}</span> : null;
}

/** The books that price the product directly (G1, FR-021), read-only. */
function BooksPricingProduct(props: {
  readonly productId: string;
  readonly books: readonly PriceBookSummary[] | null;
  readonly language: PriceCellLanguage;
}): ReactNode {
  const t = useTranslation('price_lists');
  const listLabel = t('basePrices.books.title');
  return (
    <EditorSection title={listLabel}>
      {props.books === null ? (
        <div className="h-12 rounded bg-muted motion-safe:animate-pulse" aria-hidden="true" />
      ) : props.books.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('basePrices.books.empty')}</p>
      ) : (
        <ul aria-label={listLabel} className="divide-y rounded-md border">
          {props.books.map((book) => {
            const reference = book.type === 'regular' && book.audienceKind === 'everyone' ? 'base' : 'catalogue';
            return (
              <li key={book.id} className="space-y-1 p-3 text-sm">
                <Link to={`/price-lists/${book.id}`} className="font-medium underline-offset-2 hover:underline">
                  {book.name}
                </Link>
                <span className="block text-xs text-muted-foreground">
                  {book.audienceKind === 'everyone'
                    ? audienceLabel(t, 'everyone')
                    : t('priceBooks.list.audienceSummary', { kind: audienceLabel(t, book.audienceKind), count: book.memberCount })}
                </span>
                {(book.matches ?? []).map((match) => {
                  const values = {
                    start: match.minQuantity,
                    price: formatPriceCell(match.price, props.language),
                    kind: priceKindText(t, match.price, reference),
                  };
                  return (
                    <span key={match.rowId} className="block text-xs">
                      {match.selectionKind === 'variant'
                        ? t('basePrices.books.variantMatch', { ...values, variant: kindLabel(t, 'variant') })
                        : t('basePrices.books.match', values)}
                    </span>
                  );
                })}
              </li>
            );
          })}
        </ul>
      )}
      <Link to={`/price-lists/explain?${new URLSearchParams({ productId: props.productId }).toString()}`} className="text-sm underline underline-offset-2">
        {t('grid.detail.explain')}
      </Link>
    </EditorSection>
  );
}

/**
 * The zone renderer loads a contribution through a dynamic-import factory and
 * reads its default export (feature 091, FR-013).
 */
export default ProductBasePrices;
