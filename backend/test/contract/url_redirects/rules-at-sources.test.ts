import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { UrlRedirectRuleReadPort } from '@endora-commerce/contracts';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { withModuleOff } from '../../helpers/off-state.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * Issue #2682 (amendment to `specs/213-url-redirects/`, `contracts/events-and-ports.md` §2) —
 * `urlRedirectRuleReadPort.rulesAtSources`, the read spec 214's redirect-shadow check makes before
 * a category URL key is saved: per item, the enabled exact rules at that source on the channel or
 * on all channels, in that language or language-neutral, without those targeting `exceptTarget`.
 * Resolved from the container as a consumer resolves it; gated like the rest of the port.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
const BASE = '/api/v1/admin/url-redirects';

describe('urlRedirectRuleReadPort.rulesAtSources (#2682)', () => {
  let h: BackendServerHandle;
  let channelId: string;
  /** The default channel's own language; `xx` is one it does not serve. */
  let lang: string;
  const tag = randomUUID().slice(0, 8);
  const path = (name: string): string => `/c/shadow-${tag}-${name}`;
  const port = (): UrlRedirectRuleReadPort => h.container.resolve<UrlRedirectRuleReadPort>('urlRedirectRuleReadPort');

  async function createRule(body: Record<string, unknown>): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: `${BASE}/rules`,
      cookies: ADMIN,
      payload: { salesChannelId: channelId, languageCode: null, matchType: 'exact', target: { kind: 'path', path: '/on' }, ...body },
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  }

  let always: string;
  let ifNotFound: string;
  let allChannels: string;
  let language: string;

  beforeAll(async () => {
    h = await setupBackendServer();
    const channel = await h.em().findOneOrFail(SalesChannel, { systemDefault: true });
    channelId = channel.id;
    lang = channel.defaultLanguage;
    always = await createRule({ source: path('always') });
    ifNotFound = await createRule({ source: path('lazy'), applies: 'if_not_found' });
    allChannels = await createRule({ source: path('always'), salesChannelId: null, target: { kind: 'path', path: '/elsewhere' } });
    language = await createRule({ source: path('language'), languageCode: lang });
    // Not answered: a prefix rule, a disabled rule, a rule bound to a query.
    await createRule({ source: path('always'), matchType: 'prefix', target: { kind: 'path', path: '/prefix' } });
    const disabled = await createRule({ source: path('disabled') });
    // Switched off in storage: only `enabled` matters to this read, not how it was set.
    await h.em().getConnection().execute('update url_redirect_rules set enabled = false where id = ?', [disabled]);
  }, 60_000);

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('answers, per item in order, the exact enabled rules at that source on the channel or on all channels', async () => {
    const out = await port().rulesAtSources(channelId, [
      { languageCode: lang, logicalPath: path('always') },
      { languageCode: lang, logicalPath: path('lazy') },
      { languageCode: lang, logicalPath: path('disabled') },
      { languageCode: lang, logicalPath: path('nothing') },
    ]);
    expect(out).toHaveLength(4);
    expect(out[0]?.map((r) => r.ruleId).sort()).toEqual([always, allChannels].sort());
    expect(out[0]?.every((r) => r.applies === 'always')).toBe(true);
    expect(out[1]).toEqual([{ ruleId: ifNotFound, applies: 'if_not_found' }]);
    expect(out[2]).toEqual([]);
    expect(out[3]).toEqual([]);
  });

  it('matches a language rule in its language only, and the case of the path does not matter on this channel', async () => {
    const [own, other, neutral] = await port().rulesAtSources(channelId, [
      { languageCode: lang, logicalPath: path('LANGUAGE') },
      { languageCode: 'xx', logicalPath: path('language') },
      { languageCode: null, logicalPath: path('language') },
    ]);
    expect(own).toEqual([{ ruleId: language, applies: 'always' }]);
    expect(other).toEqual([]);
    expect(neutral).toEqual([]);
  });

  it("never answers another channel's rule: only the asked channel's and the all-channels rules", async () => {
    const other = (await h.em().find(SalesChannel, { id: { $ne: channelId } }, { orderBy: { code: 'asc' }, limit: 1 }))[0];
    expect(other, 'the test database seeds a second sales channel').toBeDefined();
    const otherRule = await createRule({ source: path('other-channel'), salesChannelId: other!.id, languageCode: null });
    const [onAsked] = await port().rulesAtSources(channelId, [{ languageCode: null, logicalPath: path('other-channel') }]);
    expect(onAsked).toEqual([]);
    const [onOwn] = await port().rulesAtSources(other!.id, [{ languageCode: null, logicalPath: path('other-channel') }]);
    expect(onOwn).toEqual([{ ruleId: otherRule, applies: 'always' }]);
    // A rule on the asked channel at the same address is not seen from the other channel either.
    const [askedFromOther] = await port().rulesAtSources(other!.id, [{ languageCode: lang, logicalPath: path('lazy') }]);
    expect(askedFromOther).toEqual([]);
  });

  it('leaves out the rules that target exceptTarget', async () => {
    const productId = randomUUID();
    const sql = (text: string, params: unknown[]) => h.em().getConnection().execute(text, params);
    // An entity target is stored as type and id; the rule's own target is not what is under test.
    await sql(`update url_redirect_rules set target_kind = 'entity', target_path = null, target_entity_type = 'product', target_entity_id = ? where id = ?`, [
      productId,
      always,
    ]);
    const [kept] = await port().rulesAtSources(channelId, [{ languageCode: lang, logicalPath: path('always') }], {
      entityType: 'product',
      entityId: productId,
    });
    expect(kept).toEqual([{ ruleId: allChannels, applies: 'always' }]);
  });

  it('is gated: with url_redirects off it refuses with MODULE_DISABLED', async () => {
    await withModuleOff('url_redirects', 'deactivated', async () => {
      await expect(
        (async () => port().rulesAtSources(channelId, [{ languageCode: lang, logicalPath: path('always') }]))(),
      ).rejects.toMatchObject({ code: 'MODULE_DISABLED' });
    });
  });
});
