import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { UrlRedirectChannelStatus } from '@endora-commerce/contracts';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, withSession } from '../../helpers/render-with-session';
import { setMobileViewport } from '../../setup';

/**
 * `specs/213-url-redirects/` T066 (US1; `contracts/admin-api.md` §4) — the channel status screen
 * at `/url-redirects/status`: per channel the last compile's revision and time, its counts against
 * the per-channel limits, and its warnings, each linking to the rule it names. A channel that has
 * never compiled says so. S12 (with PR-5a's T158): the link is the rule's source as written, in
 * mono, and its language, followed by the warning; a channel-level warning and one whose rule was
 * deleted since the compile have no link. The bundle is empty, so every string renders as its
 * `url_redirects.<key>` placeholder.
 *
 * T067 (designer review, S13): no channel is the kit's empty state, and a limit used to 90 % or
 * more carries a "near the limit" badge.
 */

const MODULE = 'url_redirects';
const k = (key: string): string => `${MODULE}.${key}`;

const CHANNEL_A = '00000000-0000-4000-8000-0000000000c1';
const CHANNEL_B = '00000000-0000-4000-8000-0000000000c2';
const RULE_ID = '00000000-0000-4000-8000-0000000000a1';
const RULE_RAW = '00000000-0000-4000-8000-0000000000a2';
const RULE_DELETED = '00000000-0000-4000-8000-0000000000a3';

const CHANNELS: UrlRedirectChannelStatus[] = [
  {
    salesChannelId: CHANNEL_A,
    code: 'retail',
    name: { en: 'Retail shop', pl: 'Sklep detaliczny' },
    active: true,
    anonymousAccess: true,
    revision: 7,
    compiledAt: '2026-12-18T09:30:00.000Z',
    failedSince: null,
    ruleCount: 1250,
    exactCount: 1200,
    patternCount: 30,
    prefixCount: 20,
    byteSize: 81920,
    warnings: [
      { ruleId: RULE_ID, code: 'target_missing', sourceDisplay: '/old-drill.html', languageCode: 'de' },
      { ruleId: null, code: 'automatic_overflow', sourceDisplay: null, languageCode: null },
      { ruleId: RULE_RAW, code: 'dropped_loop', sourceDisplay: '/shop/*', languageCode: null, loopWith: [{ id: RULE_ID, source: '/sale', languageCode: 'de' }] },
      // A rule deleted since the compile: the warning stays, the rule has no name to give.
      { ruleId: RULE_DELETED, code: 'shadows_live_page', sourceDisplay: null, languageCode: null },
    ],
    truncatedWarnings: 3,
    limits: { rules: { used: 1250, max: 100000 }, patterns: { used: 50, max: 1000 } },
  },
  {
    salesChannelId: CHANNEL_B,
    code: 'wholesale',
    name: { en: 'Wholesale', pl: 'Hurt' },
    active: false,
    anonymousAccess: false,
    revision: null,
    compiledAt: null,
    failedSince: null,
    ruleCount: 0,
    exactCount: 0,
    patternCount: 0,
    prefixCount: 0,
    byteSize: 0,
    warnings: [],
    truncatedWarnings: 0,
    limits: { rules: { used: 0, max: 100000 }, patterns: { used: 0, max: 1000 } },
  },
];

const state = vi.hoisted(() => ({ calls: [] as string[], channels: [] as unknown[] }));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: async (url: string) => {
        state.calls.push(url);
        if (url.startsWith('/api/v1/admin/url-redirects/channels')) return { data: state.channels };
        return { data: null };
      },
      post: vi.fn(),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const { ChannelStatus } = await import('../../../../packages/modules/url_redirects/src/admin/pages/ChannelStatus');

function render() {
  return renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/url-redirects/status']}>
        <ChannelStatus />
      </MemoryRouter>,
      { session: adminSession({ permissions: ['url_redirects:read'] }) },
    ),
    {},
  );
}

/** A channel's card, named by the channel's name in the admin's language (issue #3214). */
const channelSection = async (name: string): Promise<HTMLElement> => screen.findByRole('region', { name });

