import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  CatalogProductReadPort,
  CatalogProductRecord,
  EmailMailerPort,
  TemplateEmailPort,
  TranslationLanguage,
} from '@endora-commerce/contracts';
import { messageLanguageOf, type SettingsReadPort } from '@endora-commerce/platform/kernel';
import { z } from 'zod';
import type { VisibilityPredicate } from '@endora-commerce/contracts';
import { NO_PRODUCT_PREDICATE, clauseSql } from './admin-product-visibility.js';
import { StockLevel } from '../entities/stock-level.entity.js';
import { INVENTORY_SETTING_CODES } from '../../manifest.js';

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

export interface AdjustedPayload {
  productId: string;
  warehouseId: string;
  variantId: string | null;
  before: number;
  after: number;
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
    /** Channel id used to read inventory settings — typically the
     *  system default. */
    private readonly settingsChannelId?: string,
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
      `select sl.product_id, sum(sl.on_hand) as on_hand from stock_levels sl${only.sql} group by sl.product_id`,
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
    const em = this.emFactory();
    const product = await this.catalogProducts.findById(payload.productId);
    if (!product || !product.manageStock) return;
    const threshold = product.lowStockThreshold;
    if (threshold === null) return;

    // Recompute cumulative across all warehouses (the event payload only
    // carries one warehouse's delta). before/after for the cumulative
    // crossing is `cumulativeBefore = (newCumulative - delta)`.
    // `em.execute`, not `em.getKnex()` — same reason as the report above.
    const sumRows = (await em.execute(
      `select sum(on_hand) as on_hand from stock_levels where product_id = ?`,
      [product.id],
    )) as Array<{ on_hand: string | null }>;
    const cumulativeAfter = Number(sumRows[0]?.on_hand ?? 0);
    const cumulativeBefore = cumulativeAfter - (payload.after - payload.before);

    if (cumulativeBefore > threshold && cumulativeAfter <= threshold) {
      await this.fireEmail(product, cumulativeAfter, threshold);
    }
  }

  private async fireEmail(
    product: CatalogProductRecord,
    cumulative: number,
    threshold: number,
  ): Promise<void> {
    const recipient = await this.resolveRecipient();
    if (!recipient) return;
    const productName = product.name || product.sku;
    const messageId = `inventory.low-stock:${product.id}:${Date.now()}`;
    const meta = { productId: product.id, cumulativeOnHand: cumulative, threshold };
    // Resolved once and handed to both paths (issue #2581): the template reads
    // the tag as its content language, the fallback its enabled primary language.
    const contentLanguage = (await this.language.resolveAlertLanguage?.()) ?? null;
    if (this.templateEmail) {
      const sent = await this.templateEmail.trySend({
        code: 'low_stock_alert',
        to: recipient,
        messageId,
        variables: {
          product: { name: productName, sku: product.sku },
          cumulativeOnHand: cumulative,
          threshold,
        },
        meta,
        ...(contentLanguage ? { language: contentLanguage } : {}),
      });
      if (sent) return;
    }
    const bundleLanguage = messageLanguageOf(contentLanguage);
    const params = { name: String(productName), sku: product.sku, cumulative, threshold };
    const outcome = await this.mailer.send({
      messageId,
      to: recipient,
      subject: await this.prose('lowStockAlert.email.subject', bundleLanguage, params),
      text: await this.prose('lowStockAlert.email.text', bundleLanguage, params),
      kind: 'low_stock_alert',
      meta,
    });
    // Only the transport's refusal is named here. `logged` (issue #186) is the
    // console driver saying no mail server is configured: it has already
    // written the message to the log itself, and the delivery record says so.
    if (outcome.status === 'suppressed') {
      // This fires from a crossing detector with no caller to answer, so the
      // non-send is named here and durable in D-59's record.
      console.warn('[inventory] the low-stock alert was not sent', {
        productId: product.id,
        reason: outcome.reason,
      });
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

  private async resolveRecipient(): Promise<string | null> {
    if (this.settingsService && this.settingsChannelId) {
      try {
        const value = await this.settingsService.get(
          INVENTORY_SETTING_CODES.LOW_STOCK_ALERT_RECIPIENT_EMAIL,
          this.settingsChannelId,
          z.string(),
        );
        if (value && value.trim().length > 0) return value.trim();
      } catch {
        // fall through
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
