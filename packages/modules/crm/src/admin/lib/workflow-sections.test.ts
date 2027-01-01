import { describe, expect, it } from 'vitest';
import {
  WORKFLOW_SECTION_TABS,
  workflowSection,
  workflowSectionForHash,
  offeredWorkflowSectionTabs,
  workflowSectionPath,
} from './workflow-sections.js';

describe('workflowSection (issue #1559)', () => {
  it('opens the tab whose path the pathname ends with', () => {
    expect(workflowSection('/crm/workflow')).toBe('statuses');
    expect(workflowSection('/crm/workflow/order-sync')).toBe('orderSync');
    expect(workflowSection('/crm/workflow/value/')).toBe('value');
    expect(workflowSection('/crm/workflow/board-card')).toBe('boardCard');
    expect(workflowSection('/crm/workflow/quote-triggers')).toBe('quoteTriggers');
  });

  it('falls back to Statuses & moves for any other path', () => {
    expect(workflowSection('/')).toBe('statuses');
    expect(workflowSection('/crm/workflow/unknown')).toBe('statuses');
  });

  it('round-trips every tab through its path', () => {
    for (const tab of WORKFLOW_SECTION_TABS) {
      expect(workflowSection(workflowSectionPath(tab.section))).toBe(tab.section);
    }
  });
});

describe('workflowSectionForHash', () => {
  it('maps the old in-page anchors to their tabs', () => {
    expect(workflowSectionForHash('#board-card')).toBe('boardCard');
    expect(workflowSectionForHash('#value-counting')).toBe('value');
    expect(workflowSectionForHash('#other')).toBeNull();
    expect(workflowSectionForHash('')).toBeNull();
  });
});

/** `specs/209-quote-led-crm/` T071 — *Quote triggers* is offered in quote-led mode only. */
describe('offeredWorkflowSectionTabs', () => {
  const sections = (flags: Record<string, boolean>): string[] =>
    offeredWorkflowSectionTabs((code) => (code in flags ? flags[code] : undefined)).map((tab) => tab.section);

  it('offers the quote triggers with the mode on', () => {
    expect(sections({ 'crm.quote_led_mode': true })).toEqual(['statuses', 'orderSync', 'value', 'boardCard', 'quoteTriggers']);
  });

  it('offers the four tabs it always did with the mode off, or with no flag (its default, off)', () => {
    expect(sections({ 'crm.quote_led_mode': false })).toEqual(['statuses', 'orderSync', 'value', 'boardCard']);
    expect(sections({})).toEqual(['statuses', 'orderSync', 'value', 'boardCard']);
  });
});
