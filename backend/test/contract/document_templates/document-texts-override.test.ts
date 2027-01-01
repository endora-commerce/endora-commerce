import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { QUOTE_REQUEST_DOCUMENT_TYPE } from '@endora-commerce/contracts';
import comparisonsEn from '../../../../packages/modules/comparisons/i18n/en.json' with { type: 'json' };
import quoteRequestsEn from '../../../../packages/modules/quote_requests/i18n/en.json' with { type: 'json' };
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * Issue #2582 (the #2727 review) — through the composed server and the real
 * `_i18n` wiring: German enabled on the Languages screen and two Translations
 * screen overrides saved through its API — the Line items table's *Other items*
 * heading (`document_templates`) and the quote header's title
 * (`quote_requests`) — reach the PDF definition of a `de-DE` quote document.
 * The unit tests fake the translator; this one does not.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
const TEMPLATES = '/api/v1/admin/document-templates';
const OVERRIDE = '/api/v1/admin/i18n/translations/override';
const TYPE = QUOTE_REQUEST_DOCUMENT_TYPE;

interface Renderer {
  buildDefinition(input: Record<string, unknown>): Promise<{ definition: unknown }>;
}

interface TranslationLanguages {
  refresh(): Promise<boolean>;
}

interface Override {
  readonly namespace: string;
  readonly key: string;
  readonly text: string;
}

const OVERRIDES: readonly Override[] = [
  { namespace: 'document_templates', key: 'itemsTable.otherItems', text: 'Sonstige Positionen (Testwortlaut)' },
  { namespace: 'quote_requests', key: 'documentBlocks.header.title', text: 'Angebot (Testwortlaut)' },
  { namespace: 'quote_requests', key: 'documentTexts.fields.lineDescription', text: 'Beschreibung (Testwortlaut)' },
  { namespace: 'comparisons', key: 'documentLayout.title', text: 'Produktvergleich (Testwortlaut)' },
];

/** German for every text of the two built-in layouts that has none yet, its placeholders kept. */
const REST: readonly Override[] = (
  [
    ['quote_requests', quoteRequestsEn, /^document(Texts|Blocks)\.(?!sample\.)/],
    ['comparisons', comparisonsEn, /^(documentLayout|pdf\.price)\./],
  ] as const
).flatMap(([namespace, bundle, own]) =>
  Object.entries(bundle as Record<string, string>)
    .filter(([key]) => own.test(key) && !OVERRIDES.some((entry) => entry.namespace === namespace && entry.key === key))
    .map(([key, text]) => ({ namespace, key, text: `DE ${text}` })),
);

/** Every string a pdfmake definition holds, at any depth. */
function textsOf(node: unknown): string[] {
  if (typeof node === 'string') return [node];
  if (Array.isArray(node)) return node.flatMap(textsOf);
  if (node && typeof node === 'object') return Object.values(node).flatMap(textsOf);
  return [];
}

describe('Translations-screen wording reaches a de-DE quote PDF (issue #2582)', () => {
  let h: BackendServerHandle;

  async function saveOverrides(entries: readonly Override[]): Promise<void> {
    for (const entry of entries) {
      const res = await h.app.inject({
        method: 'PUT',
        url: OVERRIDE,
        cookies: ADMIN,
        payload: {
          surface: 'platform',
          namespace: entry.namespace,
          key: entry.key,
          language: 'de',
          salesChannelId: null,
          forms: { other: entry.text },
        },
      });
      expect(res.statusCode, `${entry.key}: ${res.body}`).toBe(200);
    }
  }

  async function clearOverrides(): Promise<void> {
    for (const entry of [...OVERRIDES, ...REST]) {
      await h
        .em()
        .getConnection()
        .execute(`delete from "translation_overrides" where "namespace" = ? and "key" = ? and "language" = 'de'`, [
          entry.namespace,
          entry.key,
        ]);
    }
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    await h
      .em()
      .getConnection()
      .execute(
        `insert into "languages" ("code", "label", "is_default", "is_active", "sort_order", "created_at", "updated_at")
         values ('de-DE', 'Deutsch', false, true, 2, now(), now()) on conflict ("code") do update set "is_active" = true`,
      );
    await (h.container.resolve('translationLanguages') as TranslationLanguages).refresh();
    await clearOverrides();
    await saveOverrides(OVERRIDES);
  });

  afterAll(async () => {
    if (!h) return;
    await clearOverrides();
    await h.em().getConnection().execute(`delete from "languages" where "code" = 'de-DE'`);
    await teardownBackendServer(h);
  });

  it('prints the overridden German heading and title', async () => {
    const sample = (
      (await h.app.inject({ method: 'GET', url: `${TEMPLATES}/types/${TYPE}`, cookies: ADMIN })).json() as {
        data: { sample: unknown };
      }
    ).data.sample;
    const tree = {
      root: { props: {} },
      content: [
        { type: 'quote_requests.QuoteHeader', props: { id: 'header' } },
        {
          type: 'document_templates.ItemsTable',
          props: {
            id: 'lines',
            columns: [{ id: 'c1', field: 'productName' }],
            grouping: { by: 'sections', otherItemsLabel: '', showItemCount: true },
          },
        },
      ],
    };
    const renderer = h.container.resolve('documentRenderer') as Renderer;
    const built = await renderer.buildDefinition({
      documentType: TYPE,
      salesChannelId: null,
      language: 'de-DE',
      data: sample,
      tree,
      preview: true,
    });
    const texts = textsOf(built.definition);
    expect(texts).toContain('Angebot (Testwortlaut)');
    expect(texts.some((text) => text.startsWith('Sonstige Positionen (Testwortlaut) · '))).toBe(true);
    expect(texts).not.toContain('Quote');
  });

  /** Issue #2520 — the built-in layout's own labels: German once it has them all, English until then. */
  it('prints the built-in layouts in German once every label has German', async () => {
    const types = [
      [QUOTE_REQUEST_DOCUMENT_TYPE, 'Beschreibung (Testwortlaut)', 'Quote'],
      ['comparisons.comparison', 'Produktvergleich (Testwortlaut)', 'Product comparison'],
    ] as const;
    const renderer = h.container.resolve('documentRenderer') as Renderer;
    const printed = async (documentType: string, language: string) => {
      const detail = (
        await h.app.inject({ method: 'GET', url: `${TEMPLATES}/types/${documentType}`, cookies: ADMIN })
      ).json() as { data: { sample: unknown } };
      const built = await renderer.buildDefinition({
        documentType,
        salesChannelId: null,
        language,
        data: detail.data.sample,
        preview: true,
      });
      return textsOf(built.definition);
    };
    for (const [documentType, german, english] of types) {
      const partly = await printed(documentType, 'de-DE');
      expect(partly).toEqual(await printed(documentType, 'en-US'));
      expect(partly).toContain(english);
      expect(JSON.stringify(partly)).not.toContain(german);
    }
    await saveOverrides(REST);
    for (const [documentType, german, english] of types) {
      const whole = await printed(documentType, 'de-DE');
      expect(JSON.stringify(whole)).toContain(german);
      expect(whole).not.toContain(english);
      expect(JSON.stringify(await printed(documentType, 'pl-PL'))).not.toContain('Testwortlaut');
    }
  }, 120_000);
});
