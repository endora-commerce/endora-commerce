import { describe, expect, it } from 'vitest';
import type { AddressRecord, OrganizationRecord } from '@endora-commerce/contracts';
import { RelatedPayerLinkCache } from './link-cache.js';
import { RelatedPayerLinkReadService } from './link-read-port.js';
import { RelatedPayerPolicyService, type CachedLink } from './related-payer-policy.js';

/**
 * `specs/199-quote-request-parties/` T017 (research R-02, contracts/payer-candidates.md §1) —
 * `relatedPayerLinkReadPort`: a buyer's payer links that `evaluateLinkUsability` answers usable
 * for, on a channel at an instant, with no person's permission asked. Over in-memory stand-ins,
 * through the same policy service placement uses, so "candidate on the quote" and "usable on the
 * order" cannot drift apart.
 */
const BUYER = '00000000-0000-4000-8000-0000000000b1';
const PAYER = '00000000-0000-4000-8000-0000000000b2';
const PAYER_2 = '00000000-0000-4000-8000-0000000000b3';
const CHANNEL = '00000000-0000-4000-8000-0000000000d1';
const DEFAULT_CHANNEL = '00000000-0000-4000-8000-0000000000d0';
const A1 = '00000000-0000-4000-8000-0000000000a1';
const A2 = '00000000-0000-4000-8000-0000000000a2';
const AT = new Date('2026-12-02T12:00:00.000Z');

type Link = CachedLink & { organizationId: string };

function link(over: Partial<Link> = {}): Link {
  return {
    id: `00000000-0000-4000-8000-0000000000e${over.payerOrganizationId === PAYER_2 ? '2' : '1'}`,
    organizationId: BUYER,
    payerOrganizationId: PAYER,
    state: 'active',
    addressScope: 'all',
    billingAddressId: null,
    validFrom: null,
    validTo: null,
    commercialTerms: 'buyer',
    ...over,
  };
}

function harness(
  options: {
    links?: Link[];
    enabledChannels?: string[];
    payer?: Partial<OrganizationRecord> | null;
    billing?: Array<Partial<AddressRecord>>;
  } = {},
) {
  const links = options.links ?? [link()];
  const asked = { channels: [] as string[], permissions: 0 };
  const billing = (options.billing ?? [
    { id: A1, kind: 'billing', deletedAt: null },
    { id: A2, kind: 'billing', deletedAt: null },
  ]) as AddressRecord[];
  const em = {
    find: async (_e: unknown, where: Record<string, unknown>) =>
      links.filter((l) => Object.entries(where).every(([k, v]) => (l as unknown as Record<string, unknown>)[k] === v)),
  };
  const channelEnabled = async (salesChannelId: string) => {
    asked.channels.push(salesChannelId);
    return (options.enabledChannels ?? [CHANNEL, DEFAULT_CHANNEL]).includes(salesChannelId);
  };
  const policy = new RelatedPayerPolicyService({
    emFactory: () => em as never,
    now: () => new Date('2020-01-01T00:00:00.000Z'),
    cache: new RelatedPayerLinkCache<CachedLink>(),
    channelEnabled,
    permissions: {
      can: async () => {
        asked.permissions += 1;
        return false;
      },
    },
    organizations: {
      findById: async (id: string) =>
        options.payer === null
          ? null
          : ({ id, name: 'Payer SA', status: 'active', isPersonal: false, deletedAt: null, ...options.payer } as OrganizationRecord),
    },
    addresses: {
      listForOrganization: async () => billing.filter((a) => !a.deletedAt),
      findByIds: async () => [],
    },
  });
  const port = new RelatedPayerLinkReadService({
    policy,
    channelEnabled,
    defaultChannelId: async () => DEFAULT_CHANNEL,
  });
  return { port, asked };
}

