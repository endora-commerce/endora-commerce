import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type HTMLAttributes,
  type ReactNode,
} from 'react';
import { ChevronRight } from 'lucide-react';
import { useTranslation } from '../i18n/useTranslation.js';
import { cn } from '../lib/utils.js';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './card.js';
import { REVEAL_EVENT, WorkReporterContext, type EditorSectionWorkState, type WorkReporter } from './section-work.js';

export {
  EditorSectionWork,
  revealEditorSections,
  useEditorSectionWork,
  type EditorSectionWorkProps,
  type EditorSectionWorkState,
} from './section-work.js';

/**
 * How a section is drawn: `section` — a heading, an optional line and a rule
 * between it and the section before it, inside whatever card the page already
 * has — or `card`, its own `Card`, for a section that stands alone on a page.
 */
export type EditorSectionChrome = 'section' | 'card';

/** The heading an `EditorSection` renders. `h2` by default; never `h1`, which is `PageHeader`'s. */
export type EditorSectionHeading = 'h2' | 'h3' | 'h4' | 'h5' | 'h6';

/**
 * The chrome a section takes when its caller names none. `section` everywhere,
 * except under a mount that stands alone on a page — `<AdminZone chrome="card">`
 * — which sets it for the sections directly inside it.
 */
const ChromeContext = createContext<EditorSectionChrome>('section');

export interface EditorSectionChromeProviderProps {
  chrome: EditorSectionChrome;
  children: ReactNode;
}

/**
 * Sets the default chrome of the outermost `EditorSection`s below it — how a
 * mount (a zone at page level) says that what renders into it stands alone. A
 * section resets it for its own children, so a section inside a carded one is
 * never a card in a card.
 */
export function EditorSectionChromeProvider({ chrome, children }: EditorSectionChromeProviderProps): ReactNode {
  return <ChromeContext.Provider value={chrome}>{children}</ChromeContext.Provider>;
}

/** The default chrome a section would take here — for a composite that is not built on `EditorSection`. */
export function useEditorSectionChrome(): EditorSectionChrome {
  return useContext(ChromeContext);
}

/**
 * Whether the outermost sections below fold — set by a host for a long tab of independent
 * sections (Hick, Miller/Chunking), so that what other modules contribute folds with its own.
 * Reset for a section's children, so a section inside a folding one does not fold.
 */
const CollapseContext = createContext(false);

export interface EditorSectionCollapseProviderProps {
  children: ReactNode;
}

/**
 * Makes the outermost `EditorSection`s below it fold: each shows its heading, its line and its
 * action, and opens on its heading's button. A folded section's content stays mounted (a save
 * participant keeps its draft), it opens by itself while it holds an invalid field, and it says
 * so while it holds unsaved work. `revealEditorSections` opens the ones around a control.
 */
export function EditorSectionCollapseProvider({ children }: EditorSectionCollapseProviderProps): ReactNode {
  return <CollapseContext.Provider value>{children}</CollapseContext.Provider>;
}

/**
 * The attribute a panel puts on content its folded section must not hide, without announcing it
 * the way `role="alert"` would on every load — an overdrawn credit limit, say.
 */
export const SECTION_ATTENTION_ATTRIBUTE = 'data-section-attention';

/** Whether a folded body holds a refused field, content marked for attention, or an alert with text. */
function needsAttention(node: HTMLElement): boolean {
  if (node.querySelector(`[aria-invalid="true"], [${SECTION_ATTENTION_ATTRIBUTE}]`) !== null) return true;
  return [...node.querySelectorAll('[role="alert"]')].some((alert) => (alert.textContent ?? '').trim().length > 0);
}

/** Text, not a dot alone (WCAG 1.4.1): a folded section holds work the Save has not sent. */
function UnsavedHint({ id }: { id: string }): ReactNode {
  const t = useTranslation('core');
  return (
    <span
      id={id}
      className="relative z-10 inline-flex items-center rounded-md border border-[var(--warn)]/40 bg-[var(--warn-soft)] px-2 py-0.5 text-xs font-medium text-[var(--warn-soft-fg)]"
    >
      {t('form.unsavedChanges.hint')}
    </span>
  );
}

