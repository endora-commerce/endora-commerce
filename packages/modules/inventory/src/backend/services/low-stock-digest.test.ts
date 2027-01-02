import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  CatalogProductReadPort,
  EmailMailerPort,
  EmailMailerSendInput,
  TemplateEmailSendInput,
} from '@endora-commerce/contracts';
import { renderDirectives } from '@endora-commerce/email-components/directives/directive-engine';
import { renderEmailHtml } from '@endora-commerce/email-components/render/render-email-html';
import { renderEmailText } from '@endora-commerce/email-components/render/render-email-text';
import type { PuckDataTree } from '@endora-commerce/email-components/schema/envelope';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

import { LOW_STOCK_ALERT_DEFAULT, LOW_STOCK_DIGEST_DEFAULT, STOCK_SYNC_VARIANTS_DEFAULT } from '../email-templates/transactional-defaults.js';
import { LOW_STOCK_DIGEST_PRODUCTS_MAX, LowStockAlertService } from './low-stock-alert-service.js';

/**
 * Issue #2897 — a stock synchronisation reports the products it took to their
 * low-stock threshold in one digest, and its per-level events send nothing.
 */

interface Stored {
  id: string;
  sku: string;
  name: string;
  /** Cumulative on-hand after the run. */
  onHand: number;
  lowStockThreshold: number | null;
  manageStock?: boolean;
  /** With thresholds per warehouse (issue #4013): what each has now, and its threshold. */
  warehouses?: Record<string, { onHand: number; threshold: number | null }>;
}

const bundle = (language: 'en' | 'pl'): Record<string, string> =>
  JSON.parse(readFileSync(new URL(`../../../i18n/${language}.json`, import.meta.url), 'utf8')) as Record<string, string>;

function harness(stored: Stored[], options: { template?: boolean; language?: 'en' | 'pl'; perVariant?: string[]; settingsFail?: boolean } = {}) {
  const products = stored.map((p) => ({ manageStock: true, lowStockThresholdMode: p.warehouses ? 'per_warehouse' : 'cumulative', ...p }));
  const mails: EmailMailerSendInput[] = [];
  const templates: TemplateEmailSendInput[] = [];
  const reads: string[][] = [];
  const em = {
    execute: async (sql: string, [ids]: [string]) => {
      // The products that count stock per variant (issue #3558).
      if (!sql.includes('on_hand')) return (options.perVariant ?? []).map((id) => ({ product_id: id }));
      const asked = JSON.parse(ids) as string[];
      return products
        .filter((p) => asked.includes(p.id))
        .flatMap((p) =>
          Object.entries(p.warehouses ?? { w: { onHand: p.onHand, threshold: null } }).map(([id, { onHand, threshold }]) => ({
            product_id: p.id,
            warehouse_id: id,
            code: id,
            name: `Warehouse ${id.toUpperCase()}`,
            on_hand: String(onHand),
            explicit_threshold: threshold,
            default_threshold: null,
          })),
        );
    },
  };
  const catalog = {
    findById: async (id: string) => products.find((p) => p.id === id) ?? null,
    findByIds: async (ids: string[]) => {
      reads.push(ids);
      return products.filter((p) => ids.includes(p.id));
    },
  };
  const mailer: EmailMailerPort = {
    send: async (input) => {
      mails.push(input);
      return { status: 'sent' };
    },
  };
  const service = new LowStockAlertService(
    () => em as unknown as EntityManager,
    mailer,
    catalog as unknown as CatalogProductReadPort,
    {
      get: async () => {
        if (options.settingsFail) throw new Error('settings down');
        return 'stock@example.test';
      },
    } as never,
    async () => 'channel-default',
    options.template
      ? {
          trySend: async (input) => {
            templates.push(input);
            return true;
          },
        }
      : undefined,
    {
      resolveAlertLanguage: async () => (options.language === 'pl' ? 'pl-PL' : 'en-US'),
      translate: async (key, language, params) =>
        (bundle(language as 'en' | 'pl')[key] ?? `inventory.${key}`).replace(/\{(\w+)\}/g, (_m, name: string) =>
          String(params?.[name]),
        ),
    },
  );
  return { service, mails, templates, reads };
}

