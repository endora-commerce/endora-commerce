import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CatalogProductAvailabilityPort, ProductAudience, ProductAvailabilityScope } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { scopedValuesFixture, type ScopedValuesFixture } from '../../helpers/scoped-values-fixture.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { attachRuleBySql, clearWebsiteRules } from '../../integration/product_visibility_rules/website-rule-fixtures.js';

/**
 * `specs/202-product-visibility-rules/` T091a — `ProductAvailabilityScope.admitRuleExcluded`
 * (contracts/ports.md §6; FR-090, FR-091; owner N1, H2 A, 9b-C1).
 *
 * With the flag, `catalogProductAvailabilityPort.filterAvailable` also answers a product that is
 * absent from a governed channel **only** because the website rule leaves it out
 * (`productRuleGovernancePort.excludedOnlyByRule`), judged as if it were on that channel: not
 * deleted or archived, effective **channel** status active (`coalesce(channel cell, global)`, a
 * per-language status never read), inside its publication window and admitted by its audience.
 * Without the flag, on an ungoverned channel, and with `product_visibility_rules` off on either
 * axis, the answer is today's.
 *
 * The rule's definition is never met by these products, and no test runs the website-rule jobs:
 * membership is what the fixture writes, so "absent only because of the rule" is exactly
 * "a live non-member of the governed channel".
 */
