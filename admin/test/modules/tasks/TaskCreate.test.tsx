import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router-dom';
import { setMobileViewport } from '../../setup';
import { ME_ID, core, en, renderTasks, taskDetail } from './tasks-fixtures';

/**
 * Creating a Task (`specs/163-projects-and-tasks/`, User Story 2 — task T067).
 *
 * A Task created here belongs to no record: a Project's Tasks are created on
 * the Project's own *Tasks* tab, into a Stage. A title is required and said to
 * be; nothing is sent without one; the new Task opens.
 */

const postSpy = vi.fn();
const getSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: (...args: unknown[]) => postSpy(...args),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

/** Where the screen went: the path and query of the Task route. */
function Where(): ReactNode {
  const location = useLocation();
  return (
    <>
      <p>{`${location.pathname}${location.search}`}</p>
      {location.state ? <p>{`state ${JSON.stringify(location.state)}`}</p> : null}
    </>
  );
}

const { TaskCreate } = await import('../../../../packages/modules/tasks/src/admin/pages/TaskCreate');

beforeEach(() => {
  setMobileViewport(false);
  postSpy.mockReset();
  getSpy.mockReset();
  getSpy.mockResolvedValue({ data: [] });
});

function renderPage(): void {
  renderTasks(
    <Routes>
      <Route path="/tasks/new" element={<TaskCreate />} />
      <Route path="/tasks/:id" element={<p>task screen</p>} />
    </Routes>,
    { path: '/tasks/new' },
  );
}

