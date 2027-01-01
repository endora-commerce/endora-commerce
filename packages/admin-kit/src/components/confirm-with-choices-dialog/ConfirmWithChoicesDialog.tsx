import { useCallback, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useTranslation } from '../../i18n/useTranslation.js';
import { ApiError, SaveSessionProvider, useSaveSession } from '../../lib/index.js';
import type { SaveOutcomePart, SavePart, SaveSessionValue } from '../../lib/index.js';
import type { AdminZoneSettlement } from '../../zones/index.js';
import { ConfirmDialog } from '../confirm-dialog/ConfirmDialog.js';

/** What the dialog says at one point of its life. */
export interface ConfirmWithChoicesTexts {
  readonly title: ReactNode;
  readonly message: ReactNode;
}

export interface ConfirmWithChoicesDialogProps {
  /** The record the action is about; another one starts the dialog over. */
  readonly recordId: string;
  /** The module whose screen asks. */
  readonly hostModule: string;
  /** The question before the action. */
  readonly question: ConfirmWithChoicesTexts & {
    readonly confirmLabel: ReactNode;
    /** Confirms although a contributed question is missing. */
    readonly confirmAnywayLabel: ReactNode;
  };
  /** Said once the action is done and a choice beside it is not; the confirm button is then *Retry*. */
  readonly partial: ConfirmWithChoicesTexts & {
    readonly failed: (label: string, reason: string) => string;
  };
  /** What is said about contributed questions that did not load: `null`, still loading; else the modules'. */
  readonly questionsMissing: (modules: readonly string[] | null) => ReactNode;
  /** The action as a part of the save, for its own refusals. */
  readonly actionLabel: string;
  /** The action. A throw refuses it: no choice is written, and the dialog says why. */
  readonly action: () => Promise<void>;
  /** Said where a refusal carries no sentence of its own. */
  readonly actionFailed: string;
  /** The host's zone of contributed questions, mounted with the dialog's own save session. */
  readonly choices: (zone: {
    readonly saveSession: SaveSessionValue['handle'];
    readonly onSettled: (settled: AdminZoneSettlement) => void;
  }) => ReactNode;
  /** Closed with the action not done. */
  readonly onCancel: () => void;
  /** Closed with the action done, whatever became of the choices beside it. */
  readonly onDone: () => void;
  /** Focused when the dialog closes instead of the opener. */
  readonly finalFocusRef?: RefObject<HTMLElement | null> | undefined;
}

/** How long a confirm waits for the code of the contributed questions before it says they are missing. */
const QUESTIONS_WAIT_MS = 10_000;

/**
 * The question before an action that ends something, and beside it what other modules ask to end
 * with it (issues #3099 and #3115).
 *
 * The dialog is a save session of its own: the action is the host's blocking part, so a refused
 * action runs no choice, and every choice is written after it by the module that contributed it.
 * A choice that fails leaves the dialog open and says so; *Retry* then runs only what is left,
 * because the action is already done.
 *
 * A contributed question is code that loads after the dialog opened. A confirm waits for it, and
 * where it does not arrive the dialog says so and does nothing until the operator confirms again.
 */
export function ConfirmWithChoicesDialog(props: ConfirmWithChoicesDialogProps): ReactNode {
  return (
    <SaveSessionProvider resetKey={props.recordId} hostModule={props.hostModule}>
      <Dialog {...props} />
    </SaveSessionProvider>
  );
}

function Dialog({
  question,
  partial,
  questionsMissing,
  actionLabel,
  action,
  actionFailed,
  choices,
  hostModule,
  onCancel,
  onDone,
  finalFocusRef,
}: ConfirmWithChoicesDialogProps): ReactNode {
  const tCore = useTranslation('core');
  const session = useSaveSession();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [problems, setProblems] = useState<readonly SaveOutcomePart[]>([]);
  // The modules whose question did not load; `undefined` until the dialog has said it.
  const [missing, setMissing] = useState<readonly string[] | null | undefined>(undefined);
  const settlement = useRef<AdminZoneSettlement | null>(null);
  const waiting = useRef<((settled: AdminZoneSettlement) => void) | null>(null);
  const onSettled = useCallback((settled: AdminZoneSettlement): void => {
    settlement.current = settled;
    setMissing(settled.failed.length === 0 ? undefined : settled.failed);
    waiting.current?.(settled);
  }, []);
  const questionsSettled = (): Promise<AdminZoneSettlement | null> => {
    if (settlement.current !== null) return Promise.resolve(settlement.current);
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), QUESTIONS_WAIT_MS);
      waiting.current = (settled): void => {
        clearTimeout(timer);
        resolve(settled);
      };
    });
  };

  const actionPart: SavePart = {
    id: `${hostModule}:action`,
    label: actionLabel,
    blocking: true,
    validate: () => Promise.resolve({ fields: {} }),
    save: async () => {
      try {
        await action();
      } catch (err) {
        throw err instanceof ApiError ? err : new Error(actionFailed);
      }
      setDone(true);
    },
  };

  const run = async (): Promise<void> => {
    setBusy(true);
    setProblems([]);
    if (!done && missing === undefined) {
      const settled = await questionsSettled();
      if (settled === null || settled.failed.length > 0) {
        setMissing(settled?.failed ?? null);
        setBusy(false);
        return;
      }
    }
    const outcome = await session.run(done ? null : actionPart);
    setBusy(false);
    if (outcome.result === 'saved') onDone();
    else setProblems(outcome.parts.filter((part) => part.result === 'refused' || part.result === 'failed'));
  };

  const describe = (part: SaveOutcomePart): string => {
    const reason = part.message ?? actionFailed;
    return done ? partial.failed(part.label, reason) : reason;
  };

  return (
    <ConfirmDialog
      title={done ? partial.title : question.title}
      message={
        <div className="space-y-3">
          <p>{done ? partial.message : question.message}</p>
          {/* Every choice is locked while it is being written; an answer that changes is judged anew. */}
          <fieldset disabled={busy} className="min-w-0 empty:hidden" onChange={(): void => setProblems([])}>
            {choices({ saveSession: session.handle, onSettled })}
          </fieldset>
        </div>
      }
      confirmLabel={
        done
          ? tCore('common.action.retry')
          : missing === undefined
            ? question.confirmLabel
            : question.confirmAnywayLabel
      }
      {...(done ? { cancelLabel: tCore('common.action.close') } : {})}
      destructive={!done}
      busy={busy}
      error={
        problems.length > 0
          ? problems.map((part) => (
              <span key={part.id} className="block">
                {describe(part)}
              </span>
            ))
          : missing !== undefined && !done
            ? questionsMissing(missing)
            : null
      }
      finalFocusRef={finalFocusRef}
      onConfirm={(): void => void run()}
      onCancel={done ? onDone : onCancel}
    />
  );
}
