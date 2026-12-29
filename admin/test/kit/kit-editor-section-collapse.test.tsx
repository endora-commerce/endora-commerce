import { useState, type ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import { SaveSessionProvider, useSaveParticipant, useSaveSession, type SaveParticipantHandlers } from '@endora-commerce/admin-kit/lib';
import userEvent from '@testing-library/user-event';
import {
  EditorSection,
  EditorSectionCollapseProvider,
  EditorSectionWork,
  SECTION_ATTENTION_ATTRIBUTE,
  revealEditorSections,
} from '@endora-commerce/admin-kit/ui';
import { renderWithI18n } from '../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../helpers/render-with-session';
import { shippedCoreBundle } from '../helpers/core-bundle';
import { expectNoAxeViolations } from '../helpers/axe';

/**
 * A long tab of independent sections folds (Hick, Miller/Chunking): under
 * `EditorSectionCollapseProvider` each outermost `EditorSection` shows its heading and opens on
 * it. A folded section keeps its content mounted (a save participant keeps its draft), says when
 * it holds unsaved work, opens by itself on a refused field, and `revealEditorSections` opens the
 * ones around a control before it is focused.
 */

const core = shippedCoreBundle('en');
const UNSAVED = (core['core'] as Record<string, string>)['form.unsavedChanges.hint']!;

afterEach(() => cleanup());

function Field({ label }: { label: string }): ReactNode {
  const [value, setValue] = useState('');
  return (
    <label>
      {label}
      <input value={value} onChange={(event): void => setValue(event.target.value)} />
    </label>
  );
}

function render(ui: ReactNode): void {
  renderWithI18n(<>{ui}</>, core);
}

const toggle = (name: string): HTMLElement => screen.getByRole('button', { name });

describe('EditorSection under EditorSectionCollapseProvider', () => {
  it('shows the heading as a closed disclosure, its content hidden from the page', () => {
    render(
      <EditorSectionCollapseProvider>
        <EditorSection title="Payment methods" description="Which ones the buyers may use">
          <Field label="Allowed methods" />
        </EditorSection>
      </EditorSectionCollapseProvider>,
    );
    const button = toggle('Payment methods');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('heading', { level: 2, name: 'Payment methods' })).toContainElement(button);
    expect(screen.queryByRole('textbox', { name: 'Allowed methods' })).toBeNull();
    // The one line under the heading still says what the section is about.
    expect(screen.getByText('Which ones the buyers may use')).toBeVisible();
  });

  it('opens and closes on its heading, keeping what was typed while closed', async () => {
    const user = userEvent.setup();
    render(
      <EditorSectionCollapseProvider>
        <EditorSection title="Notifications">
          <Field label="E-mails" />
        </EditorSection>
      </EditorSectionCollapseProvider>,
    );
    await user.click(toggle('Notifications'));
    expect(toggle('Notifications')).toHaveAttribute('aria-expanded', 'true');
    await user.type(screen.getByRole('textbox', { name: 'E-mails' }), 'ops@example.com');
    await user.click(toggle('Notifications'));
    expect(screen.queryByRole('textbox', { name: 'E-mails' })).toBeNull();
    await user.click(toggle('Notifications'));
    expect(screen.getByRole('textbox', { name: 'E-mails' })).toHaveValue('ops@example.com');
  });

  it('a section that starts open says so', () => {
    render(
      <EditorSectionCollapseProvider>
        <EditorSection title="Channels" defaultOpen>
          <Field label="Channel" />
        </EditorSection>
      </EditorSectionCollapseProvider>,
    );
    expect(toggle('Channels')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('textbox', { name: 'Channel' })).toBeVisible();
  });

  it('folds only the outermost sections, and nothing outside the provider', () => {
    render(
      <>
        <EditorSection title="Address">
          <Field label="Street" />
        </EditorSection>
        <EditorSectionCollapseProvider>
          <EditorSection title="Price lists" defaultOpen>
            <EditorSection title="Display mode" as="h3">
              <Field label="Mode" />
            </EditorSection>
          </EditorSection>
        </EditorSectionCollapseProvider>
      </>,
    );
    expect(screen.queryByRole('button', { name: 'Address' })).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Street' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Display mode' })).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Mode' })).toBeVisible();
  });

  it('says a closed section holds unsaved work, and says nothing once it is saved', () => {
    const { rerender } = renderWithI18n(
      <EditorSectionCollapseProvider>
        <EditorSection title="Warehouses">
          <EditorSectionWork dirty />
        </EditorSection>
      </EditorSectionCollapseProvider>,
      core,
    );
    const region = screen.getByRole('region', { name: 'Warehouses' });
    expect(within(region).getByText(UNSAVED)).toBeVisible();
    rerender(
      <EditorSectionCollapseProvider>
        <EditorSection title="Warehouses">
          <EditorSectionWork />
        </EditorSection>
      </EditorSectionCollapseProvider>,
    );
    expect(within(region).queryByText(UNSAVED)).toBeNull();
  });

  it('opens by itself while it holds a refused field', () => {
    render(
      <EditorSectionCollapseProvider>
        <EditorSection title="Fulfilment">
          <EditorSectionWork invalid />
          <Field label="Strategy" />
        </EditorSection>
      </EditorSectionCollapseProvider>,
    );
    expect(toggle('Fulfilment')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('textbox', { name: 'Strategy' })).toBeVisible();
  });

  it('revealEditorSections opens the closed sections around a control, so it can take focus', () => {
    render(
      <EditorSectionCollapseProvider>
        <EditorSection title="Restrictions">
          <Field label="Delivery methods" />
        </EditorSection>
        <EditorSection title="Other">
          <Field label="Something else" />
        </EditorSection>
      </EditorSectionCollapseProvider>,
    );
    const hidden = screen.getByLabelText('Delivery methods');
    act(() => revealEditorSections(hidden));
    expect(toggle('Restrictions')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('textbox', { name: 'Delivery methods' })).toBeVisible();
    expect(toggle('Other')).toHaveAttribute('aria-expanded', 'false');
  });

  it('opens on an alert with text inside it, not on an empty one', async () => {
    function Panel(): ReactNode {
      const [error, setError] = useState('');
      return (
        <>
          <button type="button" onClick={(): void => setError('Over the credit limit')}>
            load
          </button>
          <EditorSectionCollapseProvider>
            <EditorSection title="Credit limit">
              <p role="alert">{error}</p>
            </EditorSection>
          </EditorSectionCollapseProvider>
        </>
      );
    }
    const user = userEvent.setup();
    render(<Panel />);
    expect(toggle('Credit limit')).toHaveAttribute('aria-expanded', 'false');
    await user.click(screen.getByRole('button', { name: 'load' }));
    await waitFor(() => expect(toggle('Credit limit')).toHaveAttribute('aria-expanded', 'true'));
    expect(screen.getByRole('alert')).toHaveTextContent('Over the credit limit');
  });

  it('opens on content marked for attention, which is no alert, and not on plain text', async () => {
    function Panel(): ReactNode {
      const [state, setState] = useState<'none' | 'plain' | 'over'>('none');
      return (
        <>
          <button type="button" onClick={(): void => setState('plain')}>
            plain
          </button>
          <button type="button" onClick={(): void => setState('over')}>
            over
          </button>
          <EditorSectionCollapseProvider>
            <EditorSection title="Credit limit">
              {state === 'plain' ? <p>Within the limit</p> : null}
              {state === 'over' ? <p {...{ [SECTION_ATTENTION_ATTRIBUTE]: '' }}>Over the credit limit</p> : null}
            </EditorSection>
          </EditorSectionCollapseProvider>
        </>
      );
    }
    const user = userEvent.setup();
    render(<Panel />);
    await user.click(screen.getByRole('button', { name: 'plain' }));
    expect(screen.getByText('Within the limit')).not.toBeVisible();
    expect(toggle('Credit limit')).toHaveAttribute('aria-expanded', 'false');
    await user.click(screen.getByRole('button', { name: 'over' }));
    await waitFor(() => expect(toggle('Credit limit')).toHaveAttribute('aria-expanded', 'true'));
    expect(screen.getByText('Over the credit limit')).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('stays folded when the operator folds it while the attention lasts, and opens when it begins again', async () => {
    function Panel(): ReactNode {
      const [alert, setAlert] = useState('Over the credit limit');
      const [ticks, setTicks] = useState(0);
      return (
        <>
          <button type="button" onClick={(): void => setTicks((n) => n + 1)}>
            tick
          </button>
          <button type="button" onClick={(): void => setAlert('')}>
            settle
          </button>
          <button type="button" onClick={(): void => setAlert('Over again')}>
            again
          </button>
          <EditorSectionCollapseProvider>
            <EditorSection title="Credit limit">
              <p role="alert">{alert}</p>
              <p>{`Reservations: ${ticks}`}</p>
            </EditorSection>
          </EditorSectionCollapseProvider>
        </>
      );
    }
    const user = userEvent.setup();
    render(<Panel />);
    await waitFor(() => expect(toggle('Credit limit')).toHaveAttribute('aria-expanded', 'true'));
    await user.click(toggle('Credit limit'));
    expect(toggle('Credit limit')).toHaveAttribute('aria-expanded', 'false');
    // A later change inside it, while the alert is still there, does not overrule the operator.
    await user.click(screen.getByRole('button', { name: 'tick' }));
    expect(screen.getByText('Reservations: 1')).toBeInTheDocument();
    await act(async () => {
      await Promise.resolve();
    });
    expect(toggle('Credit limit')).toHaveAttribute('aria-expanded', 'false');
    // Attention that ends and begins again is new: the section opens.
    await user.click(screen.getByRole('button', { name: 'settle' }));
    await user.click(screen.getByRole('button', { name: 'again' }));
    await waitFor(() => expect(toggle('Credit limit')).toHaveAttribute('aria-expanded', 'true'));
  });

  it('passes axe closed and open', async () => {
    const user = userEvent.setup();
    const { container } = renderWithI18n(
      <EditorSectionCollapseProvider>
        <EditorSection title="Channels" description="Where the members may sign in">
          <EditorSectionWork dirty />
          <Field label="Channel" />
        </EditorSection>
      </EditorSectionCollapseProvider>,
      core,
    );
    await expectNoAxeViolations(container);
    await user.click(toggle('Channels'));
    await expectNoAxeViolations(container);
  });
});

