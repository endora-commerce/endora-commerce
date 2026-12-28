import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { PanelRightClose, PanelRightOpen } from 'lucide-react';
import { Button, Card, CardContent, CardHeader, CardTitle } from '@endora-commerce/admin-kit/ui';
import { useUnsavedChangesGuard } from '@endora-commerce/admin-kit/components';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { cn, usePageBuilderSettingsPanelPreference } from '@endora-commerce/admin-kit/lib';
import type { AdminPanelWidthClass } from '@endora-commerce/contracts';

/**
 * Where the browser used to keep the operator's last choice about the settings
 * panel, one value for everybody who used it. The choice now belongs to the
 * signed-in administrator, on the server (issue #482). The old value does not
 * say who made it, so it is dropped rather than carried over, and removed when
 * an editor opens.
 *
 * @deprecated Nothing writes or reads this slot any more; it is only removed.
 */
export const PAGE_BUILDER_EDITOR_SETTINGS_STORAGE_KEY = 'b2b-admin.cms-editor.settings-panel';

/**
 * The width from which the settings panel is a column beside the Page Builder;
 * below it the panel is a sheet laid over the canvas's inline end (issue #1511).
 * The classes below spell the same number as `min-[1800px]:` and
 * `max-[1799px]:` — Tailwind reads class names as literals, so they are kept in
 * step by hand.
 *
 * Not the `2xl` breakpoint (1536px): with the admin navigation, the 20rem
 * panel and the builder's own two side panels, a 1536px viewport leaves the
 * canvas under 300px, and up to about 1780px the builder's toolbar does not
 * fit on one row — its title is clipped by the buttons either side of it.
 */
export const PAGE_BUILDER_EDITOR_TWO_COLUMN_MIN_WIDTH = 1800;

/** Which of the two remembered choices this screen has: beside the builder, or over it. */
function currentWidthClass(): AdminPanelWidthClass {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return 'wide';
  return window.matchMedia(`(min-width: ${PAGE_BUILDER_EDITOR_TWO_COLUMN_MIN_WIDTH}px)`).matches
    ? 'wide'
    : 'narrow';
}

function removeBrowserValue(): void {
  try {
    window.localStorage.removeItem(PAGE_BUILDER_EDITOR_SETTINGS_STORAGE_KEY);
  } catch {
    /* storage disabled or absent — nothing to remove */
  }
}

export interface PageBuilderEditorSettingsPanel {
  /** Whether the settings panel is showing. */
  open: boolean;
  /** The operator's own choice: flips the panel and remembers it. */
  toggle: () => void;
  /**
   * The screen's choice: open the panel because something in it needs the
   * operator — a save refused over a name, a code or a scope. Deliberately not
   * remembered, so being shown an error never rewrites a preference.
   */
  reveal: () => void;
  /** Bumped by every `reveal`, so the layout can bring the panel into view. */
  revealCount: number;
}

/**
 * State of the settings panel beside the Page Builder.
 *
 * The operator's choice is remembered for them, on every device, separately for
 * the screens where the panel stands beside the builder and those where it lies
 * over it (issue #482): one slot per administrator for **every** Page Builder
 * editor, because it is a preference about the editing surface, not about pages
 * as opposed to posts. Without a session above it nothing is remembered and the
 * panel still works. Until they make a choice it is open where there is room
 * for it beside the builder and closed where there is not.
 *
 * What is remembered is read **once**, when the editor opens. Preferences that
 * load late, a choice made on another device, or a window resized across the
 * boundary therefore never move a panel somebody is working beside. A new entity opens it regardless: nothing can be saved
 * without a name and a scope, so hiding those fields first would only make the
 * operator go and find them.
 */
export function usePageBuilderEditorSettingsPanel(isNew: boolean): PageBuilderEditorSettingsPanel {
  const preference = usePageBuilderSettingsPanelPreference();
  const [open, setOpen] = useState<boolean>(() => {
    if (isNew) return true;
    const widthClass = currentWidthClass();
    const remembered = preference.read(widthClass);
    return remembered === null ? widthClass === 'wide' : remembered === 'open';
  });
  const [revealCount, setRevealCount] = useState(0);

  useEffect(removeBrowserValue, []);

  // The router reuses an editor instance across `/:id` → `/new`.
  useEffect(() => {
    if (isNew) setOpen(true);
  }, [isNew]);

  const toggle = useCallback((): void => {
    const next = !open;
    preference.save(currentWidthClass(), next ? 'open' : 'closed');
    setOpen(next);
  }, [open, preference]);

  const reveal = useCallback((): void => {
    setOpen(true);
    setRevealCount((count) => count + 1);
  }, []);

  return useMemo(
    () => ({ open, toggle, reveal, revealCount }),
    [open, toggle, reveal, revealCount],
  );
}

