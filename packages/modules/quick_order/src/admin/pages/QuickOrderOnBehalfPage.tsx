import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { EyeOff } from 'lucide-react';
import { Link } from 'react-router-dom';
import { ApiError, productVisibilityLineRefusalOf, refusedLineKeys, useAuth, useModulePresence } from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription, AlertTitle, Badge, Button, Card, CardContent, CardHeader, CardTitle, Label, Textarea, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, PageHeader } from '@endora-commerce/admin-kit/ui';
import { CustomerPicker, OrganizationPicker, FileDropzone } from '@endora-commerce/admin-kit/components';
import { RouteTabsZone } from '@endora-commerce/admin-kit/zones';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import {
  adminQuickOrderBuild,
  adminQuickOrderImport,
  type QuickOrderBuildReportLine,
  type QuickOrderBuildResponse,
  type QuickOrderImportResponse,
  type QuickOrderTarget,
} from '../api/quick-order-client.js';
import { QUICK_ORDER_BUILD_MAX_ITEMS, QUICK_ORDER_QUOTE_REQUEST_BUILD_MAX_ITEMS } from '@endora-commerce/contracts';
import { buildOutcomeUnknown, buildStepIndices, isCartFullRefusal, previewAfterStep } from './build-step.js';
import { previewEmptyKey } from './preview-empty-message.js';
import { rejectionReasonLabel } from './rejection-reason-label.js';

type Translate = (key: string, params?: Record<string, string | number>) => string;

/**
 * Feature 194 — the refusal codes the page has a label of its own for
 * (`onBehalf.build.refused.<code>`): the basket's write-step refusals. Any other
 * code reads as `onBehalf.build.refusedGeneric`, never as itself.
 */
const LABELLED_REFUSALS: ReadonlySet<string> = new Set([
  'CART_PRODUCT_QUOTE_ONLY',
  'CART_PRODUCT_UNPRICED',
  'CART_PRODUCT_COMPOSITE',
  'PRODUCT_VARIANT_REQUIRED',
  'PRODUCT_VARIANT_NOT_FOUND',
  'CART_LINE_CAP_EXCEEDED',
  'LINE_QUANTITY_EXCEEDED',
]);

/**
 * One line a cart build left out (feature 155, FR-011 (b); feature 194, FR-020).
 * `below_minimum` names the product and the minimum it missed; the other two
 * name the line by the SKU the operator imported (`sku`, the preview row the
 * entry's `index` points at): `product_not_found` with the import's own label
 * for an unknown SKU, `refused` with the label for its code.
 */
export function buildRejectionLabel(line: QuickOrderBuildReportLine, t: Translate, sku: string): string {
  if (line.reason === 'product_not_found') {
    return t('onBehalf.build.rejectedLine', {
      sku,
      quantity: line.quantity,
      reason: t('onBehalf.reason.product_not_found'),
    });
  }
  if (line.reason === 'refused') {
    return t('onBehalf.build.rejectedLine', {
      sku,
      quantity: line.quantity,
      // Issue #2143 — a code this page has no words for is worded by the build.
      reason: LABELLED_REFUSALS.has(line.code)
        ? t(`onBehalf.build.refused.${line.code}`)
        : (line.message ?? t('onBehalf.build.refusedGeneric')),
    });
  }
  const key =
    line.kind === 'pieces'
      ? 'onBehalf.build.rejectedPieces'
      : line.packagingUnitName !== undefined
        ? 'onBehalf.build.rejectedUnits'
        : 'onBehalf.build.rejectedUnitsUnnamed';
  return t(key, {
    product: line.productName,
    quantity: line.quantity,
    minimum: line.minimum,
    ...(line.packagingUnitName !== undefined ? { unit: line.packagingUnitName } : {}),
  });
}

/**
 * QuickOrderOnBehalfPage — feature 039 (US1 / FR-008).
 *
 * Lets an operator import a CSV / Excel file (or paste CSV) and build a Cart
 * or Quote Request on behalf of a chosen customer + organization. Identifier
 * fields are entered directly, matching the existing OrderCreatePage approach.
 */