// ---------------------------------------------------------------------------
// A real save participant, created inside the section as `useSaveParticipant` callers should.
// ---------------------------------------------------------------------------

interface AmountDraft {
  readonly amount: string;
}

const HANDLERS: SaveParticipantHandlers<AmountDraft> = {
  changeCount: (draft, baseline) => (draft.amount === baseline.amount ? 0 : 1),
  validate: async (draft) => (draft.amount === '99' ? { fields: { amount: 'Too much' } } : { fields: {} }),
  save: async (draft) => draft,
};
const LOADED: AmountDraft = { amount: '10' };

// Marks nothing in the DOM: the section learns of the refusal from the participant alone.
function AmountField(): ReactNode {
  const { handle } = useSaveSession();
  const part = useSaveParticipant(handle, { key: 'amount', label: 'Amount', writable: true, loaded: LOADED }, HANDLERS);
  return (
    <label>
      Amount
      <input
        value={part.draft?.amount ?? ''}
        onChange={(event): void => part.setDraft({ amount: event.target.value })}
      />
    </label>
  );
}

function SaveButton(): ReactNode {
  const session = useSaveSession();
  return (
    <button type="button" onClick={(): void => void session.run(null)}>
      save
    </button>
  );
}

function renderParticipant(): void {
  renderWithI18n(
    withSession(
    <SaveSessionProvider resetKey="t" hostModule="test_host">
      <SaveButton />
      <EditorSectionCollapseProvider>
        <EditorSection title="Ordering defaults" defaultOpen>
          <AmountField />
        </EditorSection>
      </EditorSectionCollapseProvider>
    </SaveSessionProvider>,
      { session: adminSession({ permissions: ['*'] }), presence: modulePresence({ present: [] }) },
    ),
    core,
  );
}

