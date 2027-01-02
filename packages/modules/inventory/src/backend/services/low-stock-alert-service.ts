import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  CatalogProductReadPort,
  CatalogProductRecord,
  EmailMailerPort,
  StockSyncVariantStock,
  TemplateEmailPort,
  TranslationLanguage,
} from '@endora-commerce/contracts';
import { messageLanguageOf, type SettingsReadPort } from '@endora-commerce/platform/kernel';
import { z } from 'zod';
import type { VisibilityPredicate } from '@endora-commerce/contracts';
import { NO_PRODUCT_PREDICATE, clauseSql } from './admin-product-visibility.js';
import { StockLevel } from '../entities/stock-level.entity.js';
import { INVENTORY_SETTING_CODES } from '../../manifest.js';
import { countedOnHand, countedRows, perVariantProducts, productStockMode } from './stock-scope.js';

/**
 * Feature 047 — sending via the admin-editable templates: `transactional_emails`'
 * published `TemplateEmailPort`, which since issue #1256 also takes the
 * recipient's channel and language.
 */
export type InventoryTemplateEmailPort = TemplateEmailPort;

/**
 * Issue #2581 — the alert's own fallback text, used when its template is not
 * available. The sentences live in this module's bundle; this table keeps their
 * English as the last tier, held equal to `i18n/en.json` by
 * `low-stock-alert-fallback.test.ts`.
 */
const LOW_STOCK_PROSE_EN = {
  'lowStockAlert.email.subject': 'Low stock: {name}',
  'lowStockAlert.email.text':
    'Cumulative on-hand for "{name}" (SKU {sku}) has crossed the low-stock threshold.\n\n' +
    '  Current cumulative on-hand: {cumulative}\n  Threshold: {threshold}\n',
  'lowStockDigest.email.subject': 'Low stock after a stock update: {count}',
  'lowStockDigest.email.text':
    'Products a stock synchronisation or a stock file took to their low-stock threshold or below it: {count}\n\n{list}\n',
  'lowStockDigest.email.line': '{name} (SKU {sku}): {cumulative}, threshold {threshold}',
  'lowStockDigest.email.more': '…and {count} more. The Low stock screen in the admin panel lists every product.',
  'stockSyncVariants.email.subject': 'Stock of variants after a synchronisation: {warehouse}',
  'stockSyncVariants.email.text': 'A stock synchronisation of the warehouse {warehouse} named products with variants that need your attention:\n\n{list}\n\nThe Inventory screen in the admin panel shows the last synchronisation.\n',
  'stockSyncVariants.email.switchedToPerVariant': 'Each variant has its own stock from now on, in every warehouse: {skus}',
  'stockSyncVariants.email.stockLeftElsewhere': 'Stock still shared, because another warehouse has stock of the product. Set to the quantity sent for the product, or else to the sum of its variants: {skus}',
  'stockSyncVariants.email.partialProducts': 'Stock still shared, because a variant of the product was missing. Set to the quantity sent for the product, or else to the sum of its variants: {skus}',
  'stockSyncVariants.email.variantsNotInRun': 'Variants that were missing and were set to 0: {skus}',
  'stockSyncVariants.email.ignoredProductQuantities': 'Quantity not used, because it was sent for the product and each of its variants has its own stock: {skus}',
} as const;

type LowStockProseKey = keyof typeof LOW_STOCK_PROSE_EN;

/**
 * `_i18n`'s `adminI18nService.translate`, bound to this module's bundle. It
 * answers `inventory.<key>` for a key no bundle carries.
 */
export type InventoryTranslate = (
  key: string,
  language: TranslationLanguage,
  params?: Record<string, string | number>,
) => Promise<string>;

/**
 * Issue #2581 — the alert's one language and the bundle it is written from.
 *
 * The alert has no request and one platform-side mailbox, so its language is
 * the system-default channel's default language (owner ruling Q6 of the i18n
 * batch), resolved once per alert and handed to both the template send and the
 * fallback text, which therefore cannot diverge.
 */
export interface LowStockAlertLanguage {
  /** The system-default channel's `defaultLanguage` (a BCP-47 tag), or `null`. */
  resolveAlertLanguage?: () => Promise<string | null>;
  translate?: InventoryTranslate;
}

export interface LowStockSummaryRow {
  productId: string;
  productSku: string;
  productName: string;
  cumulativeOnHand: number;
  lowStockThreshold: number;
}