export interface EditorSectionProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  title: ReactNode;
  /** `h2` by default — a section of the page under its `h1`. `h3` inside a titled card or section. */
  as?: EditorSectionHeading;
  /** One line, muted, under the heading. Anything longer belongs in a `HelpTip` or the docs. */
  description?: ReactNode;
  /** A control beside the heading — an *Add*, a count. Not the editor's Save. */
  action?: ReactNode;
  /**
   * A rule above the section when it follows another section that divides.
   * `true` by default; `false` where the parent already separates its children
   * (a `divide-y` list) so the two rules do not stack.
   */
  divider?: boolean;
  /** `section` unless the mount says otherwise; `card` for a section that stands alone on a page. */
  chrome?: EditorSectionChrome;
  /** Classes for the wrapper of the children (`CardContent` under `chrome="card"`). */
  contentClassName?: string;
  /**
   * Whether the section folds; inherited from `EditorSectionCollapseProvider` when omitted.
   * Only a `section`-chrome section folds.
   */
  collapsible?: boolean;
  /** Whether a folding section starts open. `false` by default. */
  defaultOpen?: boolean;
  children?: ReactNode;
}

/**
 * One section of an editor (issue #1437, UX audit 2026-11-17 DS-03): a heading,
 * an optional one-line description, a divider, and the caller's children — on
 * the density tokens `Card` reads (`--fs-section-title`, `--fs-hint`,
 * `--section-gap`).
 *
 * **One card per editor tab, sections inside it.** A frame inside a card is a
 * defect unless it is a field (Common Region): a bordered region reads as a
 * separate object, so a card of sections inside a card reads as two screens. The
 * section therefore draws no border, and separates itself from the section
 * before it with one rule. `chrome="card"` is for the section that has no card
 * around it — a panel standing alone on a page.
 *
 * The region is a `<section>` labelled by its heading and described by its
 * description, so a screen reader's landmark list names it (WCAG 2.2 SC 1.3.1).
 */