export interface PageBuilderEditorLayoutProps {
  /** The page header and whatever is announced under it — the save result, a refusal. */
  header: ReactNode;
  /**
   * What the canvas is edited **under**, on the row directly above it: the
   * content-language tabs, and anything else that says which content is on the
   * canvas or is part of composing it (an e-mail's subject). Never put away.
   */
  canvasBar?: ReactNode | undefined;
  /**
   * The canvas. `null` says the entity has **no canvas yet** — a blog post
   * cannot be given content before it exists — and then the settings are the
   * page: shown in full, with no control to hide them, because there is
   * nothing to give the room to.
   */
  builder: ReactNode | null;
  /** What is composed on the canvas, when "Page Builder" is not the best name for it. */
  builderLabel?: string | undefined;
  /**
   * The groups that describe the entity rather than compose it, each an
   * `EditorSection` with an `h3` title: the layout draws the **one** card they
   * share (issue #1511, Common Region), so a group is never a card of its own.
   * Omit — together with `settingsPanel` — on a screen that has none, and the
   * canvas simply has the page.
   */
  settings?: ReactNode | undefined;
  settingsPanel?: PageBuilderEditorSettingsPanel | undefined;
  /**
   * Issue #1446 (DS-13) — whether the editor holds changes a navigation would
   * lose: the draft compared with the last saved version (`isDraftEqual`). While
   * `true` a link out of the editor, the sidebar included, asks Save / Discard /
   * Stay first and closing the browser tab asks too. Pair it with an
   * `UnsavedChangesHint` beside the Save button.
   */
  dirty?: boolean | undefined;
  /** The dialog's *Save and continue*; resolves `true` when the save went through. */
  onSave?: (() => Promise<boolean>) | undefined;
  /** The dialog's *Discard changes*, run before the navigation goes ahead. */
  onDiscard?: (() => void) | undefined;
}

/**
 * The shell every Page Builder editor is laid out in: CMS pages, blocks and
 * templates, blog posts and categories, transactional e-mails and their
 * reusable blocks and templates, document templates.
 *
 * The canvas is the main column: it is what an editor spends the session in,
 * and it keeps its row — directly under the header — at every width. The
 * groups that describe the entity are one secondary panel: a column to its
 * right where the viewport has room for one, and below that a sheet laid over
 * the canvas's inline end, sticky under the top bar (issue #1511, UX audit
 * CONTENT-01: the panel used to be a two-column wall of cards above the
 * canvas, so the main task came last — Serial Position). The panel can be put
 * away to give the canvas the full width, and Escape puts the sheet away and
 * hands focus back to its control.
 *
 * The sheet is **not modal**: the canvas stays usable beside it, nothing is
 * trapped, and it is the same element as the column — moved by CSS, not
 * re-mounted — so a resize never resets a field. That is also why it is not
 * the kit's `ModalDialog placement="end"`, which mounts on open and holds focus.
 *
 * Document order is header, the disclosure control, the panel, the canvas bar,
 * the builder. A disclosure's content follows its control, and a dozen form
 * fields ahead of the canvas cost a keyboard user far less than the canvas's
 * own controls ahead of the fields would. The panel is hidden with the
 * `hidden` attribute rather than unmounted, so the fields keep their state and
 * a picker does not re-read its options on every toggle.
 *
 * It lives in this package, and reads `core`'s copy, for the reason the rest of
 * the chrome does (D-192): it names no module, every builder composes it, and
 * a module that had to depend on `cms` in order to lay out an e-mail editor is
 * the inversion that ruling refused.
 */
