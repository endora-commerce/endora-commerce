import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import type { AdminZoneContribution, AdminZoneProps, EditorSaveSessionHandle } from '@endora-commerce/contracts';
import { recordTabComponent, type AdminContributions } from '@endora-commerce/admin-kit/contributions';
import {
  SaveSessionProvider,
  useSaveParticipant,
  useSaveSession,
  type SaveParticipantHandlers,
} from '@endora-commerce/admin-kit/lib';
import { AdminZone, useRecordTabZone } from '@endora-commerce/admin-kit/zones';
import { RecordTabs, type TabItem } from '@endora-commerce/admin-kit/ui';
import { renderWithI18n } from '../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../helpers/render-with-session';

/**
 * Layer 2a of a record-tab zone — a contributed tab that joins the host's one
 * Save (`specs/197-universal-record-tabs/contracts/record-tab-participation.md`
 * P2; FR-030 – FR-033, FR-035; research R5, R6, R10).
 *
 * - `renderPanel(id)` puts the tab id in the contribution context, so a
 *   participant registered inside the panel records the tab it lives on, and
 *   `useSaveSession().tabOf(partId)` returns it — `null` for a host-owned part
 *   and for one rendered by a stack zone;
 * - each contributed tab's `unsaved` is the kit's `core` string while a
 *   counted participant of that tab is dirty, and only then;
 * - the `panelKey` option keys the panel, so the host's reload key remounts it.
 *
 * No record-tab zone carries a session in contracts until a session host
 * adopts 2a (WP-12), and the kit's behaviour is the same for every zone: the
 * cases use `opportunity.detail.tabs` and hand it a session handle beside its
 * own props, which is the shape a 2a host's props have.
 */

const OPPORTUNITY = '00000000-0000-4000-8000-00000000b001';

interface NotesDraft {
  readonly text: string;
}

const LOADED: NotesDraft = { text: '' };

/** Per-case knobs of the test-only panel; reset after each case. */
const knobs: { writable: boolean; mounts: number } = { writable: true, mounts: 0 };

const handlers: SaveParticipantHandlers<NotesDraft> = {
  changeCount: (draft, baseline) => (draft.text === baseline.text ? 0 : 1),
  validate: vi.fn(async () => ({ fields: {} })),
  save: vi.fn(async (draft: NotesDraft) => draft),
};

afterEach(() => {
  cleanup();
  knobs.writable = true;
  knobs.mounts = 0;
  vi.clearAllMocks();
});

type SessionTabProps = AdminZoneProps<'opportunity.detail.tabs'> & { readonly saveSession: EditorSaveSessionHandle };

/** The contributed panel: one participant, its draft the only home of the value (FR-033). */
function NotesPanel(props: AdminZoneProps<'opportunity.detail.tabs'>): ReactNode {
  useEffect(() => {
    knobs.mounts += 1;
  }, []);
  // The handle a 2a host's zone props carry; see the file's doc block.
  const { saveSession } = props as SessionTabProps;
  const participant = useSaveParticipant(
    saveSession,
    { key: 'notes', label: 'Notes', writable: knobs.writable, loaded: LOADED },
    handlers,
  );
  return (
    <label>
      Contributed notes
      <input
        value={participant.draft?.text ?? ''}
        onChange={(event) => participant.setDraft({ text: event.target.value })}
      />
    </label>
  );
}

/** A second contributed tab that never stages anything — a layer-1 tab beside a 2a one. */
function PlainPanel(): ReactNode {
  return <p>plain panel</p>;
}

function contributions(): readonly { moduleId: string; contributions: AdminContributions }[] {
  const notes = recordTabComponent('opportunity.detail.tabs', () => Promise.resolve({ default: NotesPanel }), {
    tab: { id: 'alpha.notes', labelKey: 'tab.label' },
    weight: 0,
  });
  const plain = recordTabComponent('opportunity.detail.tabs', () => Promise.resolve({ default: PlainPanel }), {
    tab: { id: 'beta.plain', labelKey: 'tab.label' },
    weight: 1,
  });
  return [
    { moduleId: 'alpha', contributions: { zones: [notes] } },
    { moduleId: 'beta', contributions: { zones: [plain] } },
    { moduleId: 'gamma', contributions: { zones: [STACK_CONTRIBUTION] } },
  ];
}

/** A stack-zone participant: the session knows its zone, and it lives on no contributed tab. */
function StackPanel(props: AdminZoneProps<'product.editor.pricing.before'>): ReactNode {
  const participant = useSaveParticipant(
    props.saveSession,
    { key: 'prices', label: 'Prices', writable: true, loaded: LOADED },
    handlers,
  );
  return (
    <label>
      Stack prices
      <input
        value={participant.draft?.text ?? ''}
        onChange={(event) => participant.setDraft({ text: event.target.value })}
      />
    </label>
  );
}

