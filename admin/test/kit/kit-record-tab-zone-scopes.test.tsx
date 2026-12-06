import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { AdminZoneProps, ScopeRef } from '@endora-commerce/contracts';
import { recordTabComponent, type AdminContributions } from '@endora-commerce/admin-kit/contributions';
import { useRecordTabZone, type RecordTabZoneItem } from '@endora-commerce/admin-kit/zones';
import { renderWithI18n } from '../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../helpers/render-with-session';

/**
 * Layer 2b, scopes (`specs/197-universal-record-tabs/contracts/record-tab-participation.md` P3;
 * FR-040; User Story 7): a contribution to a zone whose host declares `scopeLevels` may declare the
 * `scopes` its panel supports, and the host passes its current level as the hook's `scopeLevel`
 * option. Each tab reports `availableAtScope`; a tab without `scopes` is available at every level.
 * The kit never mounts the panel of a tab that is not available at the host's level: the host shows
 * its own notice instead (OQ-4 = A).
 */

const PRODUCT = '00000000-0000-4000-8000-00000000b001';
const CHANNEL = '00000000-0000-4000-8000-00000000c001';

type Props = AdminZoneProps<'product.editor.tabs'>;

function Panel({ scope }: Props): ReactNode {
  return <p>{`panel at ${scope.level}`}</p>;
}

const panels = {
  everywhere: vi.fn(() => Promise.resolve({ default: Panel })),
  globalOnly: vi.fn(() => Promise.resolve({ default: Panel })),
  toChannel: vi.fn(() => Promise.resolve({ default: Panel })),
};

const CONTRIBUTIONS: AdminContributions = {
  zones: [
    recordTabComponent('product.editor.tabs', panels.everywhere, {
      tab: { id: 'alpha.everywhere', labelKey: 'tab.everywhere' },
      weight: 1,
    }),
    recordTabComponent('product.editor.tabs', panels.globalOnly, {
      tab: { id: 'alpha.global', labelKey: 'tab.global', scopes: ['global'] },
      weight: 2,
    }),
    recordTabComponent('product.editor.tabs', panels.toChannel, {
      tab: { id: 'alpha.channel', labelKey: 'tab.channel', scopes: ['global', 'channel'] },
      weight: 3,
    }),
  ],
};

const BUNDLE = { alpha: { 'tab.everywhere': 'Everywhere', 'tab.global': 'Global only', 'tab.channel': 'To channel' } };

const SCOPES: Record<ScopeRef['level'], ScopeRef> = {
  global: { level: 'global' },
  channel: { level: 'channel', channelId: CHANNEL },
  channel_language: { level: 'channel_language', channelId: CHANNEL, languageCode: 'pl-PL' },
};

function Host({ scope, active, passLevel }: { scope: ScopeRef; active: string; passLevel: boolean }): ReactNode {
  const zone = useRecordTabZone(
    'product.editor.tabs',
    { productId: PRODUCT, productType: 'simple', scope, saveSession: { sessionId: 'kit-scopes' } },
    passLevel ? { scopeLevel: scope.level } : {},
  );
  return (
    <>
      <ul aria-label="strip">
        {zone.tabs.map((tab: RecordTabZoneItem) => (
          <li key={tab.id}>{`${tab.id}|${String(tab.availableAtScope)}`}</li>
        ))}
      </ul>
      <div data-testid="panel">{zone.renderPanel(active)}</div>
    </>
  );
}

function render(scope: ScopeRef, options: { active?: string; passLevel?: boolean } = {}): void {
  renderWithI18n(
    <>
      {withSession(<Host scope={scope} active={options.active ?? 'none'} passLevel={options.passLevel ?? true} />, {
        session: adminSession({ permissions: ['*'] }),
        presence: modulePresence({ present: ['alpha'] }),
        contributions: [{ moduleId: 'alpha', contributions: CONTRIBUTIONS }],
      })}
    </>,
    BUNDLE,
  );
}

const strip = (): string[] =>
  within(screen.getByRole('list', { name: 'strip' }))
    .queryAllByRole('listitem')
    .map((item) => item.textContent ?? '');

afterEach(() => {
  cleanup();
  for (const panel of Object.values(panels)) panel.mockClear();
});

describe('useRecordTabZone — availableAtScope (spec 197 P3, FR-040)', () => {
  it('marks every tab available without the scopeLevel option, whatever it declares', () => {
    render(SCOPES.channel_language, { passLevel: false });
    expect(strip()).toEqual(['alpha.everywhere|true', 'alpha.global|true', 'alpha.channel|true']);
  });

  it.each([
    ['global', ['alpha.everywhere|true', 'alpha.global|true', 'alpha.channel|true']],
    ['channel', ['alpha.everywhere|true', 'alpha.global|false', 'alpha.channel|true']],
    ['channel_language', ['alpha.everywhere|true', 'alpha.global|false', 'alpha.channel|false']],
  ] as const)('at %s, a tab is available where its scopes include the level, and one without scopes always', (level, expected) => {
    render(SCOPES[level]);
    // Every tab stays in the strip; availability is reported, never a removal.
    expect(strip()).toEqual(expected);
  });

  it('renders a tab without scopes at every level, with the scope in its props', async () => {
    render(SCOPES.channel_language, { active: 'alpha.everywhere' });
    expect(await screen.findByText('panel at channel_language')).toBeInTheDocument();
  });

  it('renders a scoped tab’s panel at a level it supports', async () => {
    render(SCOPES.channel, { active: 'alpha.channel' });
    expect(await screen.findByText('panel at channel')).toBeInTheDocument();
  });

  it('never mounts or fetches a panel at a level its tab does not support (OQ-4 = A)', () => {
    render(SCOPES.channel, { active: 'alpha.global' });
    expect(screen.getByTestId('panel')).toBeEmptyDOMElement();
    expect(panels.globalOnly).not.toHaveBeenCalled();
  });
});

describe('recordTabComponent — scopes', () => {
  it('passes tab.scopes through on the declaration', () => {
    const load = (): Promise<{ default: typeof Panel }> => Promise.resolve({ default: Panel });
    expect(
      recordTabComponent('product.editor.tabs', load, {
        tab: { id: 'alpha.global', labelKey: 'tab.global', scopes: ['global'] },
      }).tab,
    ).toEqual({ id: 'alpha.global', labelKey: 'tab.global', scopes: ['global'] });
  });

  it('refuses scopes on a zone whose host declares no scope levels, and a level that is not one (FR-041)', () => {
    const opportunityPanel = (): Promise<{ default: (props: { opportunityId: string }) => ReactNode }> =>
      Promise.resolve({ default: () => null });
    recordTabComponent('opportunity.detail.tabs', opportunityPanel, {
      // @ts-expect-error — `opportunity.detail.tabs` declares no scope levels.
      tab: { id: 'alpha.notes', labelKey: 'tab.notes', scopes: ['global'] },
    });
    recordTabComponent('product.editor.tabs', () => Promise.resolve({ default: Panel }), {
      // @ts-expect-error — `language` is not an editor scope level.
      tab: { id: 'alpha.global', labelKey: 'tab.global', scopes: ['global', 'language'] },
    });
  });
});