describe('a save participant in a folding section', () => {
  it('says the folded section holds its unsaved draft, and keeps the draft', async () => {
    const user = userEvent.setup();
    renderParticipant();
    const amount = screen.getByRole('textbox', { name: 'Amount' });
    await user.clear(amount);
    await user.type(amount, '12');
    await user.click(toggle('Ordering defaults'));
    const region = screen.getByRole('region', { name: 'Ordering defaults' });
    expect(within(region).getByText(UNSAVED)).toBeVisible();
    await user.click(toggle('Ordering defaults'));
    expect(screen.getByRole('textbox', { name: 'Amount' })).toHaveValue('12');
  });

  it('opens on a refused draft and stays open while it is fixed', async () => {
    const user = userEvent.setup();
    renderParticipant();
    const amount = screen.getByRole('textbox', { name: 'Amount' });
    await user.clear(amount);
    await user.type(amount, '99');
    await user.click(toggle('Ordering defaults'));
    expect(toggle('Ordering defaults')).toHaveAttribute('aria-expanded', 'false');
    await user.click(screen.getByRole('button', { name: 'save' }));
    await waitFor(() => expect(toggle('Ordering defaults')).toHaveAttribute('aria-expanded', 'true'));
    // The first edit clears the refusal; the section must not fold under the operator's caret.
    await user.type(screen.getByRole('textbox', { name: 'Amount' }), '0');
    expect(toggle('Ordering defaults')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('textbox', { name: 'Amount' })).toBeVisible();
  });
});
