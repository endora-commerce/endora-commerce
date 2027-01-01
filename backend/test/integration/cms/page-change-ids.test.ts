import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CMS_CONTENT_CHANGED_EVENT, type CmsContentChange } from '@endora-commerce/contracts';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/213-url-redirects/` T089a — every CMS page write names the pages it wrote by id on the
 * `cms.content_changed.v1` it publishes (`pageIds`), so that the `cms_page` address source can tell
 * `url_redirects` which pages to reconcile instead of every page. A write that can move a
 * descendant's address — a publish, an archive, a slug rename, a parent move, a delete — names the
 * descendants as well; a delete names them while they can still be read, since its children lose
 * their parent with it.
 *
 * Drives the real admin routes and reads the payloads off the bus.
 */

type PageChange = Extract<CmsContentChange, { kind: 'page' }>;

describe('CMS page writes name their pages on the change event (213 T089a)', () => {
  let h: BackendServerHandle;
  let channelId: string;
  let off: () => void;
  const changes: PageChange[] = [];
  const adminCookie = { b2b_session: 'stub-admin-session' };
  const tag = Date.now().toString(36);

  beforeAll(async () => {
    h = await setupBackendServer({ seed: 'none' });
    channelId = (await h.em().findOneOrFail(SalesChannel, { systemDefault: true })).id;
    off = h.eventBus.on(CMS_CONTENT_CHANGED_EVENT as never, (payload: unknown) => {
      const change = payload as CmsContentChange;
      if (change.kind === 'page') changes.push(change);
    });
  });

  afterAll(async () => {
    off?.();
    if (h) await teardownBackendServer(h);
  });

  async function send(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown): Promise<{ id: string; version: number }> {
    changes.length = 0;
    const res = await h.app.inject({
      method,
      url,
      cookies: adminCookie,
      ...(payload === undefined ? {} : { headers: { 'content-type': 'application/json' }, payload: JSON.stringify(payload) }),
    });
    expect(res.statusCode, res.body).toBeLessThan(300);
    return ((res.body.length > 0 ? (res.json() as { data?: unknown }).data : undefined) ?? {}) as { id: string; version: number };
  }

  const createPage = (slug: string, parentPageId?: string) =>
    send('POST', '/api/v1/admin/cms/pages', {
      name: `Page ${slug}`,
      slug: `${slug}-${tag}`,
      active: true,
      salesChannelIds: [channelId],
      languages: ['en-US'],
      ...(parentPageId === undefined ? {} : { parentPageId, parentPathInUrl: true }),
    });

  /** The page ids the one page change of the last write named, sorted. */
  const named = (): string[] => {
    expect(changes).toHaveLength(1);
    return [...(changes[0]!.pageIds ?? ['<none>'])].sort();
  };

  const sorted = (...ids: string[]) => [...ids].sort();

  it('names the page on create, content save and duplicate, and the subtree on every write that can move it', async () => {
    const parent = await createPage('services');
    expect(named()).toEqual([parent.id]);
    const child = await createPage('consulting', parent.id);
    expect(named()).toEqual([child.id]);
    const grandchild = await createPage('team', child.id);
    expect(named()).toEqual([grandchild.id]);
    const other = await createPage('other');

    await send('PUT', `/api/v1/admin/cms/pages/${parent.id}/content/en-US`, {
      data: { root: { props: {} }, content: [{ type: 'cms.Heading', props: { level: 'h2', text: 'Services' } }] },
      version: parent.version,
    });
    expect(named()).toEqual([parent.id]);

    for (const transition of ['publish', 'archive', 'unarchive', 'publish'] as const) {
      await send('POST', `/api/v1/admin/cms/pages/${parent.id}/${transition}`);
      expect(named(), transition).toEqual(sorted(parent.id, child.id, grandchild.id));
    }

    // A slug rename moves the page and every descendant that includes its path.
    await send('PATCH', `/api/v1/admin/cms/pages/${parent.id}`, { slug: `services-new-${tag}` });
    expect(named()).toEqual(sorted(parent.id, child.id, grandchild.id));

    // A parent move moves the page and its own descendants.
    await send('PATCH', `/api/v1/admin/cms/pages/${child.id}`, { parentPageId: other.id });
    expect(named()).toEqual(sorted(child.id, grandchild.id));

    const copy = await send('POST', `/api/v1/admin/cms/pages/${parent.id}/duplicate`, {});
    expect(named()).toEqual([copy.id]);

    // A delete names the page and the descendants it had, which lose their parent with it.
    await send('DELETE', `/api/v1/admin/cms/pages/${other.id}`);
    expect(named()).toEqual(sorted(other.id, child.id, grandchild.id));

    for (const id of [grandchild.id, child.id, copy.id, parent.id]) await send('DELETE', `/api/v1/admin/cms/pages/${id}`);
  });
});
