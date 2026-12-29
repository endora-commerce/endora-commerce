import { useCallback, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Loader2 } from 'lucide-react';
import { Button } from '../../ui/button.js';
import { useTranslation } from '../../i18n/useTranslation.js';
import { ModalDialog, type ModalDialogLayer } from '../modal-dialog/ModalDialog.js';

/**
 * A yes/no question asked in the admin's own dialog rather than the browser's
 * native `confirm()` (issue #313).
 *
 * Built on {@link ModalDialog}, so it inherits the accessible name, the focus
 * trap, Escape and the scrim as *Cancel*, and focus returned to the opener. The
 * question is the dialog's description (`aria-describedby`), read with the title
 * when focus enters. A **destructive** question opens with focus on *Cancel*,
 * so Enter on a dialog opened by accident keeps the data — the destructive
 * answer has to be chosen, not defaulted into; any other question opens on the
 * confirm button, as the native dialog did.
 *
 * It renders into `document.body` through a portal, so a call site may sit
 * anywhere — inside a table row or a list item — without nesting a `<div>`
 * where the markup does not allow one.
 *
 * Two ways to use it: controlled, as `<ConfirmDialog …/>`, by a screen that runs
 * the action itself and wants the dialog to stay open with a `busy` state and
 * an `error` while the request is in flight; or through
 * {@link useConfirmDialog}, whose `await confirm({…})` is the drop-in for a
 * `window.confirm(…)` that guards an action — and which, handed the request as
 * {@link ConfirmActionOptions.action}, runs it inside the dialog with the same
 * busy state and error (issue #1464).
 */
export interface ConfirmOptions {
  /** The dialog's title. Defaults to the core bundle's `common.confirm.title`. */
  title?: ReactNode;
  /** The question, naming the object and the consequence. */
  message: ReactNode;
  /** The confirm button's label. Defaults to `common.action.confirm`. */
  confirmLabel?: ReactNode;
  /** The cancel button's label. Defaults to `common.action.cancel`. */
  cancelLabel?: ReactNode;
  /** Styles the confirm button as destructive and opens with focus on *Cancel*. */
  destructive?: boolean;
  /**
   * Where focus goes once the question is answered **yes** — for an action that removes the
   * control that asked it (a row's *Remove*), whose opener would otherwise leave focus on
   * `body`. An element, a ref, or a resolver; it is resolved once, the moment the dialog closes
   * on a confirmed answer (with an `action`, after it succeeded), while the removed row is
   * still on screen — so point at a neighbour that outlives it: the next row, the section's
   * *Add*. Unresolved (`null`, a detached element) or on Cancel, focus returns to the opener.
   * Only {@link useConfirmDialog} reads it; the controlled dialog takes `finalFocusRef`.
   */
  returnFocusTo?: ConfirmFocusTarget | undefined;
}

/** What {@link ConfirmOptions.returnFocusTo} accepts. */
export type ConfirmFocusTarget =
  | HTMLElement
  | RefObject<HTMLElement | null>
  | (() => HTMLElement | null | undefined);

/**
 * A question whose answer is a request: `confirm` runs `action` with the dialog
 * still open — busy, so neither a second press, Cancel, Escape nor the scrim can
 * interrupt it, while focus stays on the button pressed — and
 * resolves `true` once it succeeds. A throw keeps the dialog open with
 * `describeError(err)` as its error, so the operator can retry or cancel where
 * they are looking; Cancel then resolves `false`. The caller words the error,
 * because only it knows which of its request's failures to name.
 */
export interface ConfirmActionOptions extends ConfirmOptions {
  action: () => Promise<unknown>;
  describeError: (err: unknown) => ReactNode;
}

