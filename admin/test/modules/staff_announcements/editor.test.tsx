import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  ANNOUNCEMENT_ID,
  EMPTY_ROLE_ID,
  SALES_ROLE_ID,
  SUPPORT_ROLE_ID,
  apiError,
  audienceOptions,
  detail,
  en,
  renderScreen,
} from './fixtures';

/**
 * The editor of a new announcement and of a draft
 * (`specs/212-staff-announcements/contracts/admin-ui.md` §3.2; US1, US4 — task T059).
 */

const getSpy = vi.fn();
const postSpy = vi.fn();
const patchSpy = vi.fn();
const deleteSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: (...args: unknown[]) => postSpy(...args),
      put: vi.fn(),
      patch: (...args: unknown[]) => patchSpy(...args),
      delete: (...args: unknown[]) => deleteSpy(...args),
    },
  };
});

const { StaffAnnouncementEditorPage } = await import(
  '../../../../packages/modules/staff_announcements/src/admin/pages/StaffAnnouncementEditorPage'
);

const API = '/api/v1/admin/staff-announcements';

let defaults = { requiresAcknowledgement: false };

beforeEach(() => {
  defaults = { requiresAcknowledgement: false };
  getSpy.mockReset();
  postSpy.mockReset();
  patchSpy.mockReset();
  deleteSpy.mockReset();
  getSpy.mockImplementation((path: string) => {
    if (path === `${API}/form-defaults`) return Promise.resolve(defaults);
    if (path === `${API}/audience-options`) return Promise.resolve(audienceOptions());
    return Promise.reject(new Error(`unexpected GET ${path}`));
  });
});

function renderNew() {
  return renderScreen(<StaffAnnouncementEditorPage />, { path: '/staff-announcements/new', pattern: '/staff-announcements/new' });
}

function renderDraft(overrides: Parameters<typeof detail>[0] = {}) {
  return renderScreen(<StaffAnnouncementEditorPage announcement={detail(overrides)} />, {
    path: `/staff-announcements/${ANNOUNCEMENT_ID}`,
    pattern: '/staff-announcements/:id',
  });
}

const acknowledgementSwitch = (): HTMLElement => screen.getByRole('switch', { name: en('field.acknowledgement') });

describe('StaffAnnouncementEditorPage — a new announcement', () => {
  it('pre-fills "Require acknowledgement" from the form defaults — off (US4 AS-1)', async () => {
    renderNew();
    await waitFor(() => expect(acknowledgementSwitch()).toHaveAttribute('aria-checked', 'false'));
    expect(getSpy).toHaveBeenCalledWith(`${API}/form-defaults`);
  });

  it('pre-fills "Require acknowledgement" from the form defaults — on, and the author can still switch it off (US4 AS-1)', async () => {
    defaults = { requiresAcknowledgement: true };
    const user = userEvent.setup();
    renderNew();
    await waitFor(() => expect(acknowledgementSwitch()).toHaveAttribute('aria-checked', 'true'));
    await user.click(acknowledgementSwitch());
    expect(acknowledgementSwitch()).toHaveAttribute('aria-checked', 'false');
  });

  it('offers Everyone or Selected roles, each role with its active member count', async () => {
    const user = userEvent.setup();
    renderNew();
    const everyone = await screen.findByRole('radio', { name: new RegExp(en('field.audience.everyone')) });
    const roles = screen.getByRole('radio', { name: en('field.audience.roles') });
    expect(everyone).not.toBeChecked();
    expect(roles).not.toBeChecked();
    expect(screen.getByText(en('field.audience.everyoneCount', { count: 15 }))).toBeInTheDocument();
    await user.click(roles);
    const group = screen.getByRole('group', { name: en('field.audience.roleList') });
    expect(within(group).getByRole('checkbox', { name: en('field.audience.roleOption', { name: 'Sales representative', count: 4 }) })).toBeInTheDocument();
    expect(within(group).getByRole('checkbox', { name: en('field.audience.roleOption', { name: 'Auditor', count: 0 }) })).toBeInTheDocument();
  });

  it('saves a draft with what was typed and opens it', async () => {
    const user = userEvent.setup();
    postSpy.mockResolvedValue(detail({ title: 'Hello', body: 'World', audience: [{ kind: 'everyone' }] }));
    renderNew();
    await user.type(await screen.findByRole('textbox', { name: new RegExp(en('field.title')) }), 'Hello');
    await user.type(screen.getByRole('textbox', { name: new RegExp(en('field.body')) }), 'World');
    await user.click(screen.getByRole('radio', { name: new RegExp(en('field.audience.everyone')) }));
    await user.click(screen.getByRole('button', { name: en('editor.saveDraft') }));
    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith(API, {
        title: 'Hello',
        body: 'World',
        audience: [{ kind: 'everyone' }],
        requiresAcknowledgement: false,
      }),
    );
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(`/staff-announcements/${ANNOUNCEMENT_ID}`));
  });

  it('shows the counters at the limits — 200 for the title, 20 000 for the text', async () => {
    renderNew();
    const title = await screen.findByRole('textbox', { name: new RegExp(en('field.title')) });
    expect(title).toHaveAttribute('maxLength', '200');
    expect(screen.getByRole('textbox', { name: new RegExp(en('field.body')) })).toHaveAttribute('maxLength', '20000');
    expect(screen.getByText(en('field.counter', { count: '0', max: '200' }))).toBeInTheDocument();
    expect(screen.getByText(en('field.counter', { count: '0', max: '20,000' }))).toBeInTheDocument();
  });
});