export function EditorSection({
  title,
  as = 'h2',
  description,
  action,
  divider = true,
  chrome,
  className,
  contentClassName,
  collapsible,
  defaultOpen = false,
  children,
  id,
  ...rest
}: EditorSectionProps): ReactNode {
  const inherited = useContext(ChromeContext);
  const inheritedFold = useContext(CollapseContext);
  const resolved = chrome ?? inherited;
  const folds = resolved === 'section' && (collapsible ?? inheritedFold);
  const generated = useId();
  const headingId = `${id ?? generated}-title`;
  const descriptionId = description ? `${id ?? generated}-description` : undefined;
  const bodyId = `${id ?? generated}-body`;
  const hintId = `${id ?? generated}-unsaved`;
  const Heading = as;

  const [open, setOpen] = useState(defaultOpen);
  const [work, setWork] = useState<ReadonlyMap<string, EditorSectionWorkState>>(new Map());
  const report = useCallback((part: string, state: EditorSectionWorkState) => {
    setWork((current) => {
      if ((current.get(part) ?? 'clean') === state) return current;
      const next = new Map(current);
      if (state === 'clean') next.delete(part);
      else next.set(part, state);
      return next;
    });
  }, []);
  const reporter = useMemo<WorkReporter>(() => ({ report }), [report]);
  const invalid = [...work.values()].includes('invalid');
  const unsaved = work.size > 0;
  // Refused work opens the section, and it stays open while the operator fixes it: the first edit
  // clears the refusal, and folding then would hide the control that has focus.
  useEffect(() => {
    if (invalid) setOpen(true);
  }, [invalid]);
  const expanded = !folds || open;

  const root = useRef<HTMLElement | null>(null);
  const body$ = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const node = root.current;
    if (!folds || node === null) return undefined;
    const reveal = (): void => setOpen(true);
    node.addEventListener(REVEAL_EVENT, reveal);
    return () => node.removeEventListener(REVEAL_EVENT, reveal);
  }, [folds]);
  // What the section's content says out loud is never folded away: a refused field (marked
  // `aria-invalid`), content marked with `data-section-attention` (an overdrawn credit limit) or an
  // alert with text (a load error) opens it, whichever module rendered it. It opens when the
  // attention begins, not on every later change: an operator who folds it again while the alert
  // is still there has chosen to.
  useEffect(() => {
    const node = body$.current;
    if (!folds || node === null || typeof MutationObserver === 'undefined') return undefined;
    let attending = false;
    const check = (): void => {
      const now = needsAttention(node);
      if (now && !attending) setOpen(true);
      attending = now;
    };
    check();
    const observer = new MutationObserver(check);
    observer.observe(node, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['aria-invalid', 'role', SECTION_ATTENTION_ATTRIBUTE],
    });
    return () => observer.disconnect();
  }, [folds]);

  // Children are not under the mount any more: a section inside this one is a section, and does
  // not fold.
  const inner = (
    <ChromeContext.Provider value="section">
      <CollapseContext.Provider value={false}>{children}</CollapseContext.Provider>
    </ChromeContext.Provider>
  );
  const body = folds ? <WorkReporterContext.Provider value={reporter}>{inner}</WorkReporterContext.Provider> : inner;

  if (resolved === 'card') {
    return (
      <Card
        {...rest}
        id={id}
        role="region"
        aria-labelledby={headingId}
        aria-describedby={descriptionId}
        className={className}
      >
        <CardHeader>
          <div className="flex items-start justify-between gap-2">
            <CardTitle as={as} id={headingId}>
              {title}
            </CardTitle>
            {action ?? null}
          </div>
          {description ? <CardDescription id={descriptionId}>{description}</CardDescription> : null}
        </CardHeader>
        <CardContent className={cn('space-y-3', contentClassName)}>{body}</CardContent>
      </Card>
    );
  }

  return (
    <section
      // The heading labels the region unless the caller names it otherwise (`Section` passes
      // `aria-labelledby={undefined}`, so a host's own labelled wrapper is not a second region).
      aria-labelledby={headingId}
      aria-describedby={descriptionId}
      {...rest}
      ref={root}
      id={id}
      data-slot="editor-section"
      data-divider={divider ? '' : undefined}
      className={cn(
        // A folded section is its header alone: no gap under it for the hidden body.
        expanded && 'space-y-3',
        divider && [
          '[[data-slot=editor-section][data-divider]+&]:border-t',
          '[[data-slot=editor-section][data-divider]+&]:pt-(--section-gap)',
        ],
        className,
      )}
    >
      <div className="space-y-1">
        <div className={cn('flex items-center justify-between gap-2', folds && 'relative')}>
          <Heading
            id={headingId}
            className="text-(length:--fs-section-title) font-semibold leading-tight tracking-tight"
          >
            {folds ? (
              // The whole header row is the target (Fitts, WCAG 2.5.8): the button's `after:` layer
              // stretches over it, and the action and the hint sit above that layer.
              <button
                type="button"
                aria-expanded={expanded}
                aria-controls={bodyId}
                aria-describedby={!expanded && unsaved ? hintId : undefined}
                onClick={(): void => setOpen(!expanded)}
                className="-mx-1 inline-flex min-h-8 items-center gap-1.5 rounded-sm px-1 text-left after:absolute after:inset-0 after:rounded-md hover:after:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:min-h-11"
              >
                <ChevronRight
                  aria-hidden="true"
                  className={cn('size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none', expanded && 'rotate-90')}
                />
                {title}
              </button>
            ) : (
              title
            )}
          </Heading>
          {folds && !expanded && unsaved ? (
            <div className="flex items-center gap-2">
              <UnsavedHint id={hintId} />
              {action ? <div className="relative z-10">{action}</div> : null}
            </div>
          ) : folds && action ? (
            <div className="relative z-10">{action}</div>
          ) : (
            (action ?? null)
          )}
        </div>
        {description ? (
          <p id={descriptionId} className="text-(length:--fs-hint) text-muted-foreground">
            {description}
          </p>
        ) : null}
      </div>
      {folds ? (
        // Hidden, not unmounted: a participant keeps its draft and its fields their values.
        <div ref={body$} id={bodyId} hidden={!expanded} className={contentClassName ?? 'space-y-3'}>
          {body}
        </div>
      ) : contentClassName ? (
        <div className={contentClassName}>{body}</div>
      ) : (
        body
      )}
    </section>
  );
}
