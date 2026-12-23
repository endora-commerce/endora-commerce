// @vitest-environment jsdom
import { useState, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import type { SeoDirectiveStatus, SeoPageRobotsToken } from '@endora-commerce/contracts';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import en from '../../../i18n/en.json' with { type: 'json' };
import pl from '../../../i18n/pl.json' with { type: 'json' };

/**
 * `specs/220-page-robots-canonical/` T019 — the directive editors the product tab (PR-2) and the SEO
 * screen (PR-3) place: `RobotsSelect` (four choices and *Not set*, with where the value in force comes
 * from), `CanonicalTargetField` (a kind switch, the three admin-kit pickers, a path input whose §1
 * problem is shown inline, and the advice to choose a page), `DirectiveStatusList` (per channel ×
 * language: active, active but not checked, not active with its reason, home) and the shared warning
 * that a canonical page has no effect while the page is `noindex` (FR-004, FR-006, FR-007).
 *
 * The pickers ask the API for their options; the client is stubbed with empty lists.
 */

const getSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: { get: (...args: unknown[]) => getSpy(...args), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
  };
});

const { RobotsSelect } = await import('./RobotsSelect.js');
const { CanonicalTargetField } = await import('./CanonicalTargetField.js');
const { DirectiveStatusList } = await import('./DirectiveStatusList.js');
const { NoindexCanonicalWarning } = await import('./NoindexCanonicalWarning.js');

const enBundle = en as Record<string, string>;
const plBundle = pl as Record<string, string>;

function tr(key: string, values: Record<string, string> = {}, bundle: Record<string, string> = enBundle): string {
  const raw = bundle[key];
  if (raw === undefined) throw new Error(`missing seo key ${key}`);
  return raw.replace(/\{(\w+)\}/g, (_m, name: string) => values[name] ?? `{${name}}`);
}

const PAGE = { entityType: 'category' as const, entityId: '33333333-3333-4333-8333-333333333301' };
const RETAIL = '11111111-1111-4111-8111-111111111101';
const B2B = '11111111-1111-4111-8111-111111111102';
const TARGET = '22222222-2222-4222-8222-222222222201';

function withBundle(node: ReactNode, language: 'en' | 'pl' = 'en') {
  return render(
    <TranslationProvider language={language} initialBundle={{ seo: language === 'pl' ? plBundle : enBundle }}>
      {node}
    </TranslationProvider>,
  );
}

async function expectNoAxeViolations(container: HTMLElement): Promise<void> {
  const result = await axe.run(container, { rules: { region: { enabled: false } } });
  expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
}

beforeEach(() => {
  getSpy.mockReset();
  getSpy.mockResolvedValue({ data: [], nextCursor: null });
});

afterEach(() => {
  cleanup();
});