const STACK_CONTRIBUTION: AdminZoneContribution = {
  zone: 'product.editor.pricing.before',
  weight: 0,
  component: () => Promise.resolve({ default: StackPanel }),
};

/** A host-owned section: a participant under the provider's `hostModule`. */
function HostSection(): ReactElement {
  const participant = useSaveParticipant(
    useSaveSession().handle,
    { key: 'facts', label: 'Facts', writable: true, loaded: LOADED },
    handlers,
  );
  return (
    <label>
      Host facts
      <input
        value={participant.draft?.text ?? ''}
        onChange={(event) => participant.setDraft({ text: event.target.value })}
      />
    </label>
  );
}

/** The test-only 2a host: its own Overview tab, the contributed run, one Save, a reload key. */
function Host(): ReactElement {
  const session = useSaveSession();
  const [active, setActive] = useState('overview');
  const [reloadKey, setReloadKey] = useState(0);
  const props: SessionTabProps = { opportunityId: OPPORTUNITY, saveSession: session.handle };
  const contributed = useRecordTabZone('opportunity.detail.tabs', props, { panelKey: reloadKey });
  const items: TabItem[] = [
    { value: 'overview', label: 'Overview' },
    ...contributed.tabs.map((tab) => ({ value: tab.id, label: tab.label, module: tab.module, unsaved: tab.unsaved })),
  ];
  return (
    <div>
      <output data-testid="count">{session.dirtyCount}</output>
      <output data-testid="tab-of-notes">{String(session.tabOf('alpha:notes'))}</output>
      <output data-testid="tab-of-prices">{String(session.tabOf('gamma:prices'))}</output>
      <output data-testid="tab-of-facts">{String(session.tabOf('crm:facts'))}</output>
      <output data-testid="tab-of-unknown">{String(session.tabOf('nobody:nothing'))}</output>
      <button type="button" onClick={() => void session.run(null)}>
        Save
      </button>
      <button type="button" onClick={() => session.discardAll()}>
        Discard
      </button>
      <button type="button" onClick={() => setReloadKey((key) => key + 1)}>
        Reload
      </button>
      <RecordTabs items={items} value={active} onValueChange={setActive} idBase="opp" aria-label="Sections">
        {active === 'overview' ? (
          <>
            <HostSection />
            <AdminZone name="product.editor.pricing.before" props={{ productId: 'p-1', saveSession: session.handle }} />
          </>
        ) : (
          contributed.renderPanel(active)
        )}
      </RecordTabs>
    </div>
  );
}

const BUNDLE = {
  core: {
    'recordTabs.unsaved': 'unsaved changes',
    'saveSession.notice.moduleOff': 'moduleOff:{label}',
    'saveSession.notice.crashed': 'crashed:{label}',
    'saveSession.error.moduleOff': 'switched off',
  },
  alpha: { 'tab.label': 'Alpha' },
  beta: { 'tab.label': 'Beta' },
};

/** `_i18n`'s shipped `core` words, read off disk: a hand-written bundle cannot prove they exist. */
function shippedCore(language: 'en' | 'pl'): Record<string, string> {
  return JSON.parse(
    readFileSync(resolve(process.cwd(), `../packages/modules/_i18n/i18n/${language}.json`), 'utf8'),
  ) as Record<string, string>;
}

function renderHost(language: 'en' | 'pl' = 'en', shipped = false): void {
  renderWithI18n(
    withSession(
      <SaveSessionProvider resetKey={OPPORTUNITY} hostModule="crm">
        <Host />
      </SaveSessionProvider>,
      {
        session: adminSession({ permissions: ['*'] }),
        presence: modulePresence({ present: ['alpha', 'beta', 'gamma'] }),
        contributions: contributions(),
      },
    ),
    shipped ? { ...BUNDLE, core: shippedCore(language) } : BUNDLE,
    { language },
  );
}

function tab(name: RegExp): HTMLElement {
  return screen.getByRole('tab', { name });
}

async function openNotes(): Promise<HTMLInputElement> {
  fireEvent.click(tab(/^Alpha/));
  return (await screen.findByLabelText('Contributed notes')) as HTMLInputElement;
}

function output(id: string): string {
  return screen.getByTestId(id).textContent ?? '';
}

