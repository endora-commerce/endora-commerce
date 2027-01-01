/* eslint-disable no-console -- a conformance run: stdout is its interface, and how long a
   change took to reach the storefront is output, not a diagnostic. */
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

import { REDIRECT_MAP_FRESH_FOR_MS } from '../../lib/redirects/redirect-map';
import {
  Restorations,
  compiledAt,
  createProduct,
  defaultChannel,
  ruleHealth,
  saveRule,
  served,
  setAnonymousAccess,
  signInAdmin,
  signInBuyer,
  switchUrlRedirectsOff,
  until,
  type AdminApi,
  type Buyer,
  type Channel,
  type Served,
} from './operator';

/**
 * URL redirect rules on a **running** storefront, changed by an operator while it runs
 * (`specs/213-url-redirects/` T056, T056a; T152 — ruling 1 on #2750).
 *
 * The unit tests hold the matcher and the middleware's decisions; this holds what a booted
 * storefront in front of a real backend answers after an operator saves, deletes or switches
 * something. It writes, so it is the write-capable project and runs after the read-only one
 * (`scripts/conformance-storefront.sh`); everything it changes is put back in `afterAll`.
 * It needs no browser.
 *
 *     STOREFRONT_URL=http://127.0.0.1:3000 PUBLIC_API_BASE_URL=http://127.0.0.1:3001 \
 *       pnpm --filter storefront run conformance:writes
 *
 * Every address is under the channel's default language prefix: on a channel whose default
 * language has one, an unprefixed address meets the language redirect before any page, so a
 * rule only some buyers may follow never answers it (T153's subject).
 */

const tag = randomUUID().slice(0, 8);
const name = (what: string) => `t152-${tag}-${what}`;

/** A permanent rule's answer: `status` with `location`. */
const redirectTo = (status: number, location: string) => (answer: Served) =>
  answer.status === status && answer.location === location;

test.describe('URL redirect rules reach a running storefront (213 T056)', () => {
  const restorations = new Restorations();
  let admin: AdminApi;
  let channel: Channel;
  let buyer: Buyer;

  test.beforeAll(async () => {
    admin = await signInAdmin();
    channel = await defaultChannel(admin);
    expect(channel.anonymousAccess, `the channel ${channel.code} must be open to anonymous visitors before this runs`).toBe(true);
    buyer = await signInBuyer();
  });

  test.afterAll(async () => {
    await restorations.runAll();
  });

  test('a saved rule is in force within 60 s, and a deleted one stops within 60 s (SC-002)', async () => {
    const source = channel.at(`/${name('moved')}`);
    const target = channel.at('/catalog');
    const rule = await saveRule(admin, restorations, { salesChannelId: channel.id, source, target: { kind: 'path', path: target } });

    const saved = await until(`the rule on ${source}`, () => served(source), redirectTo(301, target));
    console.log(`[url-redirects] a saved rule was in force after ${(saved.elapsedMs / 1000).toFixed(1)} s`);

    await rule.remove();
    const deleted = await until(`the deleted rule on ${source}`, () => served(source), (answer) => answer.status !== 301);
    console.log(`[url-redirects] a deleted rule stopped after ${(deleted.elapsedMs / 1000).toFixed(1)} s`);
    expect(deleted.value).toEqual({ status: 404, location: null });
  });

  test('switching the module off drops the map within 60 s', async () => {
    const source = channel.at(`/${name('off')}`);
    const target = channel.at('/catalog');
    await saveRule(admin, restorations, { salesChannelId: channel.id, source, target: { kind: 'path', path: target } });
    await until(`the rule on ${source}`, () => served(source), redirectTo(301, target));

    const switchBackOn = await switchUrlRedirectsOff(admin, restorations);
    try {
      const dropped = await until(`the map with the module off`, () => served(source), (answer) => answer.status !== 301);
      console.log(`[url-redirects] module off: the map was dropped after ${(dropped.elapsedMs / 1000).toFixed(1)} s`);
      expect(dropped.value).toEqual({ status: 404, location: null });
    } finally {
      await switchBackOn();
    }
    // Back on, the same rule answers again: switching off deletes nothing.
    await until(`the rule on ${source} with the module back on`, () => served(source), redirectTo(301, target));
  });

  test('a trailing slash: one hop with a rule on the address, Next’s 308 without one (review B4)', async () => {
    const source = channel.at(`/${name('slash')}`);
    const target = channel.at('/catalog');
    await saveRule(admin, restorations, { salesChannelId: channel.id, source, target: { kind: 'path', path: target } });
    await until(`the rule on ${source}`, () => served(source), redirectTo(301, target));

    // One hop: the rule's own target, not the address without its slash.
    expect(await served(`${source}/`)).toEqual({ status: 301, location: target });
    expect((await served(target)).status).toBe(200);

    const plain = channel.at(`/${name('no-rule')}`);
    expect(await served(`${plain}/`)).toEqual({ status: 308, location: plain });
  });

  test('a rule only the audience may follow: 308 for a signed-in buyer of it, 404 for an anonymous visitor', async () => {
    const product = await createProduct(admin, restorations, {
      sku: name('restricted').toUpperCase(),
      name: `T152 ${tag} restricted`,
      allowedOrganizationIds: [buyer.organizationId],
    });
    const source = channel.at(`/p/${name('former')}`);
    const rule = await saveRule(admin, restorations, {
      salesChannelId: channel.id,
      source,
      target: { kind: 'entity', entityType: 'product', entityId: product.id },
    });
    // Not in the public map, so nothing reaches the storefront's copy of it; asked once the
    // channel was compiled with the rule, since the storefront remembers a `none` for a minute.
    await until(`the rule on ${source} compiled`, () => ruleHealth(admin, rule.id), (health) => health === 'in_force_lazy');

    expect(await served(source, buyer)).toEqual({ status: 308, location: channel.at(`/p/${product.slug}`) });
    expect(await served(source)).toEqual({ status: 404, location: null });
  });
});