describe('RobotsSelect', () => {
  function Host({ initial, onChange }: { initial: SeoPageRobotsToken | null; onChange: (v: SeoPageRobotsToken | null) => void }) {
    const [value, setValue] = useState(initial);
    return (
      <RobotsSelect
        value={value}
        source={value === null ? 'none' : 'set'}
        onChange={(next) => {
          setValue(next);
          onChange(next);
        }}
      />
    );
  }

  it('offers Not set and the four choices, and hands back the token', async () => {
    const onChange = vi.fn();
    withBundle(<Host initial={null} onChange={onChange} />);
    const select = screen.getByLabelText(tr('directives.robots.label'));
    const options = within(select).getAllByRole('option').map((option) => option.textContent);
    expect(options).toEqual([
      tr('directives.robots.choice.inherit'),
      tr('directives.robots.choice.indexFollow'),
      tr('directives.robots.choice.noindexFollow'),
      tr('directives.robots.choice.indexNofollow'),
      tr('directives.robots.choice.noindexNofollow'),
    ]);
    await userEvent.selectOptions(select, tr('directives.robots.choice.noindexFollow'));
    expect(onChange).toHaveBeenLastCalledWith('NOINDEX, FOLLOW');
    await userEvent.selectOptions(select, tr('directives.robots.choice.inherit'));
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it.each([
    ['en', enBundle],
    ['pl', plBundle],
  ] as const)('says each choice in plain words, with the token in brackets (%s)', (_language, bundle) => {
    for (const token of ['INDEX, FOLLOW', 'NOINDEX, FOLLOW', 'INDEX, NOFOLLOW', 'NOINDEX, NOFOLLOW']) {
      const key = {
        'INDEX, FOLLOW': 'directives.robots.choice.indexFollow',
        'NOINDEX, FOLLOW': 'directives.robots.choice.noindexFollow',
        'INDEX, NOFOLLOW': 'directives.robots.choice.indexNofollow',
        'NOINDEX, NOFOLLOW': 'directives.robots.choice.noindexNofollow',
      }[token]!;
      const label = tr(key, {}, bundle);
      expect(label.endsWith(` (${token})`)).toBe(true);
      // Words before the token, not the token restated.
      expect(label.slice(0, -` (${token})`.length).toUpperCase()).not.toBe(token);
    }
  });

  it('says where the value in force comes from', () => {
    withBundle(<RobotsSelect value={null} source="inherited_channel" onChange={() => undefined} />);
    expect(screen.getByText(tr('directives.source.inherited_channel'))).toBeTruthy();
  });

  it('has no axe violations, in Polish too', async () => {
    const { container } = withBundle(<RobotsSelect value="NOINDEX, FOLLOW" source="set" onChange={() => undefined} />, 'pl');
    expect(screen.getByLabelText(tr('directives.robots.label', {}, plBundle))).toBeTruthy();
    await expectNoAxeViolations(container);
  });
});

describe('a refusal of the save belongs to its field (review of PR-2)', () => {
  const MESSAGE = 'The server refused this value.';
  const describedByMessage = (control: HTMLElement) => {
    expect(control.getAttribute('aria-invalid')).toBe('true');
    const described = (control.getAttribute('aria-describedby') ?? '').split(' ').map((id) => document.getElementById(id)?.textContent ?? '');
    expect(described.some((text) => text.includes(MESSAGE))).toBe(true);
  };

  it('robots: the message describes the select', () => {
    withBundle(<RobotsSelect value={null} error={MESSAGE} onChange={() => undefined} />);
    describedByMessage(screen.getByLabelText(tr('directives.robots.label')));
  });

  it.each([
    ['Not set', null, 'directives.canonical.kind.label'],
    ['This page', 'self', 'directives.canonical.kind.label'],
    ['a path', '/en/c/x', 'directives.canonical.path.label'],
    ['a product', `product:${TARGET}`, 'directives.canonical.target.product'],
    ['a category', `category:${TARGET}`, 'directives.canonical.target.category'],
    ['a CMS page', `cms_page:${TARGET}`, 'directives.canonical.target.cms_page'],
  ])('canonical, %s: the message describes the control that holds the value', async (_kind, value, label) => {
    withBundle(<CanonicalTargetField page={PAGE} value={value} cmsPages error={MESSAGE} onChange={() => undefined} />);
    describedByMessage(await screen.findByLabelText(tr(label)));
    expect(screen.getAllByText(MESSAGE)).toHaveLength(1);
  });

  it('canonical, a CMS page that cannot be listed here: the message describes the kind', () => {
    withBundle(<CanonicalTargetField page={PAGE} value={`cms_page:${TARGET}`} cmsPages={false} error={MESSAGE} onChange={() => undefined} />);
    describedByMessage(screen.getByLabelText(tr('directives.canonical.kind.label')));
  });
});

describe('CanonicalTargetField', () => {
  function Host({
    initial,
    onChange,
    refusal,
    cmsPages = true,
  }: {
    initial: string | null;
    onChange: (v: string | null | undefined) => void;
    refusal?: string;
    cmsPages?: boolean;
  }) {
    const [value, setValue] = useState(initial);
    return (
      <CanonicalTargetField
        page={PAGE}
        value={value}
        cmsPages={cmsPages}
        {...(refusal !== undefined ? { refusal } : {})}
        onChange={(next) => {
          // `undefined` is "nothing chosen yet": the host keeps what it had.
          if (next !== undefined) setValue(next);
          onChange(next);
        }}
      />
    );
  }

  it('switches kind: this page, a path, Not set; says what a canonical page is', async () => {
    const onChange = vi.fn();
    withBundle(<Host initial={null} onChange={onChange} />);
    expect(screen.getByText(tr('directives.canonical.hint'))).toBeTruthy();
    const kind = screen.getByLabelText(tr('directives.canonical.kind.label'));
    await userEvent.selectOptions(kind, tr('directives.canonical.kind.self'));
    expect(onChange).toHaveBeenLastCalledWith('self');
    await userEvent.selectOptions(kind, tr('directives.canonical.kind.path'));
    const path = screen.getByLabelText(tr('directives.canonical.path.label'));
    // What a chosen page gains is said beside the pickers, never as a reproach beside a path.
    expect(screen.queryByText(tr('directives.canonical.target.hint'))).toBeNull();
    await userEvent.type(path, '/en/c/drills');
    expect(onChange).toHaveBeenLastCalledWith('/en/c/drills');
    await userEvent.selectOptions(kind, tr('directives.canonical.kind.inherit'));
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it('an identity kind with no page chosen, or an emptied path, is incomplete — never Not set (220 PR-2)', async () => {
    const onChange = vi.fn();
    withBundle(<Host initial={`product:${TARGET}`} onChange={onChange} />);
    const kind = screen.getByLabelText(tr('directives.canonical.kind.label'));
    await userEvent.selectOptions(kind, tr('directives.canonical.kind.category'));
    expect(onChange).toHaveBeenLastCalledWith(undefined);
    expect(onChange).not.toHaveBeenCalledWith(null);
    await userEvent.selectOptions(kind, tr('directives.canonical.kind.path'));
    expect(onChange).toHaveBeenLastCalledWith(undefined);
    const path = screen.getByLabelText(tr('directives.canonical.path.label'));
    await userEvent.type(path, '/x');
    expect(onChange).toHaveBeenLastCalledWith('/x');
    await userEvent.clear(path);
    expect(onChange).toHaveBeenLastCalledWith(undefined);
    expect(onChange).not.toHaveBeenCalledWith(null);
  });

  it("shows a path's problem inline, tied to the input", async () => {
    withBundle(<Host initial="/c/x?page=2" onChange={() => undefined} />);
    const path = screen.getByLabelText(tr('directives.canonical.path.label'));
    expect(path.getAttribute('aria-invalid')).toBe('true');
    const message = screen.getByText(tr('directives.problem.has_query'));
    expect(path.getAttribute('aria-describedby')).toContain(message.closest('[id]')?.id ?? 'missing');
  });

  it('says where the canonical in force comes from, as the robots select does', () => {
    withBundle(<CanonicalTargetField page={PAGE} value={null} source="inherited_channel" cmsPages onChange={() => undefined} />);
    expect(screen.getByText(tr('directives.source.inherited_channel'))).toBeTruthy();
  });

  it('opens a picker for an identity kind and shows the stored target as chosen', async () => {
    withBundle(<Host initial={`product:${TARGET}`} onChange={() => undefined} />);
    expect((screen.getByLabelText(tr('directives.canonical.kind.label')) as HTMLSelectElement).value).toBe('product');
    expect(screen.getByLabelText(tr('directives.canonical.target.product'))).toBeTruthy();
  });

  it('says beside a picker that a chosen page keeps working when its address changes', () => {
    withBundle(<Host initial={`product:${TARGET}`} onChange={() => undefined} />);
    expect(screen.getByText(tr('directives.canonical.target.hint'))).toBeTruthy();
  });

  it('names itself as target_self before a save, and shows a refusal the server answered', async () => {
    withBundle(<Host initial={`category:${PAGE.entityId}`} onChange={() => undefined} />);
    expect(screen.getByText(tr('directives.problem.target_self'))).toBeTruthy();
    cleanup();
    withBundle(<Host initial={`product:${TARGET}`} refusal="target_missing" onChange={() => undefined} />);
    expect(screen.getByText(tr('directives.problem.target_missing'))).toBeTruthy();
    cleanup();
    // An unknown reason (@extensible): refused, without a reason.
    withBundle(<Host initial={`product:${TARGET}`} refusal="target_somewhere_else" onChange={() => undefined} />);
    expect(screen.getByText(tr('directives.problem.unknown'))).toBeTruthy();
  });

  it('ties a refusal under This page or Not set to the kind select, never a loose paragraph', async () => {
    withBundle(<Host initial="self" refusal="target_missing" onChange={() => undefined} />);
    const kind = screen.getByLabelText(tr('directives.canonical.kind.label'));
    expect(kind.getAttribute('aria-invalid')).toBe('true');
    const message = screen.getByText(tr('directives.problem.target_missing'));
    expect(kind.getAttribute('aria-describedby')).toContain(message.closest('[id]')?.id ?? 'missing');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('offers CMS pages only where the host can list them, and says why a stored one cannot be changed', async () => {
    withBundle(<Host initial={null} cmsPages={false} onChange={() => undefined} />);
    const kinds = within(screen.getByLabelText(tr('directives.canonical.kind.label'))).getAllByRole('option').map((o) => o.textContent);
    expect(kinds).not.toContain(tr('directives.canonical.kind.cms_page'));
    cleanup();
    withBundle(<Host initial={`cms_page:${TARGET}`} cmsPages={false} onChange={() => undefined} />);
    expect(screen.getByText(tr('directives.canonical.cmsUnavailable'))).toBeTruthy();
    expect(screen.queryByLabelText(tr('directives.canonical.target.cms_page'))).toBeNull();
  });

  it('has no axe violations with a path and its problem', async () => {
    const { container } = withBundle(<Host initial="//evil.test/x" onChange={() => undefined} />);
    await expectNoAxeViolations(container);
  });
});

describe('DirectiveStatusList', () => {
  const channelLabel = (id: string) => (id === RETAIL ? 'Retail' : 'B2B');
  const status: SeoDirectiveStatus[] = [
    { channelId: RETAIL, languageCode: 'en-US', canonical: { state: 'active', path: '/en/p/drill', verified: true, target: { entityType: 'product', entityId: TARGET } }, excluded: true, isHome: false },
    { channelId: RETAIL, languageCode: 'pl-PL', canonical: { state: 'active', path: '/c/wiertarki', verified: false, target: null }, excluded: true, isHome: false },
    { channelId: B2B, languageCode: 'en-US', canonical: { state: 'inactive', reason: 'target_unavailable', target: { entityType: 'product', entityId: TARGET } }, excluded: false, isHome: false },
    { channelId: B2B, languageCode: 'pl-PL', canonical: { state: 'none' }, excluded: false, isHome: true },
  ];

  it('says per channel and language whether the override applies, and why not', () => {
    withBundle(<DirectiveStatusList status={status} channelLabel={channelLabel} />);
    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(4);
    expect(items[0]!.textContent).toContain('Retail');
    expect(items[0]!.textContent).toContain(tr('directives.status.active', { path: '/en/p/drill' }));
    expect(items[0]!.textContent).toContain(tr('directives.status.excluded'));
    expect(items[1]!.textContent).toContain(tr('directives.status.activeUnverified', { path: '/c/wiertarki' }));
    expect(items[2]!.textContent).toContain(
      tr('directives.status.inactiveReason', { reason: tr('directives.reason.target_unavailable') }),
    );
    expect(items[3]!.textContent).toContain(tr('directives.status.home'));
  });

  it('shows an active override as not applying while the page itself is kept out of search', () => {
    withBundle(<DirectiveStatusList status={[{ ...status[0]!, pageNoindex: true }, { ...status[2]!, pageNoindex: true }]} channelLabel={channelLabel} />);
    const items = screen.getAllByRole('listitem');
    expect(items[0]!.textContent).toContain(tr('directives.status.inactiveReason', { reason: tr('directives.status.pageNoindex') }));
    expect(items[0]!.textContent).not.toContain('/en/p/drill');
    // An override that is not active keeps its own reason.
    expect(items[1]!.textContent).toContain(tr('directives.reason.target_unavailable'));
  });

  it('says that it shows the saved settings while a change is staged, also with nothing to list', () => {
    const { unmount } = withBundle(<DirectiveStatusList status={status} channelLabel={channelLabel} />);
    expect(screen.queryByText(tr('directives.status.unsaved'))).toBeNull();
    unmount();
    withBundle(<DirectiveStatusList status={status} channelLabel={channelLabel} unsaved />);
    expect(screen.getByText(tr('directives.status.unsaved'))).toBeTruthy();
    cleanup();
    withBundle(<DirectiveStatusList status={[]} channelLabel={channelLabel} unsaved />);
    expect(screen.getByText(tr('directives.status.unsaved'))).toBeTruthy();
  });

  it('shows an unknown reason as not active, without a reason (@extensible)', () => {
    const unknown = [{ ...status[2]!, canonical: { state: 'inactive', reason: 'target_elsewhere', target: null } }] as unknown as SeoDirectiveStatus[];
    withBundle(<DirectiveStatusList status={unknown} channelLabel={channelLabel} />);
    expect(screen.getByRole('listitem').textContent).toContain(tr('directives.status.inactive'));
  });

  it('is named by the host heading it is given, not by a second copy of its text', () => {
    withBundle(
      <>
        <h3 id="status-heading">{tr('directives.status.title')}</h3>
        <DirectiveStatusList status={status} channelLabel={channelLabel} labelledBy="status-heading" />
      </>,
    );
    const region = screen.getByRole('region', { name: tr('directives.status.title') });
    expect(region.getAttribute('aria-labelledby')).toBe('status-heading');
    expect(region.hasAttribute('aria-label')).toBe(false);
  });

  it('says so when no channel shows the page in this language', () => {
    withBundle(<DirectiveStatusList status={[]} channelLabel={channelLabel} />);
    expect(screen.getByText(tr('directives.status.empty'))).toBeTruthy();
  });

  it('names the page a path resolves to, active or not, by its name where the host has one (T029, FR-007)', () => {
    const targetLabel = (target: { entityType: string; entityId: string }) => (target.entityId === TARGET ? 'Drill 1-pack' : undefined);
    withBundle(<DirectiveStatusList status={status} channelLabel={channelLabel} canonicalIsPath targetLabel={targetLabel} />);
    const items = screen.getAllByRole('listitem');
    const named = tr('directives.status.resolvesTo', { type: tr('entityType.product'), name: 'Drill 1-pack' });
    expect(items[0]!.textContent).toContain(tr('directives.status.active', { path: '/en/p/drill' }));
    expect(items[0]!.textContent).toContain(named);
    // Unverified: no page holds the path there, so nothing is named.
    expect(items[1]!.textContent).not.toContain(tr('entityType.product'));
    expect(items[2]!.textContent).toContain(named);
  });

  it('names the type alone without a name, and nothing for an identity override', () => {
    const { unmount } = withBundle(<DirectiveStatusList status={status} channelLabel={channelLabel} canonicalIsPath />);
    expect(screen.getAllByRole('listitem')[0]!.textContent).toContain(tr('directives.status.resolvesToType', { type: tr('entityType.product') }));
    unmount();
    withBundle(<DirectiveStatusList status={status} channelLabel={channelLabel} targetLabel={() => 'Drill 1-pack'} />);
    expect(screen.getAllByRole('listitem')[0]!.textContent).not.toContain('Drill 1-pack');
  });

  it('has no axe violations, in Polish too', async () => {
    const { container } = withBundle(<DirectiveStatusList status={status} channelLabel={channelLabel} canonicalIsPath targetLabel={() => 'Wiertarka'} />, 'pl');
    expect(screen.getAllByText(tr('directives.status.resolvesTo', { type: tr('entityType.product', {}, plBundle), name: 'Wiertarka' }, plBundle)).length).toBe(2);
    expect(screen.getAllByText(tr('directives.status.excluded', {}, plBundle)).length).toBe(2);
    await expectNoAxeViolations(container);
  });
});

describe('NoindexCanonicalWarning', () => {
  it('warns that a canonical page has no effect while the page is noindex', () => {
    withBundle(<NoindexCanonicalWarning robots="NOINDEX, FOLLOW" canonical={`product:${TARGET}`} />);
    expect(screen.getByText(tr('directives.warning.noindexCanonical'))).toBeTruthy();
  });

  it('is silent otherwise, and keeps its live region mounted', () => {
    const { container } = withBundle(<NoindexCanonicalWarning robots="INDEX, NOFOLLOW" canonical={`product:${TARGET}`} />);
    expect(screen.queryByText(tr('directives.warning.noindexCanonical'))).toBeNull();
    expect(container.querySelector('[role="status"]')).not.toBeNull();
  });

  it('has no axe violations', async () => {
    const { container } = withBundle(<NoindexCanonicalWarning robots="NOINDEX, NOFOLLOW" canonical="/en/c/x" />);
    await expectNoAxeViolations(container);
  });
});