/**
 * How many products a synchronisation's digest lists, lowest stock first. A run can empty tens of
 * thousands of products; the message says how many more there are.
 */
export const LOW_STOCK_DIGEST_PRODUCTS_MAX = 50;

/** How many SKUs one line of the message about variants lists. */
const VARIANT_REPORT_SKUS_MAX = 50;

/** In the order an operator acts on them: what a buyer may be missing first. */
const VARIANT_REPORT_LINES = [
  'stockLeftElsewhere',
  'partialProducts',
  'ignoredProductQuantities',
  'variantsNotInRun',
  'switchedToPerVariant',
] as const satisfies ReadonlyArray<keyof StockSyncVariantStock>;

/** How many changed products one read of the digest covers. */
const LOW_STOCK_DIGEST_READ_CHUNK = 1000;

export interface AdjustedPayload {
  productId: string;
  warehouseId: string;
  variantId: string | null;
  before: number;
  after: number;
  /** The stock synchronisation that made the change, when one did. */
  syncId?: string;
  /** The stock file that made the change, when one did (issue #3589). */
  importId?: string;
  /** The product's total before, on the write that made it count stock per variant (issue #3558). */
  cumulativeBefore?: number;
}

/** One alert, in both the forms it can be sent in. */
interface AlertMessage {
  code: 'low_stock_alert' | 'low_stock_digest' | 'stock_sync_variants';
  messageId: string;
  variables: Record<string, unknown>;
  meta: Record<string, unknown>;
  /** The plain text sent when the template is not available, in `language`. */
  fallback: (language: TranslationLanguage) => Promise<{ subject: string; text: string }>;
}

/**
 * LowStockAlertService (US4 / FR-013).
 *
 * Listens for `inventory.adjusted.v1` and fires a single email per
 * crossing — that is, when *cumulative* on-hand for a product drops
 * from above the threshold to at-or-below it. The crossing detector
 * is platform-wide (not per-channel) because the recipient is a
 * single platform-side mailbox configured by
 * `inventory.low_stock_alert_recipient_email`.
 *
 * A stock synchronisation and a stock file change many products at once, so their
 * crossings go out together as one digest (`sendDigest`, issues #2897, #3589).
 *
 * `listLowStock()` powers the admin Home Stock Alerts panel + the
 * dedicated `/inventory/low-stock` page.
 */