describe('useRecordTabZone — the tab a participant lives on (P2, FR-031)', () => {
  it('records the contributed tab on a participant registered inside renderPanel, and tabOf returns it', async () => {
    renderHost();
    fireEvent.change(await openNotes(), { target: { value: 'call back' } });
    await waitFor(() => expect(output('tab-of-notes')).toBe('alpha.notes'));
    expect(output('count')).toBe('1');
  });

  it('returns null for a host-owned part, a stack-zone part and an unknown id', async () => {
    renderHost();
    fireEvent.change(screen.getByLabelText('Host facts'), { target: { value: 'host edit' } });
    fireEvent.change(await screen.findByLabelText('Stack prices'), { target: { value: '12' } });
    await waitFor(() => expect(output('count')).toBe('2'));
    expect(output('tab-of-facts')).toBe('null');
    expect(output('tab-of-prices')).toBe('null');
    expect(output('tab-of-unknown')).toBe('null');
  });

  it('keeps the tab of a dirty participant after its panel unmounts on a tab switch', async () => {
    renderHost();
    fireEvent.change(await openNotes(), { target: { value: 'kept' } });
    fireEvent.click(tab(/^Overview/));
    await waitFor(() => expect(screen.queryByLabelText('Contributed notes')).toBeNull());
    expect(output('tab-of-notes')).toBe('alpha.notes');
    expect(output('count')).toBe('1');
  });
});

describe('useRecordTabZone — the unsaved marker on a contributed tab (P2, FR-032)', () => {
  it('is absent while every participant of the tab is clean', async () => {
    renderHost();
    await openNotes();
    expect(tab(/^Alpha/)).toHaveAccessibleName('Alpha');
    expect(within(tab(/^Alpha/)).queryByTestId('tab-unsaved-dot')).toBeNull();
  });

  it('is set while a counted participant of the tab is dirty, on that tab only, in words and not colour alone', async () => {
    renderHost();
    fireEvent.change(await openNotes(), { target: { value: 'draft' } });
    await waitFor(() => expect(tab(/^Alpha/)).toHaveAccessibleName('Alpha (unsaved changes)'));
    expect(within(tab(/^Alpha/)).getByTestId('tab-unsaved-dot')).toBeInTheDocument();
    expect(tab(/^Beta/)).toHaveAccessibleName('Beta');
    fireEvent.click(tab(/^Overview/));
    await waitFor(() => expect(screen.queryByLabelText('Contributed notes')).toBeNull());
    expect(tab(/^Alpha/)).toHaveAccessibleName('Alpha (unsaved changes)');
  });

  it.each([
    ['en', 'Alpha (unsaved changes)'],
    ['pl', 'Alpha (niezapisane zmiany)'],
  ] as const)('reads its words from the shipped core bundle (%s)', async (language, name) => {
    renderHost(language, true);
    fireEvent.change(await openNotes(), { target: { value: 'draft' } });
    await waitFor(() => expect(tab(/^Alpha/)).toHaveAccessibleName(name));
  });

  it('is not set by a host-owned or stack-zone part', async () => {
    renderHost();
    fireEvent.change(screen.getByLabelText('Host facts'), { target: { value: 'host edit' } });
    fireEvent.change(await screen.findByLabelText('Stack prices'), { target: { value: '12' } });
    await waitFor(() => expect(output('count')).toBe('2'));
    expect(tab(/^Alpha/)).toHaveAccessibleName('Alpha');
    expect(tab(/^Beta/)).toHaveAccessibleName('Beta');
  });

  it('clears after a successful Save', async () => {
    renderHost();
    fireEvent.change(await openNotes(), { target: { value: 'saved soon' } });
    await waitFor(() => expect(tab(/^Alpha/)).toHaveAccessibleName('Alpha (unsaved changes)'));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    });
    await waitFor(() => expect(tab(/^Alpha/)).toHaveAccessibleName('Alpha'));
    expect(handlers.save).toHaveBeenCalledTimes(1);
    expect(output('count')).toBe('0');
  });

  it('clears after a discard', async () => {
    renderHost();
    fireEvent.change(await openNotes(), { target: { value: 'thrown away' } });
    await waitFor(() => expect(tab(/^Alpha/)).toHaveAccessibleName('Alpha (unsaved changes)'));
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(tab(/^Alpha/)).toHaveAccessibleName('Alpha'));
    expect(output('count')).toBe('0');
  });

  it('is not set by a participant that may not write, which is never counted (FR-035)', async () => {
    knobs.writable = false;
    renderHost();
    fireEvent.change(await openNotes(), { target: { value: 'refused' } });
    expect(output('count')).toBe('0');
    expect(tab(/^Alpha/)).toHaveAccessibleName('Alpha');
  });
});

describe('useRecordTabZone — the panelKey option remounts the panel (P2, FR-034)', () => {
  it('remounts the selected contributed panel when the key changes, and not on another render', async () => {
    renderHost();
    await openNotes();
    await waitFor(() => expect(knobs.mounts).toBe(1));
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await act(async () => {});
    expect(knobs.mounts).toBe(1);
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    await waitFor(() => expect(knobs.mounts).toBe(2));
    expect(screen.getByLabelText('Contributed notes')).toBeInTheDocument();
  });
});