describe('TaskCreate', () => {
  it('refuses to send without a title, and says so', async () => {
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: en('create.submit') }));
    expect(screen.getByText(en('create.error.title'))).toBeTruthy();
    // Focus goes to the invalid field, whose description is the error (WCAG 3.3.1, #512).
    const title = screen.getByLabelText(new RegExp(en('field.title')));
    await waitFor(() => expect(title).toHaveFocus());
    expect(title).toHaveAccessibleDescription(en('create.error.title'));
    expect(postSpy).not.toHaveBeenCalled();
  });

  it('marks the title required the kit way: an asterisk and aria-required, no prose note (#1564)', async () => {
    renderPage();
    const title = await screen.findByLabelText(new RegExp(en('field.title')));
    expect(title).toHaveAttribute('aria-required', 'true');
    expect(screen.queryByText(/marked \* are required/i)).toBeNull();
  });

  it('shows busy only on the button that was pressed (#512)', async () => {
    postSpy.mockReturnValue(new Promise(() => undefined));
    renderPage();
    await userEvent.type(await screen.findByLabelText(new RegExp(en('field.title'))), 'Think it over');
    await userEvent.click(screen.getByRole('button', { name: en('create.saveDraft') }));
    expect(screen.getByRole('button', { name: en('create.saveDraft') })).toHaveAttribute('aria-busy', 'true');
    const create = screen.getByRole('button', { name: en('create.submit') });
    expect(create).toBeDisabled();
    expect(create).not.toHaveAttribute('aria-busy', 'true');
  });

  it('leads Back, and on to the new Task, to the screen it was opened from (`?returnTo=`, #512)', async () => {
    postSpy.mockResolvedValue({ data: taskDetail() });
    renderTasks(
      <Routes>
        <Route path="/tasks/new" element={<TaskCreate />} />
        <Route path="/tasks/:id" element={<Where />} />
      </Routes>,
      { path: `/tasks/new?returnTo=${encodeURIComponent('/orders/o-1')}` },
    );
    expect(await screen.findByRole('link', { name: core('common.action.back') })).toHaveAttribute('href', '/orders/o-1');
    await userEvent.type(screen.getByLabelText(new RegExp(en('field.title'))), 'Call the buyer');
    await userEvent.click(screen.getByRole('button', { name: en('create.submit') }));
    expect(await screen.findByText(`/tasks/${taskDetail().id}?returnTo=${encodeURIComponent('/orders/o-1')}`)).toBeTruthy();
  });

  it('says a Task belongs to no record only when it is opened from none', async () => {
    renderPage();
    expect(await screen.findByText(en('create.description'))).toBeTruthy();
  });

  it.each([
    ['a record it links to (`?link=`)', 'link=quote_request:0f8d6c3e-1b2a-4c5d-8e9f-0a1b2c3d4e5f', 'create.link.quote_request'],
    ['a record it is placed in (`?context=`)', 'context=projects_project:0f8d6c3e-1b2a-4c5d-8e9f-0a1b2c3d4e5f', 'create.context'],
  ])('does not say it belongs to no record when it is opened from %s', async (_case, query, sentence) => {
    renderTasks(
      <Routes>
        <Route path="/tasks/new" element={<TaskCreate />} />
      </Routes>,
      { path: `/tasks/new?${query}` },
    );
    expect(await screen.findByText(en(sentence))).toBeTruthy();
    expect(screen.queryByText(en('create.description'))).toBeNull();
  });

  describe('names the record it is opened from to who may see it (#512)', () => {
    const RECORD = '0f8d6c3e-1b2a-4c5d-8e9f-0a1b2c3d4e5f';
    const CASES = [
      [`link=order:${RECORD}`, `/api/v1/admin/tasks/lookups/records?kind=order&id=${RECORD}`, 'create.link.order'],
      [
        `context=project:${RECORD}`,
        `/api/v1/admin/tasks/lookups/context-filters?contextType=project&contextId=${RECORD}`,
        'create.context',
      ],
    ] as const;
    const open = (query: string, answer: (path: string) => Promise<unknown> | null): ReturnType<typeof renderTasks> => {
      getSpy.mockImplementation((path: string) => answer(path) ?? Promise.resolve({ data: [] }));
      return renderTasks(<TaskCreate />, { path: `/tasks/new?${query}`, pattern: '/tasks/new' });
    };

    it.each(CASES)('by `?%s`', async (query, path, sentence) => {
      const named = { id: RECORD, label: 'NR-1042', contextType: 'project', contextId: RECORD, description: '', groups: [] };
      open(query, (asked) => (asked === path ? Promise.resolve({ data: [named] }) : null));
      expect(await screen.findByText(en(`${sentence}.named`, { record: 'NR-1042' }))).toBeTruthy();
      expect(screen.queryByText(en(sentence))).toBeNull();
    });

    it.each(CASES)('and says no more than before of one it may not see, or that cannot be read: `?%s`', async (query, path, sentence) => {
      for (const answer of [(): Promise<unknown> => Promise.resolve({ data: [] }), (): Promise<unknown> => Promise.reject(new Error('down'))]) {
        const { unmount } = open(query, (asked) => (asked === path ? answer() : null));
        await waitFor(() => expect(getSpy).toHaveBeenCalledWith(path));
        expect(await screen.findByText(en(sentence))).toBeTruthy();
        unmount();
        getSpy.mockClear();
      }
    });
  });

  describe('opened from a record with a way back (`?link=` / `?context=` and `?returnTo=`)', () => {
    const RECORD = '0f8d6c3e-1b2a-4c5d-8e9f-0a1b2c3d4e5f';
    const BACK = `/quote-requests/${RECORD}`;

    function renderFromRecord(query: string): void {
      renderTasks(
        <Routes>
          <Route path="/tasks/new" element={<TaskCreate />} />
          <Route path="/tasks/:id" element={<Where />} />
          <Route path="/quote-requests/:id" element={<Where />} />
        </Routes>,
        { path: `/tasks/new?${query}&returnTo=${encodeURIComponent(BACK)}` },
      );
    }

    it.each([
      ['link', `link=quote_request:${RECORD}`],
      ['context', `context=projects_project:${RECORD}`],
    ])('returns to the record once the Task is created (%s)', async (_case, query) => {
      postSpy.mockResolvedValue({ data: taskDetail() });
      renderFromRecord(query);
      await userEvent.type(screen.getByLabelText(new RegExp(en('field.title'))), 'Call the buyer');
      await userEvent.click(screen.getByRole('button', { name: en('create.submit') }));
      expect(await screen.findByText(BACK)).toBeTruthy();
      // The record's Tasks panel is told which Task was created.
      expect(screen.getByText(`state ${JSON.stringify({ tasksCreatedTask: taskDetail().number })}`)).toBeTruthy();
    });

    it('opens a draft, which is still to be finished, with Back leading to the record', async () => {
      postSpy.mockResolvedValue({ data: taskDetail() });
      renderFromRecord(`link=quote_request:${RECORD}`);
      await userEvent.type(screen.getByLabelText(new RegExp(en('field.title'))), 'Call the buyer');
      await userEvent.click(screen.getByRole('button', { name: en('create.saveDraft') }));
      expect(await screen.findByText(`/tasks/${taskDetail().id}?returnTo=${encodeURIComponent(BACK)}`)).toBeTruthy();
    });
  });

  it('ignores a returnTo that is not a path of this application', async () => {
    renderTasks(
      <Routes>
        <Route path="/tasks/new" element={<TaskCreate />} />
      </Routes>,
      { path: `/tasks/new?returnTo=${encodeURIComponent('//evil.example')}` },
    );
    expect(await screen.findByRole('link', { name: en('create.back') })).toHaveAttribute('href', '/tasks');
  });

  it('links the description’s hint to the field, and names the tag picker by its visible label (T092)', async () => {
    renderPage();
    const description = await screen.findByLabelText(en('field.description'));
    // The field adds its own shortcut hint after it.
    expect(description).toHaveAccessibleDescription(expect.stringContaining(en('field.descriptionHint')));
    const tags = screen.getByRole('button', { name: en('field.tags') });
    expect(tags).not.toHaveAttribute('aria-label');
    expect(document.getElementById(tags.getAttribute('aria-labelledby') ?? '')?.textContent).toBe(en('field.tags'));
  });

  it('creates a Task with the fields filled, assigned to the caller, and opens it', async () => {
    postSpy.mockResolvedValue({ data: taskDetail() });
    renderPage();
    await userEvent.type(await screen.findByLabelText(new RegExp(en('field.title'))), 'Order the racking');
    await userEvent.type(screen.getByLabelText(en('field.description')), 'Three bays.');
    await userEvent.type(screen.getByLabelText(en('field.dueOn')), '11/05/2026');
    await userEvent.click(screen.getByRole('button', { name: en('detail.assignToMe') }));
    await userEvent.click(screen.getByRole('button', { name: en('create.submit') }));
    expect(postSpy).toHaveBeenCalledWith('/api/v1/admin/tasks', {
      title: 'Order the racking',
      description: 'Three bays.',
      dueOn: '2026-11-05',
      assigneeIds: [ME_ID],
    });
    expect(await screen.findByText('task screen')).toBeTruthy();
  });
});

/**
 * Issue #1449 (UX audit 2026-11-17, DS-19; WORK-16) — every create form ends with the kit's
 * sticky save bar: in view while the form scrolls, the secondary action first and the one
 * primary last (Von Restorff, Jakob).
 */
describe('TaskCreate — the sticky save bar (#1449)', () => {
  it('ends the form with Save draft, then Create last', async () => {
    renderPage();
    const bar = (await screen.findByRole('button', { name: en('create.submit') })).closest<HTMLElement>('[data-slot="sticky-form-actions"]');
    expect(bar).not.toBeNull();
    expect(bar).toHaveAttribute('data-desktop', 'sticky');
    expect(
      within(bar!)
        .getAllByRole('button')
        .map((button) => button.textContent?.trim()),
    ).toEqual([en('create.saveDraft'), en('create.submit')]);
    expect(bar!.closest('form')!.lastElementChild).toBe(bar);
  });
});
