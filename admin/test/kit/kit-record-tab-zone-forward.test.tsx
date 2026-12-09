import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { act, cleanup, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import {
  recordTabComponent,
  recordTabForward,
  type AdminContributions,
  type RecordTabCounter,
  type RecordTabForwardResolver,
} from '@endora-commerce/admin-kit/contributions';
import { useRecordTabZone } from '@endora-commerce/admin-kit/zones';
import { renderWithI18n } from '../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../helpers/render-with-session';

/**
 * RT17 — `recordTabForward` (`specs/197-universal-record-tabs/contracts/record-tab-hosts.md`,
 * `specs/203-quote-led-crm/contracts/admin-surfaces.md` §3 and §4). A forward contributed to the
 * quote's strip draws the visible tabs of `opportunity.detail.tabs`, with the props its resolver
 * derived: each forwarded tab is judged by its own presence, permission, `whenSetting` and
 * `match`, rendered and counted with those props, and carries its own module. The forward's own
 * gates apply first; `null` draws nothing; a forwarded tab never displaces a direct one; a forward
 * of a forward is ignored.
 */

const QUOTE = '00000000-0000-4000-8000-00000000c001';
const OPPORTUNITY = '00000000-0000-4000-8000-00000000a001';
const MODE = 'crm.quote_led_mode';

function OpportunityPanel({ opportunityId }: { opportunityId: string }): ReactNode {
  return <p>{`opportunity panel for ${opportunityId}`}</p>;
}

function QuotePanel({ quoteRequestId }: { quoteRequestId: string }): ReactNode {
  return <p>{`quote panel for ${quoteRequestId}`}</p>;
}

function opportunityTab(
  id: string,
  options: { requiredPermission?: string; whenSetting?: boolean; match?: Record<string, string>; weight?: number } = {},
) {
  const counter = vi.fn((props: { opportunityId: string }) => Promise.resolve(props.opportunityId === OPPORTUNITY ? 2 : 0));
  const count = vi.fn(() =>
    Promise.resolve({ default: counter as unknown as RecordTabCounter<'opportunity.detail.tabs'> }),
  );
  const panel = vi.fn(() => Promise.resolve({ default: OpportunityPanel }));
  return {
    counter,
    panel,
    contribution: recordTabComponent('opportunity.detail.tabs', panel, {
      tab: { id, labelKey: 'tab.label' },
      count,
      weight: options.weight ?? 100,
      ...(options.requiredPermission === undefined ? {} : { requiredPermission: options.requiredPermission }),
      ...(options.whenSetting === undefined ? {} : { whenSetting: { code: MODE, equals: options.whenSetting } }),
      ...(options.match === undefined ? {} : { match: options.match }),
    }),
  };
}

function forward(
  answer: (props: { quoteRequestId: string }) => Promise<{ opportunityId: string } | null>,
  options: { requiredPermission?: string; whenSetting?: boolean } = {},
) {
  const resolver = vi.fn((props: { quoteRequestId: string }) => answer(props));
  const resolve = vi.fn(() =>
    Promise.resolve({
      default: resolver as unknown as RecordTabForwardResolver<'quote_request.detail.tabs', 'opportunity.detail.tabs'>,
    }),
  );
  return {
    resolver,
    resolve,
    contribution: recordTabForward('quote_request.detail.tabs', {
      from: 'opportunity.detail.tabs',
      resolve,
      weight: 60,
      ...(options.requiredPermission === undefined ? {} : { requiredPermission: options.requiredPermission }),
      ...(options.whenSetting === undefined ? {} : { whenSetting: { code: MODE, equals: options.whenSetting } }),
    }),
  };
}

function Host({ active }: { active: string }): ReactNode {
  const zone = useRecordTabZone('quote_request.detail.tabs', { quoteRequestId: QUOTE });
  return (
    <>
      <ul aria-label="strip">
        {zone.tabs.map((tab) => (
          <li key={tab.id} data-module={tab.module} data-count={String(tab.count)}>
            {tab.id}
          </li>
        ))}
      </ul>
      <div data-testid="panel">{zone.renderPanel(active)}</div>
    </>
  );
}

const BUNDLE = {
  crm: { 'tab.label': 'Crm tab' },
  tasks: { 'tab.label': 'Tasks' },
  projects: { 'tab.label': 'Projects' },
};

function render(
  entries: readonly { moduleId: string; contributions: AdminContributions }[],
  options: { active?: string; present?: string[]; permissions?: string[]; surfaceFlags?: Record<string, boolean> } = {},
): void {
  renderWithI18n(
    withSession(<Host active={options.active ?? 'none'} />, {
      session: adminSession({ permissions: options.permissions ?? ['*'] }),
      presence: modulePresence({
        present: options.present ?? ['crm', 'tasks', 'projects'],
        surfaceFlags: options.surfaceFlags ?? { [MODE]: true },
      }),
      contributions: entries,
    }),
    BUNDLE,
  );
}

const strip = (): string[] =>
  within(screen.getByRole('list', { name: 'strip' }))
    .queryAllByRole('listitem')
    .map((item) => `${item.textContent ?? ''}|${item.getAttribute('data-module') ?? ''}|${item.getAttribute('data-count') ?? ''}`);

async function settle(): Promise<void> {
  await act(async () => {
    for (let round = 0; round < 8; round += 1) await Promise.resolve();
  });
}

let warn: MockInstance<typeof console.warn>;
beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  warn.mockRestore();
});