export function QuickOrderOnBehalfPage(): ReactNode {
  const t = useTranslation('quick_order');
  const [customerAccountId, setCustomerAccountId] = useState('');
  const [organizationId, setOrganizationId] = useState('');
  const [csv, setCsv] = useState('');
  const [preview, setPreview] = useState<QuickOrderImportResponse | null>(null);
  const [result, setResult] = useState<QuickOrderBuildResponse | null>(null);
  // Feature 194 — the SKUs the last build sent, in request order: a report entry's `index` names one.
  const [builtSkus, setBuiltSkus] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /**
   * Spec `product-visibility-rules` FR-104 (US5-14, US5-15) — the preview rows a build was refused
   * for (`PRODUCT_NOT_IN_VISIBILITY_CATEGORY`), by their file line: the refusal's `items.<i>` is the
   * index in the rows the build sent. The server's sentence is said once, in the page's alert
   * (`error`). The rows can be changed only in the file, so the builds wait for a new preview.
   */
  const [refusedLines, setRefusedLines] = useState<ReadonlySet<string> | null>(null);
  const refusedHintId = useId();
  /**
   * The clicked build button is disabled by the refusal, so the keyboard focus would fall to the
   * page: it moves to the first marked row's note instead, which says what to do. A one-shot flag
   * set by the refusal, so nothing else ever pulls the focus back to it.
   */
  const firstRefusedRef = useRef<HTMLParagraphElement | null>(null);
  const [focusRefused, setFocusRefused] = useState(false);
  useEffect(() => {
    if (!focusRefused || busy) return;
    firstRefusedRef.current?.focus();
    setFocusRefused(false);
  }, [focusRefused, busy]);
  /**
   * Issue #943 — past the build limit the cart is built in steps of `QUICK_ORDER_BUILD_MAX_ITEMS`.
   * `leftOut` holds the file lines a step reported as not added: they stay on the preview, and the
   * next step does not send them again. `remaining` is how many lines the last step left, said
   * beside its report.
   */
  const [leftOut, setLeftOut] = useState<ReadonlySet<number>>(() => new Set());
  const [remaining, setRemaining] = useState<number | null>(null);
  const limitNoticeId = useId();
  /** The step button is disabled while the step runs; the focus returns to it afterwards. */
  const cartButtonRef = useRef<HTMLButtonElement | null>(null);
  const [focusCartButton, setFocusCartButton] = useState(false);
  useEffect(() => {
    if (!focusCartButton || busy) return;
    cartButtonRef.current?.focus();
    setFocusCartButton(false);
  }, [focusCartButton, busy]);

  // Counted off the rows rather than read from `summary.warningCount`, which is
  // optional: the note then cannot disagree with the badges below it.
  const warnedCount = preview?.recognized.filter((r) => r.warning).length ?? 0;
  // FR-104 — a marked row still on the preview holds both builds back: the same lines would be refused again.
  const heldBack = refusedLines !== null && (preview?.recognized.some((r) => refusedLines.has(String(r.line))) ?? false);
  // Issue #943 — a cart build takes at most 200 lines: past that, the cart is built in steps. A quote
  // request takes up to 1,000, the whole preview at once; past that it waits. Each action that is
  // held back is described by the notice that says why.
  const overLimit = (preview?.recognized.length ?? 0) > QUICK_ORDER_BUILD_MAX_ITEMS;
  const overQuoteLimit = (preview?.recognized.length ?? 0) > QUICK_ORDER_QUOTE_REQUEST_BUILD_MAX_ITEMS;
  const step = preview && overLimit ? buildStepIndices(preview.recognized, leftOut) : [];
  const describedByWith = (held: boolean): string | undefined =>
    [heldBack ? refusedHintId : null, held ? limitNoticeId : null].filter(Boolean).join(' ') || undefined;
  /**
   * Issue #943, coordinator ruling (b) — the lines the customer's full cart refused are not listed
   * one by one: the cart being full is said once, and the lines stay on the preview to send again.
   * The link to the customer's cart is offered to an operator who may open it (`carts:read`, the
   * cart screen's own gate). It needs no presence gate of its own: only a build `carts` answered
   * carries the `cartId` it points at, and with `carts` off the build is refused whole.
   */
  const canOpenCart = useAuth().hasPermission('carts:read');
  /**
   * Issue #943 — a cart build whose answer did not come back (`buildOutcomeUnknown`) may have added
   * the lines; the preview is as it was, so a retry would add them again. The screen says so before
   * the operator tries again, with a link to the customer's cart: the one an earlier build for this
   * customer answered with, else the cart list (most recent activity first), whose screen exists
   * only while `carts` is present.
   */
  const [outcomeUnknown, setOutcomeUnknown] = useState(false);
  const [knownCart, setKnownCart] = useState<{ customerAccountId: string; organizationId: string; cartId: string } | null>(null);
  const cartsPresent = useModulePresence().isPresent('carts');
  const unknownOutcomeCart =
    knownCart && knownCart.customerAccountId === customerAccountId.trim() && knownCart.organizationId === organizationId.trim()
      ? knownCart.cartId
      : null;
  const listedRejections = result?.rejected?.filter((line) => !isCartFullRefusal(line)) ?? [];
  const cartFull = result?.rejected?.some(isCartFullRefusal) ?? false;

  async function runImport(input: {
    csv?: string;
    file?: { filename: string; contentBase64: string };
  }): Promise<void> {
    setBusy(true);
    setError(null);
    setResult(null);
    setRefusedLines(null);
    setOutcomeUnknown(false);
    setLeftOut(new Set());
    setRemaining(null);
    try {
      setPreview(await adminQuickOrderImport(input));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('onBehalf.error.import'));
    } finally {
      setBusy(false);
    }
  }

  /** The cart a build answered with, for this customer, for the unknown-outcome notice's link. */
  function rememberCart(res: QuickOrderBuildResponse): void {
    if (res.target !== 'cart' || !res.cartId) return;
    setKnownCart({ customerAccountId: customerAccountId.trim(), organizationId: organizationId.trim(), cartId: res.cartId });
  }

  async function build(target: QuickOrderTarget): Promise<void> {
    if (!preview || preview.recognized.length === 0) return;
    if (!customerAccountId.trim() || !organizationId.trim()) {
      setError(t('onBehalf.error.missingCustomer'));
      return;
    }
    setBusy(true);
    setError(null);
    setRefusedLines(null);
    setOutcomeUnknown(false);
    setRemaining(null);
    const sent = preview.recognized;
    try {
      const res = await adminQuickOrderBuild({
        target,
        onBehalfOf: {
          customerAccountId: customerAccountId.trim(),
          organizationId: organizationId.trim(),
        },
        items: sent.map((r) => ({
          productId: r.productId,
          variantId: r.variantId,
          quantity: r.quantity,
        })),
      });
      setBuiltSkus(sent.map((r) => r.sku));
      setResult(res);
      rememberCart(res);
    } catch (err) {
      const refusal = productVisibilityLineRefusalOf(err);
      if (refusal !== null) {
        // The server's sentence as it is, once: it names no product, category or price (TM-15).
        setRefusedLines(refusedLineKeys(refusal, sent.map((r) => String(r.line))));
        setError(refusal.message);
        setFocusRefused(true);
      } else if (target === 'cart' && buildOutcomeUnknown(err)) {
        setOutcomeUnknown(true);
      } else {
        setError(err instanceof ApiError ? err.message : t('onBehalf.error.build'));
      }
    } finally {
      setBusy(false);
    }
  }

  /**
   * Issue #943 — sends the next step's lines (at most `QUICK_ORDER_BUILD_MAX_ITEMS`) to the cart and
   * keeps the rest on the preview. The server still refuses a build of more.
   */
  async function buildStep(): Promise<void> {
    if (!preview || step.length === 0) return;
    if (!customerAccountId.trim() || !organizationId.trim()) {
      setError(t('onBehalf.error.missingCustomer'));
      return;
    }
    setBusy(true);
    setError(null);
    setRefusedLines(null);
    setOutcomeUnknown(false);
    const sent = step.map((index) => preview.recognized[index]!);
    try {
      const res = await adminQuickOrderBuild({
        target: 'cart',
        onBehalfOf: {
          customerAccountId: customerAccountId.trim(),
          organizationId: organizationId.trim(),
        },
        items: sent.map((r) => ({
          productId: r.productId,
          variantId: r.variantId,
          quantity: r.quantity,
        })),
      });
      const after = previewAfterStep(preview, step, res.rejected ?? [], leftOut);
      setBuiltSkus(sent.map((r) => r.sku));
      setResult(res);
      rememberCart(res);
      setPreview(after.preview);
      setLeftOut(after.leftOut);
      setRemaining(after.preview.recognized.length);
      setFocusCartButton(true);
    } catch (err) {
      const refusal = productVisibilityLineRefusalOf(err);
      if (refusal !== null) {
        setRefusedLines(refusedLineKeys(refusal, sent.map((r) => String(r.line))));
        setError(refusal.message);
        setFocusRefused(true);
      } else if (buildOutcomeUnknown(err)) {
        setOutcomeUnknown(true);
      } else {
        setError(err instanceof ApiError ? err.message : t('onBehalf.error.build'));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('onBehalf.page.title')}
      />

      <RouteTabsZone name="order.entry.tabs" props={{}} className="mb-4" />

      {error && refusedLines === null ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {/* The visibility refusal moves the focus to the first marked row, whose note is read then:
          its sentence is announced politely, once, by a region mounted empty from the first render
          (WCAG 4.1.3); the banner inside it is not a live region of its own. */}
      <div role="status" data-visibility-refusal-message="">
        {error && refusedLines !== null ? (
          <Alert variant="destructive" live="off">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
      </div>

      {/* Feature 194 — a cart build that added nothing is not a success to
          announce: only the list of lines not added below is shown. */}
      {result && (result.target !== 'cart' || (result.addedCount ?? 0) > 0) ? (
        <Alert live="polite">
          <AlertDescription>
            {result.target === 'cart'
              ? t('onBehalf.success.cartAdded', { id: result.cartId ?? '', count: result.addedCount ?? 0 })
              : t('onBehalf.success.quoteRequest', { id: result.quoteRequestId ?? '' })}
          </AlertDescription>
        </Alert>
      ) : null}

      {/* Feature 155 (FR-011 (b)), feature 194 — the cart was built with every
          line it could take, and without these, in request order, each with why.
          Amber, not red: the build succeeded, and the remedy is the operator's
          (change the quantity or the line, or build a quote request instead). */}
      {listedRejections.length > 0 ? (
        <Alert variant="warning" live="assertive">
          <AlertTitle>{t('onBehalf.build.rejectedTitle')}</AlertTitle>
          <AlertDescription>
            <ul className="list-disc space-y-0.5 pl-5">
              {listedRejections.map((line) => (
                <li key={line.index}>{buildRejectionLabel(line, t, builtSkus[line.index] ?? line.productId)}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}

      {/* Issue #943 — the customer's cart is full: said once, whatever the number of lines it refused. */}
      {cartFull ? (
        <Alert variant="warning" live="polite">
          <AlertDescription>
            <p>{t('onBehalf.build.cartFull')}</p>
            {canOpenCart && result?.cartId ? (
              <p>
                <Link to={`/carts/${result.cartId}`} className="font-medium text-primary underline-offset-4 hover:underline">
                  {t('onBehalf.build.openCart')}
                </Link>
              </p>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      {/* Issue #943 — the build's answer did not come back: the lines may already be in the cart. */}
      {outcomeUnknown ? (
        <Alert variant="warning" live="assertive">
          <AlertDescription>
            <p>{t('onBehalf.build.outcomeUnknown')}</p>
            {canOpenCart && (unknownOutcomeCart || cartsPresent) ? (
              <p>
                <Link
                  to={unknownOutcomeCart ? `/carts/${unknownOutcomeCart}` : '/carts'}
                  className="font-medium text-primary underline-offset-4 hover:underline"
                >
                  {t(unknownOutcomeCart ? 'onBehalf.build.openCart' : 'onBehalf.build.openCarts')}
                </Link>
              </p>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      {/* Issue #943 — after a step, how many lines are still to add. */}
      {remaining !== null ? (
        <Alert live="polite">
          <AlertDescription>{t('onBehalf.step.remaining', { count: remaining })}</AlertDescription>
        </Alert>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{t('onBehalf.customer.title')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div>
            <Label htmlFor="customerAccountId">{t('onBehalf.customer.account')}</Label>
            <CustomerPicker
              id="customerAccountId"
              value={customerAccountId || null}
              onChange={(v) => setCustomerAccountId(v ?? '')}
              placeholder={t('onBehalf.customer.accountPlaceholder')}
              emptyMessage={t('onBehalf.customer.accountEmpty')}
              ariaLabel={t('onBehalf.customer.account')}
            />
          </div>
          <div>
            <Label htmlFor="organizationId">{t('onBehalf.customer.organization')}</Label>
            <OrganizationPicker
              id="organizationId"
              value={organizationId || null}
              onChange={(v) => setOrganizationId(v ?? '')}
              placeholder={t('onBehalf.customer.organizationPlaceholder')}
              emptyMessage={t('onBehalf.customer.organizationEmpty')}
              ariaLabel={t('onBehalf.customer.organization')}
            />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('onBehalf.import.title')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <FileDropzone
            label={t('onBehalf.import.dropzone')}
            selectedLabel={(name) => t('onBehalf.import.selectedFile', { name })}
            onFile={(filename, contentBase64) => void runImport({ file: { filename, contentBase64 } })}
          />
          <div>
            <Label htmlFor="csv">{t('onBehalf.import.pasteLabel')}</Label>
            <Textarea
              id="csv"
              rows={6}
              value={csv}
              onChange={(e) => setCsv(e.target.value)}
              // Sample data, not prose — intentionally not translated.
              placeholder={'sku,quantity\nEXAMPLE-SIMPLE-001,10'}
              style={{ fontFamily: 'monospace' }}
            />
          </div>
          <Button disabled={busy || !csv.trim()} onClick={() => void runImport({ csv })}>
            {t('onBehalf.import.preview')}
          </Button>
        </CardContent>
      </Card>

      {preview ? (
        <Card>
          <CardHeader>
            <CardTitle>
              {t('onBehalf.preview.title')} (
              {t('onBehalf.preview.summary', {
                recognized: preview.summary.recognizedCount,
                rejected: preview.summary.rejectedCount,
              })}
              {preview.summary.truncated ? `, ${t('onBehalf.preview.truncated')}` : ''})
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {warnedCount > 0 ? (
              <Alert variant="warning">
                <AlertDescription>{t('onBehalf.minimum.note', { count: warnedCount })}</AlertDescription>
              </Alert>
            ) : null}
            {preview.recognized.length > 0 ? (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('onBehalf.column.line')}</TableHead>
                    <TableHead>{t('onBehalf.column.sku')}</TableHead>
                    <TableHead>{t('onBehalf.column.variant')}</TableHead>
                    <TableHead>{t('onBehalf.column.quantity')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {preview.recognized.map((r, index) => (
                    <TableRow key={r.line}>
                      <TableCell>{r.line}</TableCell>
                      <TableCell className={refusedLines?.has(String(r.line)) ? 'min-w-48' : undefined}>
                        <div>{r.sku}</div>
                        {/* FR-104 — in words with an icon, never by colour alone. */}
                        {refusedLines?.has(String(r.line)) ? (
                          <p
                            data-visibility-refused=""
                            ref={
                              preview.recognized.findIndex((row) => refusedLines.has(String(row.line))) === index
                                ? firstRefusedRef
                                : undefined
                            }
                            tabIndex={-1}
                            className="mt-1 flex items-start gap-1 text-xs font-medium text-destructive focus:outline-none focus:ring-2 focus:ring-ring"
                          >
                            <EyeOff className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                            <span>
                              {/* The row's context, read with the note when the focus lands on it. */}
                              <span className="sr-only">
                                {t('onBehalf.visibility.line.context', { line: r.line, sku: r.sku })}
                              </span>
                              {t('onBehalf.visibility.line.outside')}
                            </span>
                          </p>
                        ) : null}
                      </TableCell>
                      <TableCell>{r.resolvedVariantSku ?? '—'}</TableCell>
                      <TableCell>
                        <div className="tabular-nums">{r.quantity}</div>
                        {r.warning ? (
                          <>
                            <Badge variant="warning" className="mt-1">
                              <span>{t('onBehalf.minimum.badge', { minimum: r.warning.minimum })}</span>
                            </Badge>
                            {r.warning.productTotal !== r.quantity ? (
                              <div className="mt-0.5 text-xs text-muted-foreground">
                                {t('onBehalf.minimum.fileTotal', { productTotal: r.warning.productTotal })}
                              </div>
                            ) : null}
                          </>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : (
              <p className="text-sm text-muted-foreground" role="status">
                {t(previewEmptyKey(preview.summary))}
              </p>
            )}

            {preview.rejected.length > 0 ? (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('onBehalf.column.line')}</TableHead>
                    <TableHead>{t('onBehalf.column.reason')}</TableHead>
                    <TableHead>{t('onBehalf.column.raw')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {preview.rejected.map((r) => (
                    <TableRow key={`r-${r.line}`}>
                      <TableCell>{r.line}</TableCell>
                      <TableCell>{rejectionReasonLabel(r, t)}</TableCell>
                      <TableCell>
                        <code>{r.raw}</code>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : null}

            {preview.recognized.length > 0 ? (
              <div className="space-y-2">
                <div className="flex flex-wrap gap-2">
                  {/* Issue #943 — one button, so the focus it holds survives the step. */}
                  <Button
                    ref={cartButtonRef}
                    disabled={busy || heldBack || (overLimit && step.length === 0)}
                    aria-describedby={describedByWith(overLimit)}
                    onClick={() => void (overLimit ? buildStep() : build('cart'))}
                  >
                    {step.length > 0
                      ? t('onBehalf.action.buildCartStep', { count: step.length })
                      : t('onBehalf.action.buildCart')}
                  </Button>
                  <Button
                    variant="outline"
                    disabled={busy || heldBack || overQuoteLimit}
                    aria-describedby={describedByWith(overQuoteLimit)}
                    onClick={() => void build('quote_request')}
                  >
                    {t('onBehalf.action.buildQuoteRequest')}
                  </Button>
                </div>
                {/* FR-104 — while marked rows are on the preview, why the builds wait: always
                    visible beside them, and describing them. */}
                {heldBack ? (
                  <p id={refusedHintId} className="text-sm text-muted-foreground">
                    {t('onBehalf.visibility.refused.hint')}
                  </p>
                ) : null}
                {overLimit ? (
                  // With no step left (every line left out by an earlier one), the notice says what to do.
                  <p id={limitNoticeId} className="text-sm text-muted-foreground">
                    {t(step.length > 0 ? 'onBehalf.buildLimit.notice' : 'onBehalf.buildLimit.noStep', {
                      count: preview.recognized.length,
                      max: QUICK_ORDER_BUILD_MAX_ITEMS,
                    })}
                    {overQuoteLimit
                      ? ` ${t('onBehalf.buildLimit.quote', { quoteMax: QUICK_ORDER_QUOTE_REQUEST_BUILD_MAX_ITEMS })}`
                      : null}
                  </p>
                ) : null}
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}

/**
 * The registry loads a route component through a dynamic-import factory and
 * reads its default export (feature 091, FR-013). The named export stays: it is
 * the spelling this module's own code and its tests use.
 */
export default QuickOrderOnBehalfPage;
