import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import { ClearListButton } from '../../components/shopping-lists/ClearListButton';
import { DeleteShoppingListButton } from '../../components/shopping-lists/DeleteShoppingListButton';
import { NotifyWhenAvailableDialog } from '../../components/inventory/NotifyWhenAvailableDialog';
import { RemoveMemberButton } from '../../components/account/RemoveMemberButton';
import { RevokeInvitationButton } from '../../components/account/RevokeInvitationButton';
import { ModalDialog, ModalDialogAction, ModalDialogClose } from '../../components/ModalDialog';
import { findElement, findElements } from './element-tree';

/**
 * Issue #804 — moving the three dialogs onto `ModalDialog` keeps what their
 * actions do: confirming a clear or a delete still dispatches the server
 * action with the list's id, cancelling dispatches nothing, and the
 * notify-when-available form still posts to the backend on the page's channel.
 *
 * No DOM in this harness (SSR-test convention), so each component is called as
 * a function with its hooks stubbed, and the handler on the element it returns
 * is invoked directly.
 */

const setters: Array<ReturnType<typeof vi.fn>> = [];
/** Values the next `useState` calls take instead of their initial ones, in call order. */
let seeded: unknown[] = [];

vi.mock('react', async () => {
  const actual = await vi.importActual<typeof import('react')>('react');
  return {
    ...actual,
    useState: <S,>(initial: S | (() => S)) => {
      const setter = vi.fn();
      setters.push(setter);
      if (seeded.length > 0) return [seeded.shift(), setter];
      return [typeof initial === 'function' ? (initial as () => S)() : initial, setter];
    },
    useTransition: () => [false, (fn: () => unknown): void => void fn()],
    useRef: <T,>(initial: T) => ({ current: initial }),
    useEffect: () => undefined,
    useId: () => ':n:',
    // `useTranslator` (spec 206): no provider here, so a context reads its default.
    useContext: <T,>(context: { _currentValue: T }) => context._currentValue,
    useMemo: <T,>(make: () => T) => make(),
  };
});

type El = ReactElement<Record<string, unknown>>;

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** The `ModalDialogClose` buttons in the dialog's footer. */
function footerCloses(tree: unknown): El[] {
  const dialog = findElement(tree, (el) => el.type === ModalDialog);
  return findElements(dialog.props.footer, (el) => el.type === ModalDialogClose);
}

function byClass(buttons: El[], cls: string): El {
  const found = buttons.find((b) => String(b.props.className).split(' ').includes(cls));
  if (!found) throw new Error(`no button with class ${cls}`);
  return found;
}

/** The dialog's confirm: the `ModalDialogAction` in its footer. */
function confirmOf(tree: unknown): El {
  const dialog = findElement(tree, (el) => el.type === ModalDialog);
  return findElement(dialog.props.footer, (el) => el.type === ModalDialogAction);
}

afterEach(() => {
  setters.length = 0;
  seeded = [];
  vi.unstubAllGlobals();
});

describe('ClearListButton — the action still runs (issue #804)', () => {
  it('confirming dispatches clearAction with the list id', async () => {
    const clearAction = vi.fn(async (_fd: FormData): Promise<void> => undefined);
    const tree = ClearListButton({ listId: 'l1', locale: 'en-US', clearAction });
    const confirm = confirmOf(tree);
    expect(confirm.props.pendingLabel).toBe('Clearing…');
    await (confirm.props.action as () => Promise<void>)();
    expect(clearAction).toHaveBeenCalledOnce();
    expect(clearAction.mock.calls[0]![0].get('listId')).toBe('l1');
  });

  it('says so in the dialog when the clear fails, so it can be retried', () => {
    // A transport failure: the action's own failures redirect with `?error=`.
    const tree = ClearListButton({ listId: 'l1', locale: 'en-US', clearAction: vi.fn() });
    (confirmOf(tree).props.onError as (e: unknown) => void)(new Error('network down'));
    expect(setters.some((s) => s.mock.calls.some((c) => c[0] === true))).toBe(true);
    seeded = [true];
    const failed = ClearListButton({ listId: 'l1', locale: 'en-US', clearAction: vi.fn() });
    const status = findElement(failed, (el) => el.props.role === 'status');
    expect(JSON.stringify(status.props.children)).toContain('Could not clear the list.');
  });

  it('cancelling only closes', () => {
    const clearAction = vi.fn();
    const tree = ClearListButton({ listId: 'l1', locale: 'en-US', clearAction });
    expect(byClass(footerCloses(tree), 'btn--outline').props.onClick).toBeUndefined();
    expect(clearAction).not.toHaveBeenCalled();
  });
});

describe('DeleteShoppingListButton — the action still runs (issue #804)', () => {
  it('confirming dispatches deleteAction with the list id', async () => {
    const deleteAction = vi.fn(async (_fd: FormData): Promise<void> => undefined);
    const tree = DeleteShoppingListButton({ listId: 'l9', listName: 'Site A', locale: 'en-US', deleteAction });
    const confirm = confirmOf(tree);
    expect(confirm.props.pendingLabel).toBe('Deleting…');
    await (confirm.props.action as () => Promise<void>)();
    expect(deleteAction).toHaveBeenCalledOnce();
    expect(deleteAction.mock.calls[0]![0].get('id')).toBe('l9');
  });

  it('says so in the dialog when the delete fails, so it can be retried', () => {
    seeded = [true];
    const failed = DeleteShoppingListButton({ listId: 'l9', listName: 'Site A', locale: 'en-US', deleteAction: vi.fn() });
    const status = findElement(failed, (el) => el.props.role === 'status');
    expect(JSON.stringify(status.props.children)).toContain('Could not delete the list.');
  });

  it('cancelling only closes', () => {
    const tree = DeleteShoppingListButton({ listId: 'l9', listName: 'Site A', locale: 'en-US', deleteAction: vi.fn() });
    expect(byClass(footerCloses(tree), 'btn--outline').props.onClick).toBeUndefined();
  });
});

