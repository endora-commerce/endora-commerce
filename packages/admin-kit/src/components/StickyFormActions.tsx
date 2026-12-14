import { Children, Fragment, cloneElement, isValidElement, useId, type ReactElement, type ReactNode } from 'react';
import { AlertCircle } from 'lucide-react';
import { cn } from '../lib/utils.js';
import { UnsavedChangesHint } from './unsaved-changes/UnsavedChangesGuard.js';

/**
 * The one fixed place of an editor's single Save — issue #1449 (UX audit 2026-11-17, DS-19),
 * on top of feature 180's one Save (`specs/180-one-save-zone-editors/`).
 *
 * Below 1024 px the bar is fixed to the bottom of the viewport, where the thumb already is
 * (Fitts); `.b2b-page:has(.b2b-sticky-form-actions)` pads the page so nothing hides under it.
 * At ≥ 1024 px it follows `desktop`:
 *
 * - **`inline`** (the default) — an ordinary row where it is mounted. Use it where the place
 *   itself stays in view: a `PageHeader`'s `actions`, a sticky scope bar.
 * - **`sticky`** — `position: sticky; bottom: 0` at the end of a long editor, so Save stays in
 *   view while the operator scrolls the form and settles at the end of it. Mount it as the
 *   **last child of the form (or the page wrapper) it commits**, outside every card and every
 *   zone panel the Save covers: a sticky box cannot leave its parent, and a Save drawn inside a
 *   panel reads as that panel's Save (Common Region).
 *
 * The structured slots lay out the hierarchy once:
 *
 * - **`primary`** — the one filled action, drawn **last** (Von Restorff, Jakob). The bar adds
 *   the `note` to its `aria-describedby`, keeping whatever description it already had.
 * - **`secondary`** — Cancel, Discard, Save draft: `outline` or `ghost`, before the primary.
 * - **`note`** — one muted line on what Save does ("The customer is notified"). With
 *   `noteDescribes="primary-and-disabled"` it also describes each **disabled** secondary — for a
 *   note that says why the actions are held back. An enabled secondary (Cancel) is never described.
 * - **`dirty`** — given, the kit's `UnsavedChangesHint` sits in the bar (Zeigarnik).
 * - **`dirtyCount`** — when supplied, takes precedence over `dirty` and shows a pluralised
 *   count while positive; zero keeps the hint mounted empty.
 * - **`error`** / **`status`** — the last save's refusal and outcome, beside the button that
 *   caused them (Proximity) rather than at the top of the page, out of view. A region exists
 *   once the prop is passed at all — `null` while there is nothing to say — and is then mounted
 *   empty from the first render, so the text that arrives is announced (WCAG 4.1.3);
 *   an error carries an icon as well as its words, never colour alone. While there is an
 *   error the status is not shown, so the bar never says "Saved" beside a refusal.
 *
 * `children` is the free layout of the callers that predate the slots, drawn after them.
 * `.b2b-sticky-form-actions` is unlayered CSS, so a utility in `className` does not override
 * its `display` or padding — lay out inside it instead.
 */
export interface StickyFormActionsProps {
  /** The one primary action, normally the Save submit button. */
  primary?: ReactNode;
  /** Secondary actions (Cancel, Discard, Save draft), drawn before the primary. */
  secondary?: ReactNode;
  /** One muted line on what the primary does; it also describes the primary. */
  note?: ReactNode;
  /**
   * Which actions the `note` describes: the primary (the default), or the primary and every
   * secondary that is `disabled` — when the note is the reason they are held back.
   */
  noteDescribes?: 'primary' | 'primary-and-disabled';
  /** Shows "Unsaved changes" while true; leave it out where the screen shows no such hint. */
  dirty?: boolean;
  /** Unsaved change count; takes precedence over `dirty`. Zero leaves the live region empty. */
  dirtyCount?: number;
  /** The last save's refusal, in an alert region inside the bar; pass `null` while there is none. */
  error?: ReactNode;
  /** The last save's outcome ("Saved"), in a status region inside the bar; `null` while there is none. */
  status?: ReactNode;
  /** The desktop placement — see the component's documentation. Defaults to `inline`. */
  desktop?: 'inline' | 'sticky';
  /** Free-form content, for callers that lay the bar out themselves. */
  children?: ReactNode;
  className?: string;
}

function isFilled(node: ReactNode): boolean {
  return node !== undefined && node !== null && node !== false && node !== '';
}

export function StickyFormActions(props: StickyFormActionsProps): ReactNode {
  const {
    primary,
    secondary,
    note,
    noteDescribes = 'primary',
    dirty,
    dirtyCount,
    error,
    status,
    desktop = 'inline',
    children,
    className,
  } = props;
  const noteId = useId();
  const structured =
    primary !== undefined ||
    secondary !== undefined ||
    note !== undefined ||
    dirty !== undefined ||
    dirtyCount !== undefined ||
    error !== undefined ||
    status !== undefined;
  const hasNote = isFilled(note);
  const hasError = isFilled(error);

  const describedByNote = (element: ReactElement<{ 'aria-describedby'?: string }>): ReactElement => {
    const own = element.props['aria-describedby'];
    return cloneElement(element, {
      'aria-describedby': own === undefined || own === '' ? noteId : `${own} ${noteId}`,
    });
  };
  let primaryNode: ReactNode = primary;
  if (hasNote && isValidElement(primary)) {
    primaryNode = describedByNote(primary as ReactElement<{ 'aria-describedby'?: string }>);
  }
  let secondaryNode: ReactNode = secondary;
  if (hasNote && noteDescribes === 'primary-and-disabled') {
    // A fragment of secondaries (Cancel and Save draft) is looked into.
    const describeDisabled = (node: ReactNode): ReactNode =>
      Children.map(node, (child) => {
        if (!isValidElement<{ disabled?: boolean; children?: ReactNode }>(child)) return child;
        if (child.type === Fragment) return describeDisabled(child.props.children);
        return child.props.disabled === true
          ? describedByNote(child as ReactElement<{ 'aria-describedby'?: string }>)
          : child;
      });
    secondaryNode = describeDisabled(secondary);
  }

  return (
    <div
      data-slot="sticky-form-actions"
      data-desktop={desktop}
      className={cn('b2b-sticky-form-actions', desktop === 'sticky' && 'b2b-sticky-form-actions--sticky', className)}
    >
      {structured ? (
        <div className="flex w-full flex-col gap-2 lg:flex-row lg:items-center lg:gap-3">
          <div className="flex min-w-0 flex-col gap-1 lg:mr-auto">
            {error === undefined ? null : (
              <div role="alert" className="text-sm font-medium text-destructive">
                {hasError ? (
                  <span className="flex items-start gap-1.5">
                    <AlertCircle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                    <span>{error}</span>
                  </span>
                ) : null}
              </div>
            )}
            {status === undefined ? null : (
              <p role="status" className="text-sm text-muted-foreground">
                {hasError ? null : status}
              </p>
            )}
            {dirty === undefined && dirtyCount === undefined ? null : (
              <UnsavedChangesHint dirty={dirty ?? false} {...(dirtyCount === undefined ? {} : { dirtyCount })} />
            )}
            {hasNote ? (
              <p id={noteId} className="text-xs text-muted-foreground">
                {note}
              </p>
            ) : null}
          </div>
          {/* Full-width, 44 px targets in the phone bar (Fitts); a right-aligned row on desktop. */}
          <div className="flex flex-wrap items-center gap-2 max-lg:*:min-h-11 max-lg:*:flex-1">
            {secondaryNode}
            {primaryNode}
          </div>
        </div>
      ) : null}
      {children}
    </div>
  );
}