export function PageBuilderEditorLayout({
  header,
  canvasBar,
  builder,
  builderLabel,
  settings,
  settingsPanel,
  dirty = false,
  onSave,
  onDiscard,
}: PageBuilderEditorLayoutProps): ReactNode {
  const t = useTranslation('core');
  const unsavedGuard = useUnsavedChangesGuard({ dirty, onSave, onDiscard });
  const baseId = useId();
  const panelId = `${baseId}-settings`;
  const panelHeadingId = `${baseId}-settings-heading`;
  const builderHeadingId = `${baseId}-builder-heading`;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const revealCount = settingsPanel?.revealCount ?? 0;

  // A panel opened on the operator's behalf is opened because a save was
  // refused, and the refusal is announced in the header above it. So what is
  // brought into view is the top of the editor — the message, then the fields
  // it is about — and not the panel alone: above the canvas the panel can be
  // two screens tall, and scrolling to it pushed the message that explains why
  // it opened off the top. The page scrolls in the shell's scroller, under
  // the top bar rather than beneath it (#2295), so `scroll-mt-6` keeps only
  // the page gutter above the header; at the top of the page it is a no-op.
  useEffect(() => {
    if (revealCount === 0) return;
    rootRef.current?.scrollIntoView({ block: 'start' });
  }, [revealCount]);

  const toggleRef = useRef<HTMLButtonElement | null>(null);

  // The groups share one card (issue #1511): a title the sheet needs on screen,
  // then the sections, a rule between each.
  const settingsCard = (
    <Card>
      <CardHeader>
        <CardTitle as="h2" id={panelHeadingId}>
          {t('pageBuilder.editorLayout.settings')}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-(--section-gap)">{settings}</CardContent>
    </Card>
  );

  if (builder === null) {
    return (
      <div className="b2b-page space-y-4">
        {header}
        {canvasBar}
        {/* A form is read down one column; capped so a line stays readable. */}
        <section aria-labelledby={panelHeadingId} className="max-w-3xl">
          {settingsCard}
        </section>
        {unsavedGuard.dialog}
      </div>
    );
  }

  const hasPanel = settings !== undefined && settingsPanel !== undefined;
  const open = hasPanel && settingsPanel.open;
  const ToggleIcon = open ? PanelRightClose : PanelRightOpen;

  // Escape puts the sheet away — only the sheet: beside the canvas the column
  // covers nothing, and a key that silently removed it would be a surprise. A
  // listbox or a combobox in the panel that answered Escape first keeps it.
  const onPanelKeyDown = (event: ReactKeyboardEvent<HTMLElement>): void => {
    if (event.key !== 'Escape' || event.defaultPrevented || !hasPanel || !open) return;
    if (currentWidthClass() === 'wide') return;
    event.preventDefault();
    settingsPanel.toggle();
    toggleRef.current?.focus();
  };

  return (
    <div ref={rootRef} className="b2b-page b2b-page--wide scroll-mt-6 space-y-4">
      {header}
      {/* Two columns at every width — the canvas bar with the control beside
          it, then the canvas across both; from the two-column width an open
          panel adds a third. */}
      <div
        data-settings-open={hasPanel ? (open ? 'true' : 'false') : undefined}
        className={cn(
          'grid grid-cols-[minmax(0,1fr)_auto] items-start gap-4',
          open && 'min-[1800px]:grid-cols-[minmax(0,1fr)_auto_20rem] min-[1800px]:grid-rows-[auto_1fr]',
        )}
      >
        {hasPanel ? (
          <>
            <Button
              ref={toggleRef}
              type="button"
              variant="outline"
              size="sm"
              aria-expanded={open}
              aria-controls={panelId}
              onClick={settingsPanel.toggle}
              className="col-start-2 row-start-1 justify-self-end"
            >
              <ToggleIcon aria-hidden="true" />
              {open
                ? t('pageBuilder.editorLayout.hideSettings')
                : t('pageBuilder.editorLayout.showSettings')}
            </Button>
            {/* Below the two-column width: a sheet in the canvas's row, laid
                over its inline end (`z-20` — above the builder's own layers,
                below the sticky form actions, the top bar and the fullscreen
                builder), sticky 0.5 rem under the top bar — offsets are
                measured in the shell's scroller, which starts below it
                (#2295) — and scrolling on its own, sized to that scroller.
                From that width: the third column, spanning both rows.

                `min-w-0`: without it a picker with long unbreakable rows
                widens the grid item past its 20rem and off the viewport. */}
            <aside
              id={panelId}
              aria-labelledby={panelHeadingId}
              hidden={!open}
              onKeyDown={onPanelKeyDown}
              className={cn(
                'min-w-0',
                'max-[1799px]:sticky max-[1799px]:top-16 lg:max-[1799px]:top-2 max-[1799px]:z-20 max-[1799px]:col-span-2 max-[1799px]:col-start-1 max-[1799px]:row-start-2 max-[1799px]:w-80 max-[1799px]:max-w-full max-[1799px]:max-h-[calc(100dvh-5rem)] max-[1799px]:justify-self-end max-[1799px]:overflow-y-auto max-[1799px]:rounded-lg max-[1799px]:shadow-lg',
                'min-[1800px]:col-start-3 min-[1800px]:row-span-2 min-[1800px]:row-start-1',
              )}
            >
              {settingsCard}
            </aside>
          </>
        ) : null}
        <div className={cn('min-w-0 self-center col-start-1 row-start-1', !hasPanel && 'col-span-2')}>
          {canvasBar}
        </div>
        <section
          aria-labelledby={builderHeadingId}
          className="cms-content-editor__builder col-span-2 col-start-1 row-start-2"
        >
          <h2 id={builderHeadingId} className="sr-only">
            {builderLabel ?? t('pageBuilder.editorLayout.builder')}
          </h2>
          {builder}
        </section>
      </div>
      {unsavedGuard.dialog}
    </div>
  );
}
