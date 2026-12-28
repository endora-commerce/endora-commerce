import { describe, expect, it } from 'vitest';
import { Inbox } from 'lucide-react';
import { satisfiesPermission } from '@endora-commerce/admin-kit/lib';
import { contributions } from '../../../packages/modules/quote_requests/src/admin/index';
import { resolvePinnedEntries } from '../../../packages/admin-shell/src/lib/pinned-entries';
import type { NavItem, NavSection } from '../../../packages/admin-shell/src/components/sidebar/nav-types';

const { manifest } = await import('@endora-commerce/mod-quote-requests');

/**
 * Issue #3451 — a pin of a palette destination comes and goes by the same
 * any-of rule as the palette action itself.
 *
 * A pin is a destination string: the palette's pin control pins the sidebar
 * entry its row targets, and the Pinned section resolves it against that entry's
 * own `requiredPermission` (feature 164, FR-006, FR-027). It never reads the
 * action's codes. So the rule holds only while the action and the sidebar entry
 * behind the same destination name the same codes, and that is what this file
 * holds, for the first action that lists two — `open-rfq-inbox`.
 */

const action = (manifest.actions ?? []).find((entry) => entry.id === 'open-rfq-inbox');
const navEntry = (contributions.nav ?? []).find((entry) => entry.to === action?.targetRoute);

function sections(): NavSection[] {
  const item: NavItem = {
    to: navEntry!.to,
    labelKey: navEntry!.labelKey,
    icon: Inbox,
    module: 'quote_requests',
    ...(navEntry!.requiredPermission === undefined ? {} : { requiredPermission: navEntry!.requiredPermission }),
  };
  return [{ key: 'sales', labelKey: 'appShell.section.sales', items: [item] }];
}

function pinnedFor(held: readonly string[]): string[] {
  const has = (code: string): boolean => held.includes('*') || held.includes(code);
  return resolvePinnedEntries([action!.targetRoute], sections(), (entry) =>
    satisfiesPermission(entry.requiredPermission, has),
  ).map((pin) => pin.destination);
}

describe('a pinned palette destination follows the action’s any-of codes (issue #3451)', () => {
  it('names the same codes on the action and on the sidebar entry it pins', () => {
    expect(action).toBeDefined();
    expect(navEntry).toBeDefined();
    const actionCodes = [action!.requiredPermission ?? []].flat().sort();
    const pinCodes = [navEntry!.requiredPermission ?? []].flat().sort();
    expect(actionCodes).toEqual(['rfqs:handle', 'rfqs:read']);
    expect(pinCodes).toEqual(actionCodes);
  });

  it('shows the pin to a holder of either code', () => {
    expect(pinnedFor(['rfqs:read'])).toEqual(['/quote-requests']);
    expect(pinnedFor(['rfqs:handle'])).toEqual(['/quote-requests']);
  });

  it('hides the pin from an operator holding neither code', () => {
    expect(pinnedFor(['catalog:read'])).toEqual([]);
    expect(pinnedFor([])).toEqual([]);
  });
});