describe('relatedPayerLinkReadPort.linkedPayers (research R-02)', () => {
  it('answers a usable link with its allowed live billing addresses, asking no person', async () => {
    const { port, asked } = harness();
    expect(await port.linkedPayers(BUYER, { salesChannelId: CHANNEL, at: AT })).toEqual([
      { linkId: link().id, payerOrganizationId: PAYER, billingAddressIds: [A1, A2], addressScope: 'all' },
    ]);
    expect(asked.permissions).toBe(0);
  });

  it('judges the link at `at`, not at the clock', async () => {
    const window = { validFrom: new Date('2026-12-01T00:00:00.000Z'), validTo: new Date('2026-12-03T00:00:00.000Z') };
    expect(await harness({ links: [link(window)] }).port.linkedPayers(BUYER, { salesChannelId: CHANNEL, at: AT })).toHaveLength(1);
  });

  it('leaves out a revoked or inactive link, and one outside its window', async () => {
    for (const over of [
      { state: 'revoked' as const },
      { state: 'inactive' as const },
      { validTo: new Date('2026-12-01T00:00:00.000Z') },
      { validFrom: new Date('2026-12-03T00:00:00.000Z') },
    ]) {
      expect(await harness({ links: [link(over)] }).port.linkedPayers(BUYER, { salesChannelId: CHANNEL, at: AT })).toEqual(
        [],
      );
    }
  });

  it('leaves out a blocked, personal or deleted payer', async () => {
    for (const payer of [{ status: 'blocked' as const }, { isPersonal: true }, { deletedAt: new Date() }, null]) {
      expect(await harness({ payer }).port.linkedPayers(BUYER, { salesChannelId: CHANNEL, at: AT })).toEqual([]);
    }
  });

  it('leaves out a payer with no allowed live billing address', async () => {
    expect(await harness({ billing: [] }).port.linkedPayers(BUYER, { salesChannelId: CHANNEL, at: AT })).toEqual([]);
    expect(
      await harness({ links: [link({ addressScope: 'one', billingAddressId: '00000000-0000-4000-8000-0000000000ff' })] })
        .port.linkedPayers(BUYER, { salesChannelId: CHANNEL, at: AT }),
    ).toEqual([]);
  });

  it('a one-address link answers exactly that address', async () => {
    const result = await harness({ links: [link({ addressScope: 'one', billingAddressId: A2 })] }).port.linkedPayers(BUYER, {
      salesChannelId: CHANNEL,
      at: AT,
    });
    expect(result).toEqual([{ linkId: link().id, payerOrganizationId: PAYER, billingAddressIds: [A2], addressScope: 'one' }]);
  });

  it('keeps the links in the order they are read (oldest first)', async () => {
    const result = await harness({ links: [link(), link({ payerOrganizationId: PAYER_2 })] }).port.linkedPayers(BUYER, {
      salesChannelId: CHANNEL,
      at: AT,
    });
    expect(result.map((p) => p.payerOrganizationId)).toEqual([PAYER, PAYER_2]);
  });

  it('answers [] on a channel where related payers are disabled', async () => {
    expect(
      await harness({ enabledChannels: [DEFAULT_CHANNEL] }).port.linkedPayers(BUYER, { salesChannelId: CHANNEL, at: AT }),
    ).toEqual([]);
  });

  it('judges a quote with no channel on the default channel', async () => {
    const enabled = harness({ enabledChannels: [DEFAULT_CHANNEL] });
    expect(await enabled.port.linkedPayers(BUYER, { salesChannelId: null, at: AT })).toHaveLength(1);
    expect(enabled.asked.channels).toEqual([DEFAULT_CHANNEL]);
    const disabled = harness({ enabledChannels: [CHANNEL] });
    expect(await disabled.port.linkedPayers(BUYER, { salesChannelId: null, at: AT })).toEqual([]);
  });

  it('reads another buyer’s links as none', async () => {
    const { port } = harness();
    expect(await port.linkedPayers('00000000-0000-4000-8000-0000000000c9', { salesChannelId: CHANNEL, at: AT })).toEqual([]);
  });
});