describe('StaffAnnouncementEditorPage — a draft', () => {
  it('saves the changes with the version it read', async () => {
    const user = userEvent.setup();
    patchSpy.mockResolvedValue(detail({ title: 'New price policy!', version: 4 }));
    renderDraft();
    const title = await screen.findByRole('textbox', { name: new RegExp(en('field.title')) });
    await user.type(title, '!');
    await user.click(screen.getByRole('button', { name: en('editor.saveDraft') }));
    await waitFor(() =>
      expect(patchSpy).toHaveBeenCalledWith(`${API}/${ANNOUNCEMENT_ID}`, {
        expectedVersion: 3,
        title: 'New price policy!',
        body: 'From Monday the price lists change.',
        audience: [{ kind: 'role', refId: SALES_ROLE_ID }],
        requiresAcknowledgement: false,
      }),
    );
    expect(await screen.findByText(en('editor.saved'))).toBeInTheDocument();
  });

  it('asks before publishing, naming how many people it reaches, and publishes on yes', async () => {
    const user = userEvent.setup();
    postSpy.mockResolvedValue(detail({ status: 'published', recipientCount: 4, version: 4 }));
    renderDraft();
    await user.click(await screen.findByRole('button', { name: en('editor.publish') }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(en('editor.publishConfirm.body.other', { count: 4 }))).toBeInTheDocument();
    expect(postSpy).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: en('editor.publishConfirm.confirm') }));
    await waitFor(() => expect(postSpy).toHaveBeenCalledWith(`${API}/${ANNOUNCEMENT_ID}/publish`, { expectedVersion: 3 }));
  });

  it('sums the chosen roles in the publish question', async () => {
    const user = userEvent.setup();
    renderDraft({ audience: [{ kind: 'role', refId: SALES_ROLE_ID }, { kind: 'role', refId: SUPPORT_ROLE_ID }] });
    await user.click(await screen.findByRole('button', { name: en('editor.publish') }));
    expect(within(await screen.findByRole('dialog')).getByText(en('editor.publishConfirm.body.other', { count: 7 }))).toBeInTheDocument();
  });

  it('warns that it reaches no one at 0 and still allows publishing (edge case)', async () => {
    const user = userEvent.setup();
    postSpy.mockResolvedValue(detail({ status: 'published', recipientCount: 0, version: 4 }));
    renderDraft({ audience: [{ kind: 'role', refId: EMPTY_ROLE_ID }] });
    await user.click(await screen.findByRole('button', { name: en('editor.publish') }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(en('editor.publishConfirm.nobody'))).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: en('editor.publishConfirm.confirm') }));
    await waitFor(() => expect(postSpy).toHaveBeenCalledWith(`${API}/${ANNOUNCEMENT_ID}/publish`, { expectedVersion: 3 }));
  });

  it('saves unsaved changes before it publishes, with the new version', async () => {
    const user = userEvent.setup();
    patchSpy.mockResolvedValue(detail({ title: 'New price policy!', version: 4 }));
    postSpy.mockResolvedValue(detail({ status: 'published', recipientCount: 4, version: 5 }));
    renderDraft();
    await user.type(await screen.findByRole('textbox', { name: new RegExp(en('field.title')) }), '!');
    await user.click(screen.getByRole('button', { name: en('editor.publish') }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en('editor.publishConfirm.confirm') }));
    await waitFor(() => expect(postSpy).toHaveBeenCalledWith(`${API}/${ANNOUNCEMENT_ID}/publish`, { expectedVersion: 4 }));
    expect(patchSpy).toHaveBeenCalledTimes(1);
  });

  it('marks what is missing without asking the server when the draft is incomplete, and focuses the first field', async () => {
    const user = userEvent.setup();
    renderDraft({ title: '', audience: [] });
    await user.click(await screen.findByRole('button', { name: en('editor.publish') }));
    const title = screen.getByRole('textbox', { name: new RegExp(en('field.title')) });
    expect(title).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(en('editor.error.required.title'))).toBeInTheDocument();
    expect(screen.getByText(en('editor.error.required.audience'))).toBeInTheDocument();
    await waitFor(() => expect(title).toHaveFocus());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(postSpy).not.toHaveBeenCalled();
  });

  it('focuses the first audience choice when nobody is chosen', async () => {
    const user = userEvent.setup();
    renderDraft({ audience: [] });
    await user.click(await screen.findByRole('button', { name: en('editor.publish') }));
    await waitFor(() => expect(screen.getByRole('radio', { name: new RegExp(en('field.audience.everyone')) })).toHaveFocus());
    expect(postSpy).not.toHaveBeenCalled();
  });

  it('focuses "Selected roles", not "Everyone", when no role is ticked', async () => {
    const user = userEvent.setup();
    renderDraft({ audience: [{ kind: 'role', refId: SALES_ROLE_ID }] });
    await user.click(await screen.findByRole('checkbox', { checked: true }));
    await user.click(screen.getByRole('button', { name: en('editor.publish') }));
    const roles = screen.getByRole('radio', { name: en('field.audience.roles') });
    await waitFor(() => expect(roles).toHaveFocus());
    expect(roles).toHaveAttribute('aria-invalid', 'true');
    // The message sits above the role list, where the sticky action bar cannot cover it.
    expect(roles).toHaveAccessibleDescription(en('editor.error.required.roles'));
    const message = screen.getByText(en('editor.error.required.roles'));
    const list = screen.getByRole('group', { name: en('field.audience.roleList') });
    expect(message.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText(en('editor.error.required.audience'))).not.toBeInTheDocument();
    expect(screen.getByRole('radio', { name: new RegExp(en('field.audience.everyone')) })).not.toHaveAttribute('aria-invalid', 'true');
    expect(postSpy).not.toHaveBeenCalled();
  });

  it('maps STAFF_ANNOUNCEMENT_INCOMPLETE to field messages and focuses the first invalid field — never the raw message', async () => {
    const user = userEvent.setup();
    postSpy.mockRejectedValue(
      apiError(422, 'STAFF_ANNOUNCEMENT_INCOMPLETE', { fields: { body: 'required', audience: 'role_missing' } }),
    );
    renderDraft();
    await user.click(await screen.findByRole('button', { name: en('editor.publish') }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en('editor.publishConfirm.confirm') }));
    const body = await screen.findByRole('textbox', { name: new RegExp(en('field.body')) });
    await waitFor(() => expect(body).toHaveAttribute('aria-invalid', 'true'));
    expect(screen.getByText(en('editor.error.required.body'))).toBeInTheDocument();
    expect(screen.getByText(en('editor.error.roleMissing'))).toBeInTheDocument();
    await waitFor(() => expect(body).toHaveFocus());
    expect(screen.queryByText(/raw server message/)).toBeNull();
    expect(screen.queryByText(/STAFF_ANNOUNCEMENT_INCOMPLETE/)).toBeNull();
  });

  it('offers to reload after a version conflict, and reloads the draft', async () => {
    const user = userEvent.setup();
    patchSpy.mockRejectedValue(apiError(409, 'STAFF_ANNOUNCEMENT_VERSION_CONFLICT'));
    getSpy.mockImplementation((path: string) => {
      if (path === `${API}/audience-options`) return Promise.resolve(audienceOptions());
      if (path === `${API}/${ANNOUNCEMENT_ID}`) return Promise.resolve(detail({ title: 'Changed elsewhere', version: 7 }));
      return Promise.reject(new Error(`unexpected GET ${path}`));
    });
    renderDraft();
    await user.type(await screen.findByRole('textbox', { name: new RegExp(en('field.title')) }), '!');
    await user.click(screen.getByRole('button', { name: en('editor.saveDraft') }));
    expect(await screen.findByText(en('editor.error.conflict'))).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: en('editor.reload') }));
    await waitFor(() =>
      expect(screen.getByRole('textbox', { name: new RegExp(en('field.title')) })).toHaveValue('Changed elsewhere'),
    );
    expect(screen.queryByText(/raw server message/)).toBeNull();
  });

  it('deletes a draft only after a confirmation, then returns to the list', async () => {
    const user = userEvent.setup();
    deleteSpy.mockResolvedValue(undefined);
    renderDraft();
    await user.click(await screen.findByRole('button', { name: en('editor.delete') }));
    const dialog = await screen.findByRole('dialog');
    expect(deleteSpy).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: en('editor.deleteConfirm.confirm') }));
    await waitFor(() => expect(deleteSpy).toHaveBeenCalledWith(`${API}/${ANNOUNCEMENT_ID}?expectedVersion=3`));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/staff-announcements$/));
  });
});
