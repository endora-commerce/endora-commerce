import { useState, type ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  EditorSection,
  EditorSectionCollapseProvider,
  EditorSectionWork,
  revealEditorSections,
} from '@endora-commerce/admin-kit/ui';
import { renderWithI18n } from '../helpers/render-with-i18n';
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
    hidden.focus();
    expect(hidden).toHaveFocus();
    expect(toggle('Other')).toHaveAttribute('aria-expanded', 'false');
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
