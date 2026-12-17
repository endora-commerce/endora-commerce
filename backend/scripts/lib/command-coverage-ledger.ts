/**
 * `check:command-coverage`'s ledger of hand-written audit sites (issue #1383).
 *
 * Until issue #1383 the check counted a hand-placed audit call — an
 * `auditLog.record(...)`, a `recordAuditFromContext(...)`, or a helper that
 * makes either — as coverage for a write. It reports each such site now as
 * `hand-written-audit`, and these are the sites the tree held when it started
 * to: each one is reported on every run and does not fail it.
 *
 * Keyed `<file key>:<unit>` — the file as `layout.keyOf` spells it and the unit
 * as the finding names it — rather than by line, so moving code inside a file
 * does not invalidate an entry and re-opening a site does not silently inherit
 * one. **Two-way**, in the idiom of `BARE_SUBSCRIPTIONS_TO_DRAIN`: an unledgered
 * site fails the build, and an entry that no longer describes one fails it too.
 * So the ledger only shrinks: converting a write to a Command, or documenting a
 * row with a `command-coverage-ignore` (the categories that allows are stated
 * once, in the header of `packages/cli/src/rules/command-coverage.ts`), means
 * deleting its entry in the same change.
 *
 * Every value names the issue the site drains under. The entries were measured
 * by running the check over the tree, never computed; re-measure the same way.
 */

/** Every site drains under issue #2474, one checklist per module. */
const TRACKING = '#2474 — hand-written audit sites, per module';

export const HAND_WRITTEN_AUDIT_TO_DRAIN: Readonly<Record<string, string>> = {
  'packages/modules/carts/src/backend/services/cart-approval-service.ts:reArmWithin': TRACKING,
  'packages/modules/carts/src/backend/services/cart-audit-service.ts:recordWithin': TRACKING,
  'packages/platform/src/lifecycle/services/orchestrator.ts:disable': TRACKING,
  'packages/platform/src/lifecycle/services/orchestrator.ts:enable': TRACKING,
  'packages/platform/src/lifecycle/services/orchestrator.ts:install': TRACKING,
  'packages/platform/src/lifecycle/services/orchestrator.ts:uninstall': TRACKING,
};