const product = (n: number, onHand: number, lowStockThreshold: number | null = 5): Stored => ({
  id: `p${n}`,
  sku: `SKU-${String(n).padStart(3, '0')}`,
  name: `Product ${n}`,
  onHand,
  lowStockThreshold,
});

const change = (n: number, before: number, after: number) => ({ productId: `p${n}`, before, after });

describe('the low-stock digest of a stock synchronisation (issue #2897)', () => {
  it('sends one e-mail naming every product that crossed, lowest stock first', async () => {
    const h = harness([product(1, 4), product(2, 0, 3)]);
    await h.service.sendDigest('run-1', [change(1, 9, 4), change(2, 8, 0)]);

    expect(h.mails).toHaveLength(1);
    expect(h.mails[0]).toMatchObject({
      messageId: 'inventory.low-stock-digest:run-1',
      to: 'stock@example.test',
      kind: 'low_stock_digest',
      subject: 'Low stock after a stock update: 2',
      meta: { runId: 'run-1', productCount: 2 },
    });
    expect(h.mails[0]!.text).toBe(
      'Products a stock synchronisation or a stock file took to their low-stock threshold or below it: 2\n\n' +
        'Product 2 (SKU SKU-002): 0, threshold 3\nProduct 1 (SKU SKU-001): 4, threshold 5\n',
    );
  });

  it('counts the stock of every warehouse, and only a crossing downwards', async () => {
    const h = harness([
      product(1, 20), // the run emptied one warehouse; the others still hold 20
      product(2, 2), // was at the threshold already
      product(3, 5), // rose to the threshold
      product(4, 0, null),
      { ...product(5, 0), manageStock: false },
      product(6, 5), // 6 → 5 over all warehouses
    ]);
    await h.service.sendDigest('run-2', [
      change(1, 9, 0),
      change(2, 3, 0),
      change(3, 0, 5),
      change(4, 9, 0),
      change(5, 9, 0),
      change(6, 1, 0),
    ]);

    expect(h.mails).toHaveLength(1);
    expect(h.mails[0]!.meta).toMatchObject({ productCount: 1 });
    expect(h.mails[0]!.text).toContain('Product 6 (SKU SKU-006): 5, threshold 5');
  });

  it('counts the variants of a product that counts per variant, and not its own quantity (issue #3558)', async () => {
    const h = harness([product(1, 4), product(2, 4), product(3, 4)], { perVariant: ['p1', 'p2'] });
    await h.service.sendDigest('run-v', [
      { ...change(1, 12, 4), ofVariants: true as const },
      change(2, 9, 0), // the product's own quantity, which counts nowhere
      change(3, 9, 4),
    ]);
    expect(h.mails).toHaveLength(1);
    expect(h.mails[0]!.meta).toMatchObject({ productCount: 2 });
    expect(h.mails[0]!.text).toContain('SKU-001): 4');
    expect(h.mails[0]!.text).not.toContain('SKU-002');
  });

  it('sends nothing when no product crossed', async () => {
    const h = harness([product(1, 9)]);
    await h.service.sendDigest('run-3', [change(1, 12, 9)]);
    await h.service.sendDigest('run-4', []);
    expect(h.mails).toEqual([]);
  });

  it('lists at most the cap and says how many more there are', async () => {
    const count = LOW_STOCK_DIGEST_PRODUCTS_MAX + 12;
    const numbers = Array.from({ length: count }, (_, i) => i + 1);
    const h = harness(numbers.map((n) => product(n, 0)));
    await h.service.sendDigest('run-5', numbers.map((n) => change(n, 9, 0)));

    expect(h.mails).toHaveLength(1);
    const text = h.mails[0]!.text;
    expect(text.match(/\(SKU /g)).toHaveLength(LOW_STOCK_DIGEST_PRODUCTS_MAX);
    expect(text).toContain('…and 12 more. The Low stock screen in the admin panel lists every product.');
    expect(h.mails[0]!.subject).toContain(String(count));
  });

  it('reads a large run in parts and still sends one e-mail', async () => {
    const numbers = Array.from({ length: 2500 }, (_, i) => i + 1);
    const h = harness(numbers.map((n) => product(n, 0)));
    await h.service.sendDigest('run-6', numbers.map((n) => change(n, 9, 0)));

    expect(h.reads.map((ids) => ids.length)).toEqual([1000, 1000, 500]);
    expect(h.mails).toHaveLength(1);
    expect(h.mails[0]!.meta).toMatchObject({ productCount: 2500 });
  });

  it('leaves the event of a synchronised level to the digest, and still alerts on a manual change', async () => {
    const h = harness([product(1, 3)]);
    const payload = { ...change(1, 10, 3), warehouseId: 'w', variantId: null };

    await h.service.handleAdjusted({ ...payload, syncId: 'run-7' });
    expect(h.mails).toEqual([]);

    await h.service.handleAdjusted(payload);
    expect(h.mails).toHaveLength(1);
    expect(h.mails[0]).toMatchObject({ kind: 'low_stock_alert', subject: 'Low stock: Product 1' });
  });

  it('writes the plain text in Polish from the shipped bundle', async () => {
    const h = harness([product(1, 0)], { language: 'pl' });
    await h.service.sendDigest('run-8', [change(1, 9, 0)]);
    expect(h.mails[0]!.subject).toBe('Niskie stany po aktualizacji: 1');
    expect(h.mails[0]!.text).toContain('Product 1 (SKU SKU-001): 0, próg 5');
  });

  it.each(['en-US', 'pl-PL'] as const)('renders the %s template with one line per product, names escaped', async (language) => {
    const count = LOW_STOCK_DIGEST_PRODUCTS_MAX + 1;
    const numbers = Array.from({ length: count }, (_, i) => i + 1);
    const h = harness(
      numbers.map((n) => ({ ...product(n, 0), name: `Bolt <M${n}>` })),
      { template: true },
    );
    await h.service.sendDigest('run-9', numbers.map((n) => change(n, 9, 0)));
    expect(h.mails).toEqual([]);
    expect(h.templates).toHaveLength(1);
    expect(h.templates[0]).toMatchObject({ code: 'low_stock_digest', language: 'en-US' });

    const content = (LOW_STOCK_DIGEST_DEFAULT.defaultContent['languages'] as Record<string, PuckDataTree>)[language]!;
    const variables = h.templates[0]!.variables as Record<string, unknown>;
    const html = renderDirectives(renderEmailHtml(content), variables, { escape: true });
    const text = renderDirectives(renderEmailText(content), variables);
    for (const rendered of [html, text]) {
      expect(rendered.match(/\(SKU /g)).toHaveLength(LOW_STOCK_DIGEST_PRODUCTS_MAX);
      expect(rendered).toContain(language === 'pl-PL' ? '…i jeszcze 1.' : '…and 1 more.');
      expect(rendered).not.toContain('{{');
    }
    expect(html).toContain('Bolt &lt;M1&gt; (SKU SKU-001): 0, ');
    expect(html).not.toContain('<M1>');

    const { moreCount: _none, ...digest } = variables['digest'] as Record<string, unknown>;
    expect(renderDirectives(renderEmailText(content), { digest })).not.toContain('…');
  });
});

describe('thresholds per warehouse (issue #4013)', () => {
  /** West fell to its threshold and East to 0; North was low before, South has plenty. */
  const split: Stored = {
    ...product(1, 105, 999),
    warehouses: {
      west: { onHand: 4, threshold: 5 },
      east: { onHand: 0, threshold: 2 },
      north: { onHand: 1, threshold: 3 },
      south: { onHand: 100, threshold: 10 },
    },
  };
  const ofRun = {
    ...change(1, 121, 105),
    warehouses: [
      { warehouseId: 'west', before: 10, after: 4 },
      { warehouseId: 'east', before: 9, after: 0 },
      { warehouseId: 'north', before: 2, after: 1 },
    ],
  };
  const shipped = (content: Record<string, unknown>, language: string, variables: unknown): { html: string; text: string } => {
    const tree = (content['languages'] as Record<string, PuckDataTree>)[language]!;
    return {
      html: renderDirectives(renderEmailHtml(tree), variables as Record<string, unknown>, { escape: true }),
      text: renderDirectives(renderEmailText(tree), variables as Record<string, unknown>),
    };
  };

  it('names the warehouses a run took to their threshold, with the quantity and threshold of each', async () => {
    const h = harness([split, product(2, 2)]);
    await h.service.sendDigest('run', [ofRun, change(2, 9, 2)]);
    expect(h.mails).toHaveLength(1);
    expect(h.mails[0]!.text).toContain(
      '\n\nProduct 1 (SKU SKU-001), per warehouse:\n  Warehouse WEST: 4, threshold 5\n  Warehouse EAST: 0, threshold 2\nProduct 2 (SKU SKU-002): 2, threshold 5\n',
    );
  });

  it('sees a warehouse that fell while the total rose, and says nothing of one that only rose', async () => {
    const moved = { ...product(1, 24), warehouses: { west: { onHand: 4, threshold: 5 }, east: { onHand: 20, threshold: 30 } } };
    const h = harness([moved]);
    await h.service.sendDigest('run', [
      { ...change(1, 16, 24), warehouses: [{ warehouseId: 'west', before: 10, after: 4 }, { warehouseId: 'east', before: 6, after: 20 }] },
    ]);
    expect(h.mails).toHaveLength(1);
    expect(h.mails[0]!.text).toContain('WEST: 4');
    expect(h.mails[0]!.text).not.toContain('EAST');
  });

  it('leaves out a product of a message put in the queue before the warehouses were in it', async () => {
    const h = harness([split]);
    await h.service.sendDigest('run', [change(1, 121, 105)]);
    expect(h.mails).toEqual([]);
  });

  it('sends one e-mail for a change, in both languages and in the plain text', async () => {
    const adjusted = { productId: 'p1', warehouseId: 'west', variantId: null, before: 10, after: 4 };
    const plain = harness([split], { language: 'pl' });
    await plain.service.handleAdjusted(adjusted);
    expect(plain.mails).toHaveLength(1);
    expect(plain.mails[0]!.text).toBe(
      'Stan produktu „Product 1” (SKU SKU-001) spadł do progu niskiego stanu w tych magazynach:\n\n  Warehouse WEST: 4, próg 5\n\nRazem we wszystkich magazynach: 105\n',
    );

    const h = harness([split], { template: true });
    await h.service.handleAdjusted(adjusted);
    expect(h.templates).toHaveLength(1);
    const { variables } = h.templates[0]!;
    expect(variables).toMatchObject({ cumulativeOnHand: 105, threshold: '5 (Warehouse WEST)', warehouseList: 'Warehouse WEST: 4 / 5' });
    const en = shipped(LOW_STOCK_ALERT_DEFAULT.defaultContent, 'en-US', variables);
    expect(en.text).toContain('in these warehouses:\n\n  Warehouse WEST: 4, threshold 5\n\nIn all warehouses together: 105');
    expect(en.text).not.toContain('Cumulative on-hand');
    expect(en.html).toMatch(/Warehouse WEST: 4, threshold 5<br/);
    expect(shipped(LOW_STOCK_ALERT_DEFAULT.defaultContent, 'pl-PL', variables).text).toContain('Warehouse WEST: 4, próg 5');
  });

  it('keeps the e-mail of a product with one threshold as it was', async () => {
    const h = harness([product(1, 4)], { template: true });
    await h.service.handleAdjusted({ productId: 'p1', warehouseId: 'w', variantId: null, before: 10, after: 4 });
    const { text } = shipped(LOW_STOCK_ALERT_DEFAULT.defaultContent, 'en-US', h.templates[0]!.variables);
    expect(text).toContain('has crossed the low-stock threshold.\n\n  Current cumulative on-hand: 4\n  Threshold: 5');
    expect(text).not.toContain('warehouses');
  });

  it('compares with what every warehouse had when the change says so', async () => {
    const h = harness([split]);
    const before = { cumulativeBefore: 130, warehousesBefore: [{ warehouseId: 'west', onHand: 4 }, { warehouseId: 'north', onHand: 26 }, { warehouseId: 'south', onHand: 100 }] };
    await h.service.handleProductStockModeChanged({ productId: 'p1', ...before });
    await h.service.handleAdjusted({ productId: 'p1', warehouseId: 'west', variantId: null, before: 0, after: 4, ...before });
    expect(h.mails).toHaveLength(2);
    for (const { text } of h.mails) expect(text).toMatch(/warehouses:\n\n {2}Warehouse NORTH: 1, threshold 3\n\n/);
  });

  it('renders the digest with a line per warehouse', async () => {
    const h = harness([split, product(2, 2)], { template: true });
    await h.service.sendDigest('run', [ofRun, change(2, 9, 2)]);
    const { variables } = h.templates[0]!;
    expect((variables as { digest: { productList: string } }).digest.productList).toBe(
      'Product 1 (SKU-001): Warehouse WEST 4 / 5, Warehouse EAST 0 / 2\nProduct 2 (SKU-002): 2 / 5',
    );
    const { html } = shipped(LOW_STOCK_DIGEST_DEFAULT.defaultContent, 'pl-PL', variables);
    expect(html).toContain(
      'Product 1 (SKU SKU-001)<br />– Warehouse WEST: 4, próg 5<br />– Warehouse EAST: 0, próg 2<br />Product 2 (SKU SKU-002): 2, próg 5<br />',
    );
  });
});

describe('the message about the stock of variants (issue #3558)', () => {
  const none = { count: 0, skus: [] as string[] };
  const nothing = {
    switchedToPerVariant: none,
    stockLeftElsewhere: none,
    partialProducts: none,
    variantsNotInRun: none,
    ignoredProductQuantities: none,
  };
  const list = (...skus: string[]) => ({ count: skus.length, skus });

  it('names what the run switched and what it did not use, in one e-mail to the operator', async () => {
    const h = harness([]);
    await h.service.sendVariantStockReport(
      'sync-1',
      'MAIN',
      { ...nothing, switchedToPerVariant: list('TEE'), partialProducts: list('CAP', 'HAT') },
      null,
    );
    expect(h.mails).toHaveLength(1);
    expect(h.mails[0]).toMatchObject({
      messageId: 'inventory.stock-sync-variants:sync-1',
      to: 'stock@example.test',
      kind: 'stock_sync_variants',
      subject: 'Stock of variants after a synchronisation: MAIN',
    });
    expect(h.mails[0]!.text).toContain(
      'Stock still shared, because a variant of the product was missing. Set to the quantity sent for the product, or else to the sum of its variants: CAP, HAT\n' +
        'Each variant has its own stock from now on, in every warehouse: TEE\n',
    );
  });

  it('sends nothing for a run without variants, or one that says what the run before said', async () => {
    const h = harness([]);
    const same = { ...nothing, partialProducts: list('CAP'), variantsNotInRun: list('TEE-RED') };
    await h.service.sendVariantStockReport('sync-1', 'MAIN', nothing, null);
    await h.service.sendVariantStockReport('sync-2', 'MAIN', same, same);
    await h.service.sendVariantStockReport('sync-3', 'MAIN', { ...same, variantsNotInRun: none }, same);
    // Fewer SKUs than before are good news, also when a shorter list shows one that was cut off.
    const left = { ...nothing, variantsNotInRun: list('TEE-BLUE', 'TEE-RED') };
    await h.service.sendVariantStockReport('sync-4', 'MAIN', { ...nothing, variantsNotInRun: list('TEE-RED') }, left);
    const cutOff = { ...nothing, variantsNotInRun: { count: 3, skus: ['TEE-BLUE', 'TEE-GREEN'] } };
    await h.service.sendVariantStockReport('sync-5', 'MAIN', left, cutOff);
    expect(h.mails).toEqual([]);
  });

  it('writes again for a SKU that is new, also on a shorter list or beyond the SKUs the summary lists, and for every switch', async () => {
    const h = harness([]);
    const before = { ...nothing, partialProducts: list('CAP') };
    await h.service.sendVariantStockReport('a', 'MAIN', { ...nothing, partialProducts: list('HAT') }, before);
    await h.service.sendVariantStockReport('b', 'MAIN', { ...nothing, partialProducts: { count: 2, skus: ['CAP'] } }, before);
    const left = { ...nothing, variantsNotInRun: list('TEE-BLUE', 'TEE-RED') };
    await h.service.sendVariantStockReport('other', 'MAIN', { ...nothing, variantsNotInRun: list('TEE-GREEN') }, left);
    const switched = { ...nothing, switchedToPerVariant: list('TEE') };
    await h.service.sendVariantStockReport('c', 'MAIN', switched, switched);
    expect(h.mails.map((mail) => mail.messageId?.split(':')[1])).toEqual(['a', 'b', 'other', 'c']);
    expect(h.mails[1]!.text).toContain('CAP … (+1)');
  });

  it.each([
    ['en-US', 'Stock still shared, because a variant of the product was missing. Set to the quantity sent for the product, or else to the sum of its variants: CAP'],
    ['pl-PL', 'Stan nadal wspólny, bo brakowało któregoś wariantu produktu. Ustawiono ilość wysłaną dla produktu, a gdy jej nie było, sumę wariantów: CAP'],
  ] as const)('renders the %s template with a line only for what there is to say', async (language, line) => {
    const h = harness([], { template: true });
    await h.service.sendVariantStockReport('sync-1', 'MAIN', { ...nothing, partialProducts: list('CAP') }, null);
    expect(h.mails).toEqual([]);
    expect(h.templates[0]).toMatchObject({ code: 'stock_sync_variants' });
    const content = (STOCK_SYNC_VARIANTS_DEFAULT.defaultContent['languages'] as Record<string, PuckDataTree>)[language]!;
    const text = renderDirectives(renderEmailText(content), h.templates[0]!.variables as Record<string, unknown>);
    expect(text).toContain(line);
    expect(text).toContain('MAIN');
    expect(text).not.toContain('{{');
    expect(text.match(/: CAP/g)).toHaveLength(1);
    expect(text).not.toContain(language === 'pl-PL' ? 'własny stan' : 'own stock');
  });
});

describe('a recipient that cannot be read from Settings', () => {
  it('goes to the environment variable, and the log says so once per e-mail', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubEnv('INVENTORY_LOW_STOCK_RECIPIENT', 'env@example.test');
    try {
      const h = harness([product(1, 4)], { settingsFail: true });
      await h.service.sendDigest('run-1', [change(1, 9, 4)]);
      expect(h.mails.map((mail) => mail.to)).toEqual(['env@example.test']);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not be read from Settings'), { error: 'settings down' });
    } finally {
      vi.unstubAllEnvs();
      warn.mockRestore();
    }
  });
});
