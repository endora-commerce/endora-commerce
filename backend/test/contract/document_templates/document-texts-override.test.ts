import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { QUOTE_REQUEST_DOCUMENT_TYPE } from '@endora-commerce/contracts';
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

const OVERRIDES = [
  { namespace: 'document_templates', key: 'itemsTable.otherItems', text: 'Sonstige Positionen (Testwortlaut)' },
  { namespace: 'quote_requests', key: 'documentBlocks.header.title', text: 'Angebot (Testwortlaut)' },
] as const;

/** Every string a pdfmake definition holds, at any depth. */
function textsOf(node: unknown): string[] {
  if (typeof node === 'string') return [node];
  if (Array.isArray(node)) return node.flatMap(textsOf);
  if (node && typeof node === 'object') return Object.values(node).flatMap(textsOf);
  return [];
}

describe('Translations-screen wording reaches a de-DE quote PDF (issue #2582)', () => {
  let h: BackendServerHandle;

  async function clearOverrides(): Promise<void> {
    for (const entry of OVERRIDES) {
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
  });

  afterAll(async () => {
    if (!h) return;
    await clearOverrides();
    await h.em().getConnection().execute(`delete from "languages" where "code" = 'de-DE'`);
    await teardownBackendServer(h);
  });

  it('prints the overridden German heading and title', async () => {
    for (const entry of OVERRIDES) {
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
      expect(res.statusCode, res.body).toBe(200);
    }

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
});
