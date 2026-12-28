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

/** What a part of a section's content says about its unsaved work. */
export type EditorSectionWorkState = 'clean' | 'dirty' | 'invalid';

interface WorkReporter {
  report(id: string, state: EditorSectionWorkState): void;
}

const WorkReporterContext = createContext<WorkReporter | null>(null);

/**
 * Tells the folding section around the caller whether its part holds unsaved (`dirty`) or
 * refused (`invalid`) work — `useSaveParticipant` does it for every participant. Nothing
 * outside a folding section.
 */
export function useEditorSectionWork(state: EditorSectionWorkState): void {
  const reporter = useContext(WorkReporterContext);
  const id = useId();
  useEffect(() => {
    reporter?.report(id, state);
  }, [reporter, id, state]);
  useEffect(() => () => reporter?.report(id, 'clean'), [reporter, id]);
}

export interface EditorSectionWorkProps {
  readonly dirty?: boolean;
  readonly invalid?: boolean;
}

/** `useEditorSectionWork` as an element, for a host section whose edits the host holds. */
export function EditorSectionWork({ dirty = false, invalid = false }: EditorSectionWorkProps): ReactNode {
  useEditorSectionWork(invalid ? 'invalid' : dirty ? 'dirty' : 'clean');
  return null;
}

/** Text, not a dot alone (WCAG 1.4.1): a folded section holds work the Save has not sent. */
function UnsavedHint(): ReactNode {
  const t = useTranslation('core');
  return (
    <span className="rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200">
      {t('form.unsavedChanges.hint')}
    </span>
  );
}

/** The event `revealEditorSections` dispatches; a folding section opens on it. */
const REVEAL_EVENT = 'editorsection:reveal';

/**
 * Opens every folded section around `target`, so it can take focus — call it before focusing a
 * control that may sit in a folded section (a refused field a Save summary points at).
 */
export function revealEditorSections(target: Element | null | undefined): void {
  target?.dispatchEvent(new CustomEvent(REVEAL_EVENT, { bubbles: true }));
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
  // A refused field is never hidden: the section opens while it holds one.
  const expanded = !folds || open || invalid;

  const root = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const node = root.current;
    if (!folds || node === null) return undefined;
    const reveal = (): void => setOpen(true);
    node.addEventListener(REVEAL_EVENT, reveal);
    return () => node.removeEventListener(REVEAL_EVENT, reveal);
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
        'space-y-3',
        divider && [
          '[[data-slot=editor-section][data-divider]+&]:border-t',
          '[[data-slot=editor-section][data-divider]+&]:pt-(--section-gap)',
        ],
        className,
      )}
    >
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <Heading
            id={headingId}
            className="text-(length:--fs-section-title) font-semibold leading-tight tracking-tight"
          >
            {folds ? (
              <button
                type="button"
                aria-expanded={expanded}
                aria-controls={bodyId}
                onClick={(): void => setOpen(!expanded)}
                className="-mx-1 inline-flex items-center gap-1.5 rounded-sm px-1 text-left hover:text-foreground/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <ChevronRight
                  aria-hidden="true"
                  className={cn('size-4 shrink-0 text-muted-foreground transition-transform', expanded && 'rotate-90')}
                />
                {title}
              </button>
            ) : (
              title
            )}
          </Heading>
          {folds && !expanded && unsaved ? (
            <div className="flex items-center gap-2">
              <UnsavedHint />
              {action ?? null}
            </div>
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
        <div id={bodyId} hidden={!expanded} className={cn('space-y-3', contentClassName)}>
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