describe('RemoveMemberButton — removal waits for the confirm (issue #1178)', () => {
  const props = (removeAction: (fd: FormData) => Promise<void> | void) => ({
    memberId: 'acc-2',
    memberName: 'Piotr Kowalski',
    memberEmail: 'piotr@acme.example',
    locale: 'en-US',
    removeAction,
  });

  it('confirming dispatches removeAction with the member id', async () => {
    const removeAction = vi.fn(async (_fd: FormData): Promise<void> => undefined);
    const confirm = confirmOf(RemoveMemberButton(props(removeAction)));
    expect(confirm.props.pendingLabel).toBe('Removing…');
    await (confirm.props.action as () => Promise<void>)();
    expect(removeAction).toHaveBeenCalledOnce();
    expect(removeAction.mock.calls[0]![0].get('memberId')).toBe('acc-2');
  });

  it('dispatches nothing when the dialog only opens or is cancelled', () => {
    const removeAction = vi.fn();
    const tree = RemoveMemberButton(props(removeAction));
    expect(byClass(footerCloses(tree), 'btn--outline').props.onClick).toBeUndefined();
    expect(removeAction).not.toHaveBeenCalled();
  });

  it('says so in the dialog when the request fails, so it can be retried', () => {
    seeded = [true];
    const failed = RemoveMemberButton(props(vi.fn()));
    const status = findElement(failed, (el) => el.props.role === 'status');
    expect(JSON.stringify(status.props.children)).toContain('Could not remove the member.');
  });
});

describe('RevokeInvitationButton — revoking waits for the confirm (issue #1214)', () => {
  const props = (revokeAction: (fd: FormData) => Promise<void> | void) => ({
    invitationId: 'inv-7',
    email: 'anna@acme.example',
    locale: 'en-US',
    revokeAction,
  });

  it('confirming dispatches revokeAction with the invitation id', async () => {
    const revokeAction = vi.fn(async (_fd: FormData): Promise<void> => undefined);
    const confirm = confirmOf(RevokeInvitationButton(props(revokeAction)));
    expect(confirm.props.pendingLabel).toBe('Revoking…');
    await (confirm.props.action as () => Promise<void>)();
    expect(revokeAction).toHaveBeenCalledOnce();
    expect(revokeAction.mock.calls[0]![0].get('invitationId')).toBe('inv-7');
  });

  it('dispatches nothing when the dialog only opens or is cancelled', () => {
    const revokeAction = vi.fn();
    const tree = RevokeInvitationButton(props(revokeAction));
    expect(byClass(footerCloses(tree), 'btn--outline').props.onClick).toBeUndefined();
    expect(revokeAction).not.toHaveBeenCalled();
  });

  it('says so in the dialog when the request fails, so it can be retried', () => {
    const tree = RevokeInvitationButton(props(vi.fn()));
    (confirmOf(tree).props.onError as (e: unknown) => void)(new Error('network down'));
    expect(setters.some((s) => s.mock.calls.some((c) => c[0] === true))).toBe(true);
    seeded = [true];
    const failed = RevokeInvitationButton(props(vi.fn()));
    const status = findElement(failed, (el) => el.props.role === 'status');
    expect(JSON.stringify(status.props.children)).toContain('Could not revoke the invitation.');
  });
});

describe('NotifyWhenAvailableDialog — the form still submits (issue #804)', () => {
  const labels = {
    cta: 'Notify',
    dialogTitle: 'Get notified',
    emailLabel: 'Email',
    submit: 'Notify me',
    submitting: 'Subscribing…',
    success: 'Done',
    errorGeneric: 'Could not subscribe.',
    cancel: 'Cancel',
    close: 'Close',
  };

  it('posts the subscription on the page’s channel', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);
    const tree = NotifyWhenAvailableDialog({
      productId: 'p1',
      variantId: 'v1',
      defaultEmail: 'buyer@example.com',
      salesChannelCode: 'b2b-pl',
      labels,
    });
    const form = findElement(tree, (el) => el.type === 'form');
    const event = { preventDefault: vi.fn() };
    (form.props.onSubmit as (e: unknown) => void)(event);
    await flush();

    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/api\/v1\/storefront\/inventory\/notify-when-available$/);
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('include');
    expect((init.headers as Record<string, string>)['X-Sales-Channel']).toBe('b2b-pl');
    expect(JSON.parse(String(init.body))).toEqual({ productId: 'p1', email: 'buyer@example.com', variantId: 'v1' });
    // The success flag was raised: some state setter received `true` after the post.
    expect(setters.some((s) => s.mock.calls.some((c) => c[0] === true))).toBe(true);
  });

  it('reports the backend’s message when the post is refused', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: { message: 'Too many requests' } }), { status: 429 })),
    );
    const tree = NotifyWhenAvailableDialog({ productId: 'p1', salesChannelCode: 'b2b-pl', labels });
    (findElement(tree, (el) => el.type === 'form').props.onSubmit as (e: unknown) => void)({ preventDefault: vi.fn() });
    await flush();
    expect(setters.some((s) => s.mock.calls.some((c) => c[0] === 'Too many requests'))).toBe(true);
  });

  it('labels the one button left after a sign-up "Close" (PR #837)', () => {
    // email, submitting, success
    seeded = ['buyer@example.com', false, true];
    const tree = NotifyWhenAvailableDialog({ productId: 'p1', salesChannelCode: 'b2b-pl', labels });
    const closes = footerCloses(tree);
    expect(closes).toHaveLength(1);
    expect(closes[0]!.props.children).toBe('Close');
  });
});