export class LowStockAlertService {
  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly mailer: EmailMailerPort,
    /**
     * `catalogProductReadPort`, owned by `catalog` (feature 075, Phase C). The
     * crossing detector and the admin panel both need the product's SKU, name
     * and threshold, and both used to load the entity out of a table that is
     * still there when `catalog` is off — so a switched-off catalogue still
     * produced low-stock alerts about it.
     */
    private readonly catalogProducts: CatalogProductReadPort,
    private readonly settingsService?: SettingsReadPort,
    /** The channel whose value of `inventory.low_stock_alert_recipient_email` counts: the system default. */
    private readonly settingsChannel?: () => Promise<string | null>,
    private readonly templateEmail?: InventoryTemplateEmailPort,
    private readonly language: LowStockAlertLanguage = {},
  ) {}

  /**
   * Spec 202 (T052, FR-083) — `visible` is the caller's product predicate over
   * `"sl"."product_id"`: the report lists the products it lets through.
   */
  async listLowStock(visible: VisibilityPredicate = NO_PRODUCT_PREDICATE): Promise<LowStockSummaryRow[]> {
    const em = this.emFactory();
    const only = clauseSql(visible, 'where');
    // `em.execute`, not `em.getKnex()`: a knex handle takes its own pooled
    // connection, so the report would answer from outside a transaction the
    // caller holds open (issue #207).
    const rows = (await em.execute(
      `select sl.product_id, sum(sl.on_hand) filter (where ${countedRows('sl')}) as on_hand from stock_levels sl${only.sql} group by sl.product_id`,
      [...only.params],
    )) as Array<{ product_id: string; on_hand: string | null }>;
    if (rows.length === 0) return [];

    const productIds = rows.map((r) => r.product_id);
    const products = await this.catalogProducts.findByIds(productIds);
    const productById = new Map(products.map((p) => [p.id, p]));
    const result: LowStockSummaryRow[] = [];
    for (const row of rows) {
      const p = productById.get(row.product_id);
      if (!p) continue;
      if (!p.manageStock) continue;
      const threshold = p.lowStockThreshold;
      if (threshold === null) continue;
      const cumulative = Number(row.on_hand ?? 0);
      if (cumulative > threshold) continue;
      const productName = p.name || p.sku;
      result.push({
        productId: p.id,
        productSku: p.sku,
        productName: String(productName),
        cumulativeOnHand: cumulative,
        lowStockThreshold: threshold,
      });
    }
    return result;
  }

  /**
   * `inventory.adjusted.v1` — one e-mail per crossing of the product's low-stock
   * threshold. Registered in this module's `backend.ts` through `ctx.subscribe`,
   * so the alert stops with the module (issue #107); it used to be a bare
   * `eventBus.on` here, which kept mailing while `inventory` was switched off.
   */
  async handleAdjusted(payload: AdjustedPayload): Promise<void> {
    // A synchronisation and a file report their products together, in `sendDigest`.
    if (payload.syncId || payload.importId) return;
    const em = this.emFactory();
    const product = await this.catalogProducts.findById(payload.productId);
    if (!product || !product.manageStock) return;
    const threshold = product.lowStockThreshold;
    if (threshold === null) return;
    // Issue #3558 — a quantity that does not count crosses nothing: the product's own row once the
    // product counts stock per variant.
    if ((payload.variantId === null) !== ((await productStockMode(em, product.id)) === 'shared')) return;

    // Recompute cumulative across all warehouses (the event payload only
    // carries one warehouse's delta). before/after for the cumulative
    // crossing is `cumulativeBefore = (newCumulative - delta)`.
    // `em.execute`, not `em.getKnex()` — same reason as the report above.
    const sumRows = (await em.execute(
      `select sum(on_hand) as on_hand from stock_levels sl where product_id = ? and ${countedRows('sl')}`,
      [product.id],
    )) as Array<{ on_hand: string | null }>;
    const cumulativeAfter = Number(sumRows[0]?.on_hand ?? 0);
    const cumulativeBefore = payload.cumulativeBefore ?? cumulativeAfter - (payload.after - payload.before);

    if (cumulativeBefore > threshold && cumulativeAfter <= threshold) {
      await this.fireEmail(product, cumulativeAfter, threshold);
    }
  }

  /**
   * `inventory.product_stock_shared.v1` and `inventory.product_stock_split.v1` — the quantities an
   * operator gave may be less than what counted before.
   */
  async handleProductStockModeChanged(payload: { productId: string; cumulativeBefore: number }): Promise<void> {
    const product = await this.catalogProducts.findById(payload.productId);
    if (!product || !product.manageStock || product.lowStockThreshold === null) return;
    const after = await countedOnHand(this.emFactory(), product.id);
    if (payload.cumulativeBefore > product.lowStockThreshold && after <= product.lowStockThreshold) {
      await this.fireEmail(product, after, product.lowStockThreshold);
    }
  }

  /**
   * One e-mail listing the products a stock synchronisation or a stock file (`runId`)
   * took to their low-stock threshold or below it; none when there is no such product.
   *
   * `changes` has one entry per product, whose delta is the product's whole
   * delta: the change of its own levels in the run or, with
   * `ofVariants`, of the total of its variants (issue #3558).
   */
  async sendDigest(
    runId: string,
    changes: readonly { productId: string; before: number; after: number; ofVariants?: true }[],
  ): Promise<void> {
    // Only a decrease can cross.
    const lowered = changes.filter((change) => change.after < change.before);
    if (lowered.length === 0) return;
    const crossed: LowStockSummaryRow[] = [];
    for (let at = 0; at < lowered.length; at += LOW_STOCK_DIGEST_READ_CHUNK) {
      crossed.push(...(await this.crossedBy(lowered.slice(at, at + LOW_STOCK_DIGEST_READ_CHUNK))));
    }
    if (crossed.length === 0) return;
    crossed.sort((a, b) => a.cumulativeOnHand - b.cumulativeOnHand || a.productSku.localeCompare(b.productSku));

    const count = crossed.length;
    const listed = crossed.slice(0, LOW_STOCK_DIGEST_PRODUCTS_MAX);
    const more = count - listed.length;
    await this.deliver({
      code: 'low_stock_digest',
      messageId: `inventory.low-stock-digest:${runId}`,
      variables: {
        digest: {
          productCount: count,
          products: listed.map((row) => ({
            name: row.productName,
            sku: row.productSku,
            cumulativeOnHand: row.cumulativeOnHand,
            threshold: row.lowStockThreshold,
          })),
          productList: listed
            .map((row) => `${row.productName} (${row.productSku}): ${row.cumulativeOnHand} / ${row.lowStockThreshold}`)
            .join('\n'),
          ...(more > 0 ? { moreCount: more } : {}),
        },
      },
      meta: { runId, productCount: count },
      fallback: async (language) => {
        const lines: string[] = [];
        for (const row of listed) {
          lines.push(
            await this.prose('lowStockDigest.email.line', language, {
              name: row.productName,
              sku: row.productSku,
              cumulative: row.cumulativeOnHand,
              threshold: row.lowStockThreshold,
            }),
          );
        }
        if (more > 0) lines.push(await this.prose('lowStockDigest.email.more', language, { count: more }));
        return {
          subject: await this.prose('lowStockDigest.email.subject', language, { count }),
          text: await this.prose('lowStockDigest.email.text', language, { count, list: lines.join('\n') }),
        };
      },
    });
  }

  /**
   * Issue #3558 — one e-mail that says what a stock synchronisation did with the stock of variants,
   * when it changed how a product counts, or could not use what it was sent. An ERP sends the same
   * mistake with every run, so only a SKU that the warehouse's run before (`previous`) did not
   * report under the same heading is a reason to write again, and a shorter list is none.
   */
  async sendVariantStockReport(
    syncId: string,
    warehouseCode: string,
    stock: StockSyncVariantStock,
    previous: StockSyncVariantStock | null,
  ): Promise<void> {
    const isNew = VARIANT_REPORT_LINES.some((key) => {
      const { count, skus } = stock[key];
      const known = key === 'switchedToPerVariant' ? undefined : previous?.[key];
      if (count > (known?.count ?? 0)) return true;
      if (!known) return false;
      // The lists are sorted and cut off: a SKU behind the last one listed may have been reported too.
      const last = known.count > known.skus.length ? known.skus.at(-1) : undefined;
      return skus.some((sku) => !known.skus.includes(sku) && (last === undefined || sku < last));
    });
    if (!isNew) return;
    const lines = VARIANT_REPORT_LINES.flatMap((key) => {
      const { count, skus } = stock[key];
      const listed = skus.slice(0, VARIANT_REPORT_SKUS_MAX);
      return count === 0 ? [] : [{ key, skus: `${listed.join(', ')}${count > listed.length ? ` … (+${count - listed.length})` : ''}` }];
    });
    await this.deliver({
      code: 'stock_sync_variants',
      messageId: `inventory.stock-sync-variants:${syncId}`,
      variables: { sync: { warehouse: warehouseCode, ...Object.fromEntries(lines.map((line) => [line.key, line.skus])) } },
      meta: { syncId, warehouse: warehouseCode },
      fallback: async (language) => {
        const list: string[] = [];
        for (const { key, skus } of lines) list.push(await this.prose(`stockSyncVariants.email.${key}`, language, { skus }));
        return {
          subject: await this.prose('stockSyncVariants.email.subject', language, { warehouse: warehouseCode }),
          text: await this.prose('stockSyncVariants.email.text', language, { warehouse: warehouseCode, list: list.join('\n') }),
        };
      },
    });
  }

  /** The products among `changes` whose cumulative on-hand crossed their threshold downwards. */
  private async crossedBy(
    changes: readonly { productId: string; before: number; after: number; ofVariants?: true }[],
  ): Promise<LowStockSummaryRow[]> {
    // A change of a product's own row does not count once the product counts per variant.
    const perVariant = await perVariantProducts(this.emFactory(), changes.map((change) => change.productId));
    const counting = changes.filter((change) => perVariant.has(change.productId) === (change.ofVariants === true));
    const products = (await this.catalogProducts.findByIds(counting.map((change) => change.productId))).filter(
      (product) => product.manageStock && product.lowStockThreshold !== null,
    );
    if (products.length === 0) return [];
    const sums = (await this.emFactory().execute(
      `select product_id, sum(on_hand) as on_hand from stock_levels sl
        where ${countedRows('sl')} and product_id in (select (jsonb_array_elements_text(?::jsonb))::uuid) group by product_id`,
      [JSON.stringify(products.map((product) => product.id))],
    )) as Array<{ product_id: string; on_hand: string | null }>;
    const onHandById = new Map(sums.map((row) => [row.product_id, Number(row.on_hand ?? 0)]));
    const deltaById = new Map(counting.map((change) => [change.productId, change.after - change.before]));
    return products.flatMap((product) => {
      const threshold = product.lowStockThreshold!;
      const cumulativeAfter = onHandById.get(product.id) ?? 0;
      const cumulativeBefore = cumulativeAfter - deltaById.get(product.id)!;
      if (cumulativeBefore <= threshold || cumulativeAfter > threshold) return [];
      return [
        {
          productId: product.id,
          productSku: product.sku,
          productName: String(product.name || product.sku),
          cumulativeOnHand: cumulativeAfter,
          lowStockThreshold: threshold,
        },
      ];
    });
  }

  private async fireEmail(
    product: CatalogProductRecord,
    cumulative: number,
    threshold: number,
  ): Promise<void> {
    const productName = String(product.name || product.sku);
    await this.deliver({
      code: 'low_stock_alert',
      messageId: `inventory.low-stock:${product.id}:${Date.now()}`,
      variables: {
        product: { name: productName, sku: product.sku },
        cumulativeOnHand: cumulative,
        threshold,
      },
      meta: { productId: product.id, cumulativeOnHand: cumulative, threshold },
      fallback: async (language) => {
        const params = { name: productName, sku: product.sku, cumulative, threshold };
        return {
          subject: await this.prose('lowStockAlert.email.subject', language, params),
          text: await this.prose('lowStockAlert.email.text', language, params),
        };
      },
    });
  }

  /** Sends `message` to the configured mailbox: its template, else its plain text. */
  private async deliver(message: AlertMessage): Promise<void> {
    const recipient = await this.resolveRecipient();
    if (!recipient) return;
    const { code, messageId, variables, meta } = message;
    // Resolved once and handed to both paths (issue #2581): the template reads
    // the tag as its content language, the fallback its enabled primary language.
    const contentLanguage = (await this.language.resolveAlertLanguage?.()) ?? null;
    if (this.templateEmail) {
      const sent = await this.templateEmail.trySend({
        code,
        to: recipient,
        messageId,
        variables,
        meta,
        ...(contentLanguage ? { language: contentLanguage } : {}),
      });
      if (sent) return;
    }
    const outcome = await this.mailer.send({
      messageId,
      to: recipient,
      ...(await message.fallback(messageLanguageOf(contentLanguage))),
      kind: code,
      meta,
    });
    // Only the transport's refusal is named here. `logged` (issue #186) is the
    // console driver saying no mail server is configured: it has already
    // written the message to the log itself, and the delivery record says so.
    if (outcome.status === 'suppressed') {
      // An alert has no caller to answer, so the non-send is named here and
      // durable in D-59's record.
      console.warn('[inventory] the low-stock alert was not sent', { ...meta, reason: outcome.reason });
    }
  }

  /** One sentence of the fallback in `language`, English when the bundle cannot answer. */
  private async prose(
    key: LowStockProseKey,
    language: TranslationLanguage,
    params: Record<string, string | number>,
  ): Promise<string> {
    const translate = this.language.translate;
    if (translate) {
      try {
        const text = await translate(key, language, params);
        if (text !== `inventory.${key}`) return text;
      } catch {
        // The English tier below is the answer to an unreachable bundle.
      }
    }
    return LOW_STOCK_PROSE_EN[key].replace(/\{(\w+)\}/g, (match, name: string) =>
      params[name] != null ? String(params[name]) : match,
    );
  }

  /**
   * The mailbox set in Settings, as the system-default channel has it: an alert is about a product
   * across every channel. Empty, or not readable, the environment variable.
   */
  private async resolveRecipient(): Promise<string | null> {
    if (this.settingsService && this.settingsChannel) {
      try {
        const channelId = await this.settingsChannel();
        if (channelId) {
          const value = await this.settingsService.get(
            INVENTORY_SETTING_CODES.LOW_STOCK_ALERT_RECIPIENT_EMAIL,
            channelId,
            z.string(),
          );
          if (value && value.trim().length > 0) return value.trim();
        }
      } catch (error) {
        console.warn('[inventory] the low-stock alert recipient could not be read from Settings', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return process.env['INVENTORY_LOW_STOCK_RECIPIENT'] ?? null;
  }

  /**
   * Stand-in helper used by tests + the StockLevel mutation paths to
   * satisfy the unused-stock entity import. Removing it would risk
   * the pruner stripping the import in incremental builds.
   */
  static getStockLevelEntity(): typeof StockLevel {
    return StockLevel;
  }
}