const resolved = () => Promise.resolve({ opportunityId: OPPORTUNITY });

describe('useRecordTabZone — forward (RT17)', () => {
  it('draws the source zone’s visible tabs after its own, counted and rendered with the resolved props', async () => {
    const direct = recordTabComponent('quote_request.detail.tabs', () => Promise.resolve({ default: QuotePanel }), {
      tab: { id: 'crm.events', labelKey: 'tab.label' },
      weight: 10,
    });
    const tasks = opportunityTab('tasks');
    const fwd = forward(resolved);
    render(
      [
        { moduleId: 'crm', contributions: { zones: [direct, fwd.contribution] } },
        { moduleId: 'tasks', contributions: { zones: [tasks.contribution] } },
      ],
      { active: 'tasks' },
    );
    await settle();
    expect(strip()).toEqual(['crm.events|crm|null', 'tasks|tasks|2']);
    expect(fwd.resolver).toHaveBeenCalledWith({ quoteRequestId: QUOTE }, expect.any(AbortSignal));
    expect(tasks.counter).toHaveBeenCalledWith({ opportunityId: OPPORTUNITY }, expect.any(AbortSignal));
    const panel = await screen.findByText(`opportunity panel for ${OPPORTUNITY}`);
    // The forwarded panel carries its own module, not the forwarder's.
    expect(panel.closest('[data-module]')?.getAttribute('data-module')).toBe('tasks');
  });

  it('draws nothing when the resolver answers null, and nothing when it rejects', async () => {
    const tasks = opportunityTab('tasks');
    render([
      { moduleId: 'crm', contributions: { zones: [forward(() => Promise.resolve(null)).contribution] } },
      { moduleId: 'tasks', contributions: { zones: [tasks.contribution] } },
    ]);
    await settle();
    expect(strip()).toEqual([]);
    expect(tasks.counter).not.toHaveBeenCalled();
    cleanup();

    render([
      { moduleId: 'crm', contributions: { zones: [forward(() => Promise.reject(new Error('no pairing'))).contribution] } },
      { moduleId: 'tasks', contributions: { zones: [tasks.contribution] } },
    ]);
    await settle();
    expect(strip()).toEqual([]);
  });

  it('drops a forwarded tab whose id the host reserves or a direct tab already took', async () => {
    const direct = recordTabComponent('quote_request.detail.tabs', () => Promise.resolve({ default: QuotePanel }), {
      tab: { id: 'tasks', labelKey: 'tab.label' },
      weight: 200,
    });
    const reserved = opportunityTab('history');
    const duplicate = opportunityTab('tasks', { weight: 1 });
    render(
      [
        { moduleId: 'crm', contributions: { zones: [forward(resolved).contribution, reserved.contribution] } },
        { moduleId: 'projects', contributions: { zones: [direct] } },
        { moduleId: 'tasks', contributions: { zones: [duplicate.contribution] } },
      ],
      { active: 'tasks' },
    );
    await settle();
    // The direct `tasks` tab keeps its place and its panel; the forwarded ones are not drawn.
    expect(strip()).toEqual(['tasks|projects|null']);
    expect(await screen.findByText(`quote panel for ${QUOTE}`)).toBeTruthy();
  });

  it('applies the forward’s own gates first: module off, permission missing, whenSetting false or missing', async () => {
    const cases: { present?: string[]; permissions?: string[]; surfaceFlags?: Record<string, boolean> }[] = [
      { present: ['tasks'] },
      { permissions: ['tasks:read'] },
      { surfaceFlags: { [MODE]: false } },
      { surfaceFlags: {} },
    ];
    for (const options of cases) {
      const fwd = forward(resolved, { requiredPermission: 'crm:read', whenSetting: true });
      const tasks = opportunityTab('tasks');
      render(
        [
          { moduleId: 'crm', contributions: { zones: [fwd.contribution] } },
          { moduleId: 'tasks', contributions: { zones: [tasks.contribution] } },
        ],
        options,
      );
      await settle();
      expect(strip()).toEqual([]);
      expect(fwd.resolve).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it('judges each forwarded tab by its own presence, permission, whenSetting and match', async () => {
    const off = opportunityTab('off');
    const refused = opportunityTab('refused', { requiredPermission: 'projects:read' });
    const outOfMode = opportunityTab('out-of-mode', { whenSetting: false });
    const otherRecord = opportunityTab('other-record', { match: { opportunityId: 'someone-else' } });
    const thisRecord = opportunityTab('this-record', { match: { opportunityId: OPPORTUNITY } });
    render(
      [
        { moduleId: 'crm', contributions: { zones: [forward(resolved).contribution] } },
        { moduleId: 'gamma', contributions: { zones: [off.contribution] } },
        { moduleId: 'projects', contributions: { zones: [refused.contribution] } },
        { moduleId: 'tasks', contributions: { zones: [outOfMode.contribution, otherRecord.contribution, thisRecord.contribution] } },
      ],
      { present: ['crm', 'tasks', 'projects'], permissions: ['tasks:read'] },
    );
    await settle();
    expect(strip()).toEqual(['this-record|tasks|2']);
  });

  it('ignores a forward of a forward: one level only', async () => {
    const fromQuote = recordTabForward('opportunity.detail.tabs', {
      from: 'quote_request.detail.tabs',
      resolve: () =>
        Promise.resolve({
          default: (() => Promise.resolve({ quoteRequestId: QUOTE })) as RecordTabForwardResolver<
            'opportunity.detail.tabs',
            'quote_request.detail.tabs'
          >,
        }),
    });
    const tasks = opportunityTab('tasks');
    render([
      { moduleId: 'crm', contributions: { zones: [forward(resolved).contribution, fromQuote] } },
      { moduleId: 'tasks', contributions: { zones: [tasks.contribution] } },
    ]);
    await settle();
    expect(strip()).toEqual(['tasks|tasks|2']);
  });

  it('reads each probe and count once: a later answer for another tab neither restarts nor blanks it', async () => {
    const probeAnswer = vi.fn(() => Promise.resolve(true));
    const directCounter = vi.fn(() => Promise.resolve(5));
    const direct = recordTabComponent('quote_request.detail.tabs', () => Promise.resolve({ default: QuotePanel }), {
      tab: { id: 'crm.events', labelKey: 'tab.label' },
      weight: 10,
      available: () => Promise.resolve({ default: probeAnswer }),
      count: () => Promise.resolve({ default: directCounter }),
    });
    let release!: (value: { opportunityId: string }) => void;
    const late = new Promise<{ opportunityId: string }>((resolve) => {
      release = resolve;
    });
    const tasks = opportunityTab('tasks');
    render([
      { moduleId: 'crm', contributions: { zones: [direct, forward(() => late).contribution] } },
      { moduleId: 'tasks', contributions: { zones: [tasks.contribution] } },
    ]);
    await settle();
    expect(strip()).toEqual(['crm.events|crm|5']);
    await act(async () => release({ opportunityId: OPPORTUNITY }));
    // The direct tab's count stays shown while the forwarded tab arrives and is counted.
    expect(strip()[0]).toBe('crm.events|crm|5');
    await settle();
    expect(strip()).toEqual(['crm.events|crm|5', 'tasks|tasks|2']);
    expect(probeAnswer).toHaveBeenCalledTimes(1);
    expect(directCounter).toHaveBeenCalledTimes(1);
    expect(tasks.counter).toHaveBeenCalledTimes(1);
  });
});