export interface ConfirmDialogProps extends Omit<ConfirmOptions, 'returnFocusTo'> {
  onConfirm: () => void;
  /** Cancel, Escape and the scrim. */
  onCancel: () => void;
  /**
   * While `true` both buttons, Escape and the scrim are inert. The buttons stay focusable and say
   * so (`aria-disabled`, and `aria-busy` on the confirm button), so focus stays where it was.
   */
  busy?: boolean;
  /** Shown inside the dialog, announced as an alert. */
  error?: ReactNode;
  /** Focused when the dialog closes instead of the opener — {@link ModalDialog}'s own prop. */
  finalFocusRef?: RefObject<HTMLElement | null> | undefined;
  /**
   * The stacking layer — {@link ModalDialog}'s own prop. `page` (the default) or `overlay`, for a
   * question asked from inside the fullscreen Page Builder, above Puck's 9999 action bar.
   */
  layer?: ModalDialogLayer | undefined;
}

export function ConfirmDialog(props: ConfirmDialogProps): ReactNode {
  const {
    title,
    message,
    confirmLabel,
    cancelLabel,
    destructive = false,
    onConfirm,
    onCancel,
    busy = false,
    error,
    finalFocusRef,
    layer = 'page',
  } = props;
  const t = useTranslation('core');
  const messageId = useId();
  const errorId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const hasError = error !== null && error !== undefined && error !== false && error !== '';
  // While busy the buttons stay focusable (`aria-disabled`, not `disabled`, which would drop the
  // focus of the button just pressed to the page — issue #2996), so the press is refused here, and
  // Escape and the scrim go through the same guard.
  const cancel = (): void => {
    if (!busy) onCancel();
  };
  const confirm = (): void => {
    if (!busy) onConfirm();
  };

  return createPortal(
    <ModalDialog
      title={title ?? t('common.confirm.title')}
      onClose={cancel}
      busy={busy}
      layer={layer}
      initialFocusRef={destructive ? cancelRef : confirmRef}
      {...(finalFocusRef ? { finalFocusRef } : {})}
      aria-describedby={hasError ? `${messageId} ${errorId}` : messageId}
      footer={
        <>
          <Button ref={cancelRef} type="button" variant="outline" onClick={cancel} aria-disabled={busy || undefined}>
            {cancelLabel ?? t('common.action.cancel')}
          </Button>
          <Button
            ref={confirmRef}
            type="button"
            variant={destructive ? 'destructive' : 'default'}
            onClick={confirm}
            aria-disabled={busy || undefined}
            aria-busy={busy || undefined}
          >
            {busy ? <Loader2 aria-hidden="true" className="motion-safe:animate-spin" /> : null}
            {confirmLabel ?? t('common.action.confirm')}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-sm">
        <div id={messageId}>{message}</div>
        {/* Mounted before it has text, so an error that arrives is announced. */}
        <p id={errorId} role="alert" className="text-destructive">
          {hasError ? error : null}
        </p>
      </div>
    </ModalDialog>,
    document.body,
  );
}

/** What {@link useConfirmDialog} takes once, for every question the screen asks. */
export interface UseConfirmDialogOptions {
  /**
   * The stacking layer every dialog it opens uses — see {@link ConfirmDialogProps.layer}. A screen
   * inside the Page Builder passes `overlay`; the default is `page`.
   */
  layer?: ModalDialogLayer | undefined;
}

export interface UseConfirmDialog {
  /**
   * Opens the dialog; resolves `true` on confirm — with an `action`, once it has
   * succeeded — and `false` on Cancel, Escape, the scrim or unmount.
   */
  confirm: (options: ConfirmOptions | ConfirmActionOptions) => Promise<boolean>;
  /** Render this once in the screen that calls `confirm`. */
  confirmDialog: ReactNode;
}

interface Pending {
  options: ConfirmOptions | ConfirmActionOptions;
  resolve: (ok: boolean) => void;
}

/** The element a {@link ConfirmFocusTarget} names now, or `null` when it names none still in the page. */
function resolveFocusTarget(target: ConfirmFocusTarget | undefined): HTMLElement | null {
  if (target === undefined) return null;
  const element = typeof target === 'function' ? target() : target instanceof HTMLElement ? target : target.current;
  return element?.isConnected ? element : null;
}

function hasAction(options: ConfirmOptions | ConfirmActionOptions): options is ConfirmActionOptions {
  return typeof (options as Partial<ConfirmActionOptions>).action === 'function';
}

/**
 * The promise-returning form of {@link ConfirmDialog}:
 *
 * ```tsx
 * const { confirm, confirmDialog } = useConfirmDialog();
 * …
 * if (!(await confirm({ message: t('x.deleteConfirm'), confirmLabel: tc('common.action.delete'), destructive: true }))) return;
 * …
 * return <>{…}{confirmDialog}</>;
 * ```
 *
 * A second `confirm` while one is open answers the first `false`. A question
 * still open when the screen unmounts is answered `false`, so no caller is left
 * awaiting forever.
 *
 * Focus returns to the opener on close. A confirmed action that removes the opener passes
 * `returnFocusTo` — see {@link ConfirmOptions.returnFocusTo} — so focus lands on a neighbour
 * rather than on `body` once the row is gone (WCAG 2.4.3).
 *
 * Asked from inside the fullscreen Page Builder, pass `useConfirmDialog({ layer: 'overlay' })`, so
 * the question opens above the builder's chrome like every other builder dialog.
 */
export function useConfirmDialog(options: UseConfirmDialogOptions = {}): UseConfirmDialog {
  const { layer = 'page' } = options;
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ReactNode>(null);
  const pendingRef = useRef<Pending | null>(null);
  // The question whose action is running — refuses a second press before `busy` has rendered.
  const runningRef = useRef<Pending | null>(null);
  // Read by the dialog's focus trap as it releases, which is the render after `settle`.
  const finalFocusRef = useRef<HTMLElement | null>(null);

  const settle = useCallback((ok: boolean): void => {
    const current = pendingRef.current;
    finalFocusRef.current = ok ? resolveFocusTarget(current?.options.returnFocusTo) : null;
    pendingRef.current = null;
    setPending(null);
    setBusy(false);
    setError(null);
    current?.resolve(ok);
  }, []);

  const confirm = useCallback(
    (options: ConfirmOptions | ConfirmActionOptions): Promise<boolean> =>
      new Promise<boolean>((resolve) => {
        pendingRef.current?.resolve(false);
        const next = { options, resolve };
        pendingRef.current = next;
        finalFocusRef.current = null;
        setBusy(false);
        setError(null);
        setPending(next);
      }),
    [],
  );

  const accept = useCallback(async (): Promise<void> => {
    const current = pendingRef.current;
    if (!current || runningRef.current === current) return;
    if (!hasAction(current.options)) {
      settle(true);
      return;
    }
    const { action, describeError } = current.options;
    runningRef.current = current;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      if (runningRef.current === current) runningRef.current = null;
      // Still the same question? A second `confirm` or an unmount answered it.
      if (pendingRef.current === current) {
        setBusy(false);
        setError(describeError(err));
      }
      return;
    }
    if (runningRef.current === current) runningRef.current = null;
    if (pendingRef.current === current) settle(true);
  }, [settle]);

  useEffect(
    () => (): void => {
      pendingRef.current?.resolve(false);
      pendingRef.current = null;
    },
    [],
  );

  const confirmDialog = pending ? (
    <ConfirmDialog
      title={pending.options.title}
      message={pending.options.message}
      confirmLabel={pending.options.confirmLabel}
      cancelLabel={pending.options.cancelLabel}
      destructive={pending.options.destructive ?? false}
      busy={busy}
      error={error}
      finalFocusRef={finalFocusRef}
      layer={layer}
      onConfirm={(): void => void accept()}
      onCancel={(): void => settle(false)}
    />
  ) : null;

  return { confirm, confirmDialog };
}