describe('catalogProductAvailabilityPort — admitRuleExcluded (spec 202, T091a)', () => {
  let h: BackendServerHandle;
  let fx: ScopedValuesFixture;
  const PL = 'pl-PL';
  const EN = 'en-US';
  let home: string;
  let governed: string;
  let ungoverned: string;
  const ORG = randomUUID();
  const OTHER_ORG = randomUUID();
  const BUYER: ProductAudience = { organizationId: ORG, authenticated: true };
  /** A product on the governed channel: today's answer, whatever the flag. */
  let member: string;
  /** A member whose channel × language status is inactive: refused at that language, flag or not. */
  let memberLanguageOff: string;
  /** Live non-members of `governed` — the rule leaves them out. */
  let excluded: string;
  let excludedLanguageOff: string;
  let excludedChannelActive: string;
  /** Non-members of `governed` absent for another reason too. */
  let excludedChannelInactive: string;
  let excludedGlobalInactive: string;
  let excludedArchived: string;
  let excludedOutsideWindow: string;
  let excludedOtherAudience: string;

  const port = (): CatalogProductAvailabilityPort => h.container.resolve<CatalogProductAvailabilityPort>('catalogProductAvailabilityPort');
  const ask = (ids: readonly string[], scope: Partial<ProductAvailabilityScope> & { channelId: string }) =>
    port().filterAvailable(ids, { languageCode: PL, audience: BUYER, ...scope });
  const all = () => [
    member,
    memberLanguageOff,
    excluded,
    excludedLanguageOff,
    excludedChannelActive,
    excludedChannelInactive,
    excludedGlobalInactive,
    excludedArchived,
    excludedOutsideWindow,
    excludedOtherAudience,
  ];
  const channelCell = (productId: string, channelId: string, status: 'active' | 'inactive') =>
    fx.sql(
      `insert into product_channel_scopes (product_id, sales_channel_id, status, created_at, updated_at) values (?, ?, ?, now(), now())`,
      [productId, channelId, status],
    );
  const languageCell = (productId: string, channelId: string, languageCode: string, status: 'active' | 'inactive') =>
    fx.sql(
      `insert into product_channel_language_scopes (product_id, sales_channel_id, language_code, status, created_at, updated_at)
       values (?, ?, ?, ?, now(), now())`,
      [productId, channelId, languageCode, status],
    );

  beforeAll(async () => {
    h = await setupBackendServer();
    await clearWebsiteRules(h);
    fx = scopedValuesFixture(() => h);
    home = await fx.channel([PL]);
    governed = await fx.channel([PL, EN]);
    ungoverned = await fx.channel([PL, EN]);

    member = await fx.product({ channels: [home, governed] });
    memberLanguageOff = await fx.product({ channels: [home, governed] });
    await languageCell(memberLanguageOff, governed, PL, 'inactive');

    excluded = await fx.product({ channels: [home] });
    excludedLanguageOff = await fx.product({ channels: [home] });
    // H2 A — inactive in every language of the governed channel, pending admission (FR-093).
    await languageCell(excludedLanguageOff, governed, PL, 'inactive');
    await languageCell(excludedLanguageOff, governed, EN, 'inactive');
    excludedChannelActive = await fx.product({ channels: [home] });
    await channelCell(excludedChannelActive, governed, 'active');

    excludedChannelInactive = await fx.product({ channels: [home] });
    await channelCell(excludedChannelInactive, governed, 'inactive');
    excludedGlobalInactive = await fx.product({ channels: [home] });
    await fx.sql(`update products set status = 'inactive' where id = ?`, [excludedGlobalInactive]);
    excludedArchived = await fx.product({ channels: [home] });
    await fx.sql(`update products set archived_at = now() where id = ?`, [excludedArchived]);
    excludedOutsideWindow = await fx.product({ channels: [home] });
    await fx.sql(`update products set publish_until = now() - interval '1 day' where id = ?`, [excludedOutsideWindow]);
    excludedOtherAudience = await fx.product({ channels: [home] });
    await fx.sql(`update products set visibility = 'organization_restricted', allowed_organization_ids = ?::jsonb where id = ?`, [
      JSON.stringify([OTHER_ORG]),
      excludedOtherAudience,
    ]);

    await attachRuleBySql(h, [governed], `Admit ${fx.run}`, {
      match: 'all',
      conditions: [{ kind: 'attribute_boolean', attributeKey: `never_${fx.run}`, value: true }],
    });
  }, 5 * 60_000);

  afterAll(async () => {
    await clearWebsiteRules(h);
    await fx.cleanup();
    await teardownBackendServer(h);
  });

  it('without the flag the answer is today’s: members only', async () => {
    expect(await ask(all(), { channelId: governed })).toEqual(new Set([member]));
  });

  it('with the flag only the ids excludedOnlyByRule admits are added, judged as members', async () => {
    expect(await ask(all(), { channelId: governed, admitRuleExcluded: true })).toEqual(
      new Set([member, excluded, excludedLanguageOff, excludedChannelActive]),
    );
  });

  it('a per-language inactive status is ignored for an admitted product (H2 A) and for nobody else', async () => {
    const flagged = await ask([excludedLanguageOff, memberLanguageOff], { channelId: governed, admitRuleExcluded: true });
    expect(flagged).toEqual(new Set([excludedLanguageOff]));
    expect(await ask([excludedLanguageOff], { channelId: governed, languageCode: EN, admitRuleExcluded: true })).toEqual(
      new Set([excludedLanguageOff]),
    );
  });

  it('the channel cell, the window, the audience, archive and global status still refuse (N1, 9b-C1)', async () => {
    const flagged = await ask(
      [excludedChannelInactive, excludedGlobalInactive, excludedArchived, excludedOutsideWindow, excludedOtherAudience],
      { channelId: governed, admitRuleExcluded: true },
    );
    expect(flagged).toEqual(new Set());
  });

  it('the audience of the asker decides: the allowed organisation is admitted', async () => {
    expect(
      await ask([excludedOtherAudience], {
        channelId: governed,
        audience: { organizationId: OTHER_ORG, authenticated: true },
        admitRuleExcluded: true,
      }),
    ).toEqual(new Set([excludedOtherAudience]));
  });

  it('a language the channel does not offer still answers nothing', async () => {
    expect(await ask(all(), { channelId: governed, languageCode: 'de-DE', admitRuleExcluded: true })).toEqual(new Set());
  });

  it('on a channel no rule governs, the flag changes nothing', async () => {
    expect(await ask(all(), { channelId: ungoverned, admitRuleExcluded: true })).toEqual(await ask(all(), { channelId: ungoverned }));
    expect(await ask([excluded], { channelId: ungoverned, admitRuleExcluded: true })).toEqual(new Set());
  });

  it.each(['deactivated', 'platform-unavailable'] as const)('with product_visibility_rules %s the flag changes nothing', async (axis) => {
    await withModuleOff('product_visibility_rules', axis, async () => {
      expect(await ask(all(), { channelId: governed, admitRuleExcluded: true })).toEqual(new Set([member]));
    });
  });

  it('after the rule is detached the flag changes nothing', async () => {
    await clearWebsiteRules(h);
    try {
      expect(await ask(all(), { channelId: governed, admitRuleExcluded: true })).toEqual(new Set([member]));
    } finally {
      await attachRuleBySql(h, [governed], `Admit again ${fx.run}`, {
        match: 'all',
        conditions: [{ kind: 'attribute_boolean', attributeKey: `never_${fx.run}`, value: true }],
      });
    }
  });
});
