import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { SalesChannel } from '@endora-commerce/platform/kernel';

/**
 * Block custom CSS refusals on the three cms content writes
 * (`specs/195-page-builder-styling-gaps/` FR-005, FR-009, T013; research R-05):
 * a page, a block and a template `PUT …/content/:language` whose tree holds a
 * block with custom CSS that loads a resource, or that would leave the block's
 * rule, answers 422 `PAGE_BUILDER_BLOCK_CSS_INVALID` and stores nothing; valid
 * custom CSS is stored as written.
 */

const RUN = `pb195_${randomUUID().slice(0, 8)}`;

type Kind = 'pages' | 'blocks' | 'templates';

describe('CMS block custom CSS contract (feature 195)', () => {
  let h: BackendServerHandle;
  let channelId: string;
  const adminCookie = { b2b_session: 'stub-admin-session' };
  const created: Array<{ kind: Kind; id: string }> = [];

  beforeAll(async () => {
    h = await setupBackendServer({ seed: 'none' });
    const channel = await h.em().findOneOrFail(SalesChannel, { systemDefault: true });
    channelId = channel.id;
  });

  afterAll(async () => {
    for (const { kind, id } of created) {
      await h.app.inject({ method: 'DELETE', url: `/api/v1/admin/cms/${kind}/${id}`, cookies: adminCookie });
    }
    await teardownBackendServer(h);
  });

  async function create(kind: Kind): Promise<{ id: string; version: number }> {
    const key = `${RUN}-${kind}-${created.length}`;
    const base = { name: `Block CSS ${key}`, description: null, salesChannelIds: [channelId], languages: ['en-US'] };
    const body =
      kind === 'pages'
        ? { ...base, slug: key, active: true }
        : kind === 'blocks'
          ? { ...base, code: key, active: true }
          : { ...base, code: key };
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/cms/${kind}`,
      headers: { 'content-type': 'application/json' },
      cookies: adminCookie,
      payload: JSON.stringify(body),
    });
    expect(res.statusCode).toBe(201);
    const data = (res.json() as { data: { id: string; version: number } }).data;
    created.push({ kind, id: data.id });
    return data;
  }

  function putContent(kind: Kind, id: string, data: unknown, version: number) {
    return h.app.inject({
      method: 'PUT',
      url: `/api/v1/admin/cms/${kind}/${id}/content/en-US`,
      headers: { 'content-type': 'application/json' },
      cookies: adminCookie,
      payload: JSON.stringify({ data, version }),
    });
  }

  /** A heading nested in a row column, so the guard is seen to walk slots. */
  function tree(customCss: string) {
    return {
      root: { props: {} },
      content: [
        {
          type: 'cms.Row',
          props: {
            id: 'row-1',
            columns: [{ content: [{ type: 'cms.Heading', props: { id: 'h-1', level: 'h2', text: 'Intro', customCss } }] }],
          },
        },
      ],
    };
  }

  it.each<Kind>(['pages', 'blocks', 'templates'])(
    'refuses a %s content write whose custom CSS loads a resource, and stores nothing',
    async (kind) => {
      const entity = await create(kind);

      const res = await putContent(kind, entity.id, tree('color: red;\nbackground: url(https://example.test/x.png);'), entity.version);

      expect(res.statusCode).toBe(422);
      expect(res.json()).toMatchObject({
        error: {
          code: ERROR_CODES.PAGE_BUILDER_BLOCK_CSS_INVALID,
          details: { blockType: 'cms.Heading', reason: 'resource', construct: 'url(', line: 2 },
        },
      });

      // Nothing was written: the version is unchanged and valid CSS goes through, stored as written.
      const css = '--cmsc-hero-media-max-h: 60svh;\n& h2 { text-wrap: balance; }';
      const ok = await putContent(kind, entity.id, tree(css), entity.version);
      expect(ok.statusCode).toBe(200);
      expect(JSON.stringify(ok.json())).toContain(JSON.stringify(css).slice(1, -1));
    },
  );

  it('refuses CSS that would close the block rule early', async () => {
    const entity = await create('pages');
    const res = await putContent('pages', entity.id, tree('} body { display: none } x {'), entity.version);
    expect(res.statusCode).toBe(422);
    expect(res.json()).toMatchObject({ error: { code: ERROR_CODES.PAGE_BUILDER_BLOCK_CSS_INVALID, details: { reason: 'scope-escape' } } });
  });
});
