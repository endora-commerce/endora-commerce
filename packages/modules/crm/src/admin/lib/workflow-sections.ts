/**
 * The tabs of the Opportunity workflow configuration (issue #1559, UX audit
 * 2026-11-17 WORK-08).
 *
 * The screen used to be five stacked cards with three different meanings of
 * *Save*: statuses and moves wrote at once, while the order mappings, the value
 * counting and the board card each had a Save of their own. Each tab now holds
 * one save model — *Statuses & moves* applies immediately, every other tab is
 * one draft with one Save — and each is a route, so a link (the board's
 * *Configure card*, a palette action) can open it directly.
 */

import { surfaceConditionHolds } from '@endora-commerce/contracts';
import { CRM_CONFIGURATION_PATH } from './configuration-paths.js';

/** The workflow is the configuration's first tab (issue #1557). */
export const WORKFLOW_PATH = CRM_CONFIGURATION_PATH;

export type WorkflowSection = 'statuses' | 'orderSync' | 'value' | 'boardCard' | 'quoteTriggers';

export interface WorkflowSectionTab {
  readonly section: WorkflowSection;
  readonly path: string;
  readonly labelKey: string;
  /**
   * `specs/209-quote-led-crm/` T071 — a tab offered only while a surface flag has this value
   * (the *Quote triggers* in quote-led mode). Its route stays declared: reached with the mode off,
   * the section shows the API's own answer.
   */
  readonly whenSetting?: { readonly code: string; readonly equals: boolean };
}

/** In display order; the first is the screen's own path. */
export const WORKFLOW_SECTION_TABS: readonly WorkflowSectionTab[] = [
  { section: 'statuses', path: WORKFLOW_PATH, labelKey: 'workflow.tab.statuses' },
  { section: 'orderSync', path: `${WORKFLOW_PATH}/order-sync`, labelKey: 'workflow.tab.orderSync' },
  { section: 'value', path: `${WORKFLOW_PATH}/value`, labelKey: 'workflow.tab.value' },
  { section: 'boardCard', path: `${WORKFLOW_PATH}/board-card`, labelKey: 'workflow.tab.boardCard' },
  {
    section: 'quoteTriggers',
    path: `${WORKFLOW_PATH}/quote-triggers`,
    labelKey: 'workflow.tab.quoteTriggers',
    whenSetting: { code: 'crm.quote_led_mode', equals: true },
  },
];

/**
 * The tabs the strip offers under the session's surface flags: a conditioned tab only while its
 * flag has the value it asks for — a flag the session lacks reads as its declared default, `false`,
 * by the one predicate the nav and the palette use (`surfaceConditionHolds`).
 */
export function offeredWorkflowSectionTabs(
  flag: (code: string) => boolean | undefined,
): readonly WorkflowSectionTab[] {
  return WORKFLOW_SECTION_TABS.filter((tab) => surfaceConditionHolds(tab.whenSetting, flag));
}

/** The anchor the board's *Configure card* link has always pointed at. */
export const BOARD_CARD_HASH = '#board-card';

/** The anchor an Opportunity's computed value links to (issue #1561). */
export const VALUE_COUNTING_HASH = '#value-counting';

/**
 * The tab an old in-page anchor stands for: the sections those links scrolled
 * to are tabs now, so the link opens the tab instead. `null` for any other hash.
 */
export function workflowSectionForHash(hash: string): WorkflowSection | null {
  if (hash === BOARD_CARD_HASH) return 'boardCard';
  if (hash === VALUE_COUNTING_HASH) return 'value';
  return null;
}

/** The path of a tab. */
export function workflowSectionPath(section: WorkflowSection): string {
  return WORKFLOW_SECTION_TABS.find((tab) => tab.section === section)?.path ?? WORKFLOW_PATH;
}

/**
 * The tab a pathname opens: the one whose path it ends with, *Statuses & moves*
 * for anything else. Matched on the end, not the whole path, so a host that
 * mounts the screen under a prefix still lands on the right tab.
 */
export function workflowSection(pathname: string): WorkflowSection {
  const trimmed = pathname.replace(/\/+$/, '');
  const match = WORKFLOW_SECTION_TABS.slice(1).find((tab) =>
    trimmed.endsWith(tab.path.slice(WORKFLOW_PATH.length)),
  );
  return match?.section ?? 'statuses';
}