/**
 * FR-022a's four limits: on a channel closed to anonymous visitors every rule is one only some
 * buyers may follow, answered on a would-be not-found page. Each rule is first shown answering
 * publicly while the channel is open, so a limit below is the channel being closed and not a rule
 * that never applied.
 *
 * Issue #2776: on a closed channel the CMS catch-all route answers `500` to a signed-in buyer, and
 * to an anonymous miss that looks like a file. No assertion here depends on that status: the
 * rules sit on product addresses, and the file-path limit compares a file address with a rule to
 * one without.
 */
test.describe('URL redirect rules on a channel closed to anonymous visitors (213 T056a, FR-022a)', () => {
  const restorations = new Restorations();
  let admin: AdminApi;
  let channel: Channel;
  let buyer: Buyer;
  const at = { live: '', gone: '', permanent: '', temporary: '', file: '', otherFile: '', target: '' };

  test.beforeAll(async () => {
    admin = await signInAdmin();
    channel = await defaultChannel(admin);
    expect(channel.anonymousAccess, `the channel ${channel.code} must be open to anonymous visitors before this runs`).toBe(true);
    buyer = await signInBuyer();

    const live = await createProduct(admin, restorations, { sku: name('live').toUpperCase(), name: `T152 ${tag} live` });
    at.live = channel.at(`/p/${live.slug}`);
    at.gone = channel.at(`/p/${name('gone')}`);
    at.permanent = channel.at(`/p/${name('permanent')}`);
    at.temporary = channel.at(`/p/${name('temporary')}`);
    at.file = `/img/${name('old')}.jpg`;
    at.otherFile = `/img/${name('other')}.jpg`;
    at.target = channel.at('/catalog');
    const to = { kind: 'path', path: at.target };
    const rule = (rest: Record<string, unknown>) => saveRule(admin, restorations, { salesChannelId: channel.id, ...rest });
    await rule({ source: at.live, target: to, applies: 'always', confirmShadowing: true });
    await rule({ source: at.gone, statusCode: 410, target: { kind: 'none' } });
    await rule({ source: at.permanent, statusCode: 301, target: to });
    await rule({ source: at.temporary, statusCode: 302, target: to });
    await rule({ source: at.file, statusCode: 301, target: to });

    // Open: every rule is public and answers anyone.
    await until('the rules on the open channel', () => served(at.permanent), redirectTo(301, at.target));
    expect(await served(at.live), 'the "always" rule over a live page, open channel').toEqual({ status: 301, location: at.target });
    expect((await served(at.gone)).status, 'the 410 rule, open channel').toBe(410);
    expect(await served(at.temporary), 'the 302 rule, open channel').toEqual({ status: 302, location: at.target });
    expect(await served(at.file), 'the file-path rule, open channel').toEqual({ status: 301, location: at.target });

    // Closed. Waited for by the compile and the storefront's copy of the map, never by an answer
    // the tests below assert, so each limit fails on its own when it does not hold.
    restorations.add(`open ${channel.code} to anonymous visitors again`, async () => {
      await setAnonymousAccess(admin, channel.code, true);
    });
    const closedAt = Date.parse(await setAnonymousAccess(admin, channel.code, false));
    const compiled = await until(
      'the closed channel compiled',
      () => compiledAt(admin, channel.id),
      (when) => when !== null && Date.parse(when) > closedAt,
    );
    // The storefront asks for the map again once its copy is REDIRECT_MAP_FRESH_FOR_MS old, on a
    // request; keep asking until a copy read after the compile is certainly the one in use.
    const refreshed = Date.now() + REDIRECT_MAP_FRESH_FOR_MS + 5_000;
    while (Date.now() < refreshed) {
      await served(at.target, buyer);
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
    console.log(`[url-redirects] closed channel: compiled after ${(compiled.elapsedMs / 1000).toFixed(1)} s`);
  });

  test.afterAll(async () => {
    await restorations.runAll();
  });

  test('an "always" rule over a live page leaves the page served', async () => {
    expect(await served(at.live, buyer)).toEqual({ status: 200, location: null });
  });

  test('a 410 rule answers 404', async () => {
    expect(await served(at.gone, buyer)).toEqual({ status: 404, location: null });
  });

  test('a 301 rule answers 308, and a 302 rule 307', async () => {
    expect(await served(at.permanent, buyer)).toEqual({ status: 308, location: at.target });
    expect(await served(at.temporary, buyer)).toEqual({ status: 307, location: at.target });
  });

  test('a rule on a file path does nothing', async () => {
    const withRule = await served(at.file, buyer);
    expect(withRule.location, 'no redirect for a file path').toBeNull();
    // What a file address without a rule answers, whatever that is (#2776 makes it 500 today).
    expect(withRule.status).toBe((await served(at.otherFile, buyer)).status);
  });
});
