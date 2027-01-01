import { afterEach, describe, expect, it, vi } from 'vitest';
import { useState, type ReactNode } from 'react';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, Link, Route, RouterProvider, Routes, useLocation, useNavigate } from 'react-router-dom';
import { useUnsavedChangesGuard } from '@endora-commerce/admin-kit/components';
import { confirmLeaveScreen, useUnsavedChangesPrompt } from '@endora-commerce/admin-kit/lib';
import { renderWithI18n } from '../helpers/render-with-i18n';
import en from '../../../packages/modules/_i18n/i18n/en.json';

/**
 * Issue #3152 — a navigation the shell makes from code (the command palette, a
 * notification) asks the screen's unsaved-changes guard first, through
 * `confirmLeaveScreen`, with the same question as a link. A link is still
 * asked about once, and a screen that navigates itself after a successful save
 * is not asked at all.
 */
const BUNDLE = { core: en as Record<string, string> };

const onSave = vi.fn<() => Promise<boolean>>();

function Where(): ReactNode {
  const location = useLocation();
  return <p data-testid="where">{location.pathname}</p>;
}

/** Stands for the shell's command palette: navigates from code, through the kit. */
function Palette(): ReactNode {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => confirmLeaveScreen(() => void navigate('/other'))}>
      Palette: Other
    </button>
  );
}

function Editor(): ReactNode {
  const navigate = useNavigate();
  const [value, setValue] = useState('');
  const [saved, setSaved] = useState('');
  const guard = useUnsavedChangesGuard({
    dirty: value !== saved,
    onSave,
    onDiscard: () => setValue(saved),
  });
  return (
    <div>
      <input aria-label="Name" value={value} onChange={(e) => setValue(e.target.value)} />
      <Link to="/other">Link: Other</Link>
      <button
        type="button"
        onClick={() => {
          setSaved(value);
          void navigate('/list');
        }}
      >
        Save and close
      </button>
      {guard.dialog}
    </div>
  );
}

function PromptEditor(): ReactNode {
  const [value, setValue] = useState('');
  useUnsavedChangesPrompt(value !== '');
  return <input aria-label="Name" value={value} onChange={(e) => setValue(e.target.value)} />;
}

function renderAt(element: ReactNode) {
  const router = createMemoryRouter(
    [
      {
        path: '*',
        element: (
          <>
            <Where />
            <Palette />
            <Routes>
              <Route path="/list" element={null} />
              <Route path="/editor" element={element} />
              <Route path="/other" element={null} />
            </Routes>
          </>
        ),
      },
    ],
    { initialEntries: ['/list', '/editor'], initialIndex: 1 },
  );
  renderWithI18n(<RouterProvider router={router} />, BUNDLE);
  return router;
}

function edit(): void {
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Draft' } });
}

function where(): string {
  return screen.getByTestId('where').textContent ?? '';
}

afterEach(() => {
  vi.restoreAllMocks();
  onSave.mockReset();
});

describe('confirmLeaveScreen — a navigation made from code (#3152)', () => {
  it('goes at once while nothing is unsaved', async () => {
    renderAt(<Editor />);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Palette: Other' })));
    expect(where()).toBe('/other');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('asks before leaving a dirty screen; Stay keeps the screen and the draft', async () => {
    renderAt(<Editor />);
    edit();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Palette: Other' })));
    expect(screen.getByRole('dialog', { name: en['form.unsavedChanges.title'] })).toBeTruthy();
    expect(where()).toBe('/editor');
    fireEvent.click(screen.getByRole('button', { name: en['form.unsavedChanges.stay'] }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(where()).toBe('/editor');
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Draft');
  });

  it('Discard goes, asked once', async () => {
    renderAt(<Editor />);
    edit();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Palette: Other' })));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: en['form.unsavedChanges.discard'] })));
    await waitFor(() => expect(where()).toBe('/other'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('Save and continue goes only after a successful save', async () => {
    onSave.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    renderAt(<Editor />);
    edit();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Palette: Other' })));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: en['form.unsavedChanges.save'] })));
    expect(where()).toBe('/editor');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Palette: Other' })));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: en['form.unsavedChanges.save'] })));
    await waitFor(() => expect(where()).toBe('/other'));
    expect(onSave).toHaveBeenCalledTimes(2);
  });

  it('a link is still asked about once, and Discard follows it', async () => {
    renderAt(<Editor />);
    edit();
    await act(async () => fireEvent.click(screen.getByRole('link', { name: 'Link: Other' })));
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: en['form.unsavedChanges.discard'] })));
    await waitFor(() => expect(where()).toBe('/other'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it("the screen's own navigation after a save is not asked about", async () => {
    renderAt(<Editor />);
    edit();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save and close' })));
    await waitFor(() => expect(where()).toBe('/list'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('nothing is asked once the screen is gone', async () => {
    renderAt(<Editor />);
    edit();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save and close' })));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Palette: Other' })));
    expect(where()).toBe('/other');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it("asks with the browser's confirm under useUnsavedChangesPrompt", async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    renderAt(<PromptEditor />);
    edit();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Palette: Other' })));
    expect(where()).toBe('/editor');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Palette: Other' })));
    expect(where()).toBe('/other');
    expect(confirmSpy).toHaveBeenCalledTimes(2);
  });
});