describe('ChannelStatus (T066)', () => {
  beforeEach(() => {
    setMobileViewport(false);
    state.calls.length = 0;
    state.channels = CHANNELS;
  });
  afterEach(() => cleanup());

  it('reads GET /channels', async () => {
    render();
    await channelSection('Retail shop');
    expect(state.calls).toContain('/api/v1/admin/url-redirects/channels');
    // The code stays beside the name: it is what an import file names the channel by.
    expect(within(await channelSection('Retail shop')).getByText('retail')).toBeInTheDocument();
  });

  it('shows the revision, the compile time and the counts against the limits', async () => {
    render();
    const retail = await channelSection('Retail shop');
    expect(within(retail).getByText('7')).toBeInTheDocument();
    expect(within(retail).getByText(k('status.compiledAt'))).toBeInTheDocument();
    expect(within(retail).getByTestId('compiled-at').textContent).not.toBe('');
    expect(within(retail).getByTestId('limit-rules').textContent).toBe('1,250 / 100,000');
    expect(within(retail).getByTestId('limit-patterns').textContent).toBe('50 / 1,000');
    expect(within(retail).getByTestId('count-exact').textContent).toBe('1,200');
  });

  it('says that the last compile failed, on that channel only, and differently where none has succeeded (T150)', async () => {
    const at = '2026-12-26T10:00:00.000Z';
    state.channels = [{ ...CHANNELS[0]!, failedSince: at }, CHANNELS[1]!];
    render();
    const retail = await channelSection('Retail shop');
    expect(within(retail).getByRole('alert')).toHaveTextContent(k('status.failed'));
    // What was applied before is still in force, so it stays on the card.
    expect(within(retail).getByTestId('compiled-at').textContent).not.toBe('');
    expect(within(await channelSection('Wholesale')).queryByRole('alert')).toBeNull();

    cleanup();
    state.channels = [{ ...CHANNELS[1]!, failedSince: at }];
    render();
    expect(within(await channelSection('Wholesale')).getByRole('alert')).toHaveTextContent(k('status.failedNeverApplied'));
  });

  it('lists the warnings, each naming the rule it is about as a link', async () => {
    render();
    const retail = await channelSection('Retail shop');
    const warnings = within(retail).getByRole('list', { name: k('status.warnings') });
    const items = within(warnings).getAllByRole('listitem');
    expect(within(items[0]!).getByText(k('health.target_missing'))).toBeInTheDocument();
    expect(within(items[0]!).getByRole('link')).toHaveAttribute('href', `/url-redirects/${RULE_ID}`);
    expect(within(items[1]!).getByText(k('status.warning.automatic_overflow'))).toBeInTheDocument();
    expect(within(items[1]!).queryByRole('link')).toBeNull();
    expect(within(retail).getByText(k('status.truncatedWarnings'))).toBeInTheDocument();
  });

  it('S12: names each warning\'s rule by its source, in mono, and its language, followed by the warning', async () => {
    render();
    const retail = await channelSection('Retail shop');
    const items = within(within(retail).getByRole('list', { name: k('status.warnings') })).getAllByRole('listitem');
    const link = within(items[0]!).getByRole('link');
    expect(link).toHaveAccessibleName(`/old-drill.html German ${k('health.target_missing')}`);
    expect(within(link).getByText('/old-drill.html').tagName).toBe('CODE');
    expect(link.textContent).not.toContain(k('status.openRule'));
    // A rule with no language is named by its source alone.
    const raw = within(items[2]!).getByRole('link');
    expect(raw).toHaveAttribute('href', `/url-redirects/${RULE_RAW}`);
    expect(raw).toHaveAccessibleName(`/shop/* ${k('health.dropped_loop')}`);
    // A loop names the redirects it runs through (#3280).
    expect(items[2]!.textContent).toContain('/sale (German)');
    expect(screen.queryByText(k('status.openRule'))).toBeNull();
  });

  it('S12: gives a channel-level warning and one whose rule is gone no link', async () => {
    render();
    const retail = await channelSection('Retail shop');
    const items = within(within(retail).getByRole('list', { name: k('status.warnings') })).getAllByRole('listitem');
    expect(within(items[1]!).queryByRole('link')).toBeNull();
    expect(within(items[3]!).getByText(k('health.shadows_live_page'))).toBeInTheDocument();
    expect(within(items[3]!).queryByRole('link')).toBeNull();
    expect(items[3]!.textContent).not.toContain(RULE_DELETED);
  });

  it('says a channel has not compiled yet, and marks it inactive and closed to anonymous visitors', async () => {
    render();
    const wholesale = await channelSection('Wholesale');
    expect(within(wholesale).getByText(k('status.notCompiled'))).toBeInTheDocument();
    expect(within(wholesale).getByText(k('status.inactive'))).toBeInTheDocument();
    expect(within(wholesale).getByText(k('status.closed'))).toBeInTheDocument();
    expect(within(wholesale).getByText(k('status.noWarnings'))).toBeInTheDocument();
  });

  it('S13: shows the kit empty state when there is no sales channel', async () => {
    state.channels = [];
    render();
    const title = await screen.findByText(k('status.noChannels'));
    expect(title.closest('[data-empty-state="no-data"]')).not.toBeNull();
  });

  it('S13: marks a limit used to 90 % or more as near the limit, and only that one', async () => {
    state.channels = [
      { ...CHANNELS[0], limits: { rules: { used: 90000, max: 100000 }, patterns: { used: 899, max: 1000 } } },
    ];
    render();
    const retail = await channelSection('Retail shop');
    expect(within(retail).getAllByText(k('status.limitNear'))).toHaveLength(1);
    expect(within(within(retail).getByTestId('limit-rules').parentElement as HTMLElement).getByText(k('status.limitNear'))).toBeInTheDocument();
  });

  it('S4: links the uncounted warnings to the rules list filtered by the channel', async () => {
    render();
    const retail = await channelSection('Retail shop');
    expect(within(retail).getByRole('link', { name: k('status.truncatedWarnings') })).toHaveAttribute(
      'href',
      `/url-redirects?channelId=${CHANNEL_A}`,
    );
  });
});
