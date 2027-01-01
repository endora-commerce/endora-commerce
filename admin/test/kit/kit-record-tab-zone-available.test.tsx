import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { act, cleanup, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import {
  recordTabComponent,
  type AdminContributions,
  type RecordTabAvailability,
  type RecordTabCounter,
} from '@endora-commerce/admin-kit/contributions';
import { useRecordTabZone } from '@endora-commerce/admin-kit/zones';
import { renderWithI18n } from '../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../helpers/render-with-session';

/**
 * RT16 — a record tab's `available` probe (`specs/197-universal-record-tabs/contracts/record-tab-hosts.md`,
 * `specs/209-quote-led-crm/contracts/admin-surfaces.md` §2 and §4). The tab is drawn only after the
 * probe answers `true` for these props; pending, `false` or a rejection leave it out of the strip,
 * no count is read before `true`, and a `?tab=` naming it renders no panel (the host falls back to
 * its default tab). The probe is imported only for a tab that passed every gate.
 */

const QUOTE = '00000000-0000-4000-8000-00000000c001';
const NEXT_QUOTE = '00000000-0000-4000-8000-00000000c002';

function Panel({ quoteRequestId }: { quoteRequestId: string }): ReactNode {
  return <p>{`panel for ${quoteRequestId}`}</p>;
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(reason: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function probe(answer: (props: { quoteRequestId: string }) => Promise<boolean>, options: { whenSetting?: boolean } = {}) {
  const availability = vi.fn((props: { quoteRequestId: string }) => answer(props));
  const availableModule = vi.fn(() =>
    Promise.resolve({ default: availability as unknown as RecordTabAvailability<'quote_request.detail.tabs'> }),
  );
  const counter = vi.fn(() => Promise.resolve(4));
  const countModule = vi.fn(() =>
    Promise.resolve({ default: counter as unknown as RecordTabCounter<'quote_request.detail.tabs'> }),
  );
  const panel = vi.fn(() => Promise.resolve({ default: Panel }));
  const contribution = recordTabComponent('quote_request.detail.tabs', panel, {
    tab: { id: 'crm.events', labelKey: 'tab.label', countLabelKey: 'tab.countLabel' },
    available: availableModule,
    count: countModule,
    weight: 10,
    ...(options.whenSetting === undefined
      ? {}
      : { whenSetting: { code: 'crm.quote_led_mode', equals: options.whenSetting } }),
  });
  return { availability, availableModule, counter, countModule, panel, contribution };
}

function Host({
  quoteRequestId,
  active,
  ready,
}: {
  quoteRequestId: string;
  active: string;
  ready?: boolean;
}): ReactNode {
  const zone = useRecordTabZone(
    'quote_request.detail.tabs',
    { quoteRequestId },
    ready === undefined ? {} : { ready },
  );
  return (
    <>
      <ul aria-label="strip">
        {zone.tabs.map((tab) => (
          <li key={tab.id} data-count={String(tab.count)}>
            {tab.id}
          </li>
        ))}
      </ul>
      <div data-testid="panel">{zone.renderPanel(active)}</div>
    </>
  );
}

const BUNDLE = { crm: { 'tab.label': 'Events', 'tab.countLabel': '{label}, items: {count}' } };

function render(
  contributions: AdminContributions,
  options: {
    quoteRequestId?: string;
    active?: string;
    surfaceFlags?: Record<string, boolean>;
    present?: string[];
    ready?: boolean;
  } = {},
) {
  const tree = (quoteRequestId: string, ready: boolean | undefined): ReactNode =>
    withSession(
      <Host
        quoteRequestId={quoteRequestId}
        active={options.active ?? 'crm.events'}
        {...(ready === undefined ? {} : { ready })}
      />,
      {
        session: adminSession({ permissions: ['*'] }),
        presence: modulePresence({
          present: options.present ?? ['crm'],
          ...(options.surfaceFlags === undefined ? {} : { surfaceFlags: options.surfaceFlags }),
        }),
        contributions: [{ moduleId: 'crm', contributions }],
      },
    );
  let ready = options.ready;
  const result = renderWithI18n(<>{tree(options.quoteRequestId ?? QUOTE, ready)}</>, BUNDLE);
  return {
    rerender: (quoteRequestId: string, nextReady?: boolean) => {
      if (nextReady !== undefined) ready = nextReady;
      result.rerender(<>{tree(quoteRequestId, ready)}</>);
    },
  };
}

const strip = (): string[] =>
  within(screen.getByRole('list', { name: 'strip' }))
    .queryAllByRole('listitem')
    .map((item) => `${item.textContent ?? ''}:${item.getAttribute('data-count') ?? ''}`);

async function settle(): Promise<void> {
  await act(async () => {
    for (let round = 0; round < 6; round += 1) await Promise.resolve();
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

describe('useRecordTabZone — available (RT16)', () => {
  it('draws the tab, then its count, only after the probe answers true', async () => {
    const answer = deferred<boolean>();
    const subject = probe(() => answer.promise);
    render({ zones: [subject.contribution] });
    await settle();
    // Pending: not drawn, no count read, no panel for `?tab=crm.events`.
    expect(strip()).toEqual([]);
    expect(subject.countModule).not.toHaveBeenCalled();
    expect(screen.getByTestId('panel').textContent).toBe('');
    await act(async () => answer.resolve(true));
    await settle();
    expect(strip()).toEqual(['crm.events:4']);
    expect(subject.availability).toHaveBeenCalledWith({ quoteRequestId: QUOTE }, expect.any(AbortSignal));
    expect(await screen.findByText(`panel for ${QUOTE}`)).toBeTruthy();
  });

  it('does not draw a tab whose probe answers false, and reads no count', async () => {
    const subject = probe(() => Promise.resolve(false));
    render({ zones: [subject.contribution] });
    await settle();
    expect(strip()).toEqual([]);
    expect(subject.countModule).not.toHaveBeenCalled();
    expect(subject.panel).not.toHaveBeenCalled();
    expect(screen.getByTestId('panel').textContent).toBe('');
  });

  it('does not draw a tab whose probe rejects, shows no error, and warns in development', async () => {
    const subject = probe(() => Promise.reject(new Error('pairing unavailable')));
    render({ zones: [subject.contribution] });
    await settle();
    expect(strip()).toEqual([]);
    expect(subject.countModule).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("'crm.events'"), expect.any(Error));
  });

  it('asks once per props value and again for a new record', async () => {
    const subject = probe((props) => Promise.resolve(props.quoteRequestId === QUOTE));
    const view = render({ zones: [subject.contribution] });
    await settle();
    expect(strip()).toEqual(['crm.events:4']);
    view.rerender(QUOTE);
    await settle();
    expect(subject.availability).toHaveBeenCalledTimes(1);
    view.rerender(NEXT_QUOTE);
    await settle();
    expect(subject.availability).toHaveBeenCalledTimes(2);
    expect(strip()).toEqual([]);
  });

  it('defers the availability probe until ready is true, then asks once', async () => {
    const subject = probe(() => Promise.resolve(true));
    const view = render({ zones: [subject.contribution] }, { ready: false });
    await settle();
    expect(strip()).toEqual([]);
    expect(subject.availableModule).not.toHaveBeenCalled();
    expect(subject.countModule).not.toHaveBeenCalled();
    view.rerender(QUOTE, true);
    await settle();
    expect(strip()).toEqual(['crm.events:4']);
    expect(subject.availableModule).toHaveBeenCalledTimes(1);
    expect(subject.availability).toHaveBeenCalledTimes(1);
    expect(subject.countModule).toHaveBeenCalledTimes(1);
  });

  it('never imports the probe of a tab hidden by whenSetting or presence', async () => {
    const conditioned = probe(() => Promise.resolve(true), { whenSetting: true });
    render({ zones: [conditioned.contribution] }, { surfaceFlags: { 'crm.quote_led_mode': false } });
    await settle();
    expect(strip()).toEqual([]);
    expect(conditioned.availableModule).not.toHaveBeenCalled();
    cleanup();

    const missingFlag = probe(() => Promise.resolve(true), { whenSetting: true });
    render({ zones: [missingFlag.contribution] });
    await settle();
    expect(missingFlag.availableModule).not.toHaveBeenCalled();
    cleanup();

    const absent = probe(() => Promise.resolve(true));
    render({ zones: [absent.contribution] }, { present: [] });
    await settle();
    expect(absent.availableModule).not.toHaveBeenCalled();
    cleanup();

    const shown = probe(() => Promise.resolve(true), { whenSetting: true });
    render({ zones: [shown.contribution] }, { surfaceFlags: { 'crm.quote_led_mode': true } });
    await settle();
    expect(strip()).toEqual(['crm.events:4']);
  });
});
