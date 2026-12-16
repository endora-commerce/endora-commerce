import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  collectScannedFiles,
  HAND_WRITTEN_AUDIT_TO_DRAIN,
  judgeCommandCoverage,
} from '../../../scripts/check-command-coverage.js';
import { requireModuleLayout } from '../../../scripts/lib/module-roots.js';

/**
 * Issue #2474 — the decisions taken on a `carts` cart as a whole are drained:
 *
 * - `cartAdminService.reject` runs the `cart.admin_rejected` Command;
 * - `cartApprovalService.submitForApproval`, `approve` and `reject` run the
 *   `cart.approval_submitted`, `cart.approval_approved` and
 *   `cart.approval_rejected` Commands;
 * - the approval cascade (`releasePendingApprovals`, reached only from the
 *   `onRoleGainedOrderWithoutApproval` and `onMemberRoleChanged` event
 *   subscribers) is a system write with no operator and no Command in scope,
 *   and its row-writing call carries a `command-coverage-ignore` saying so.
 *
 * None of those units is ledgered or reported. The module's line writes
 * (`cart-service.ts`), the re-arm a line write stages (`reArmWithin`) and the
 * writer they share (`cart-audit-service.ts`) are drained separately, so they
 * are asserted here as still ledgered, and nothing else is.
 */
const MODULE_LAYOUT = await requireModuleLayout('[check-command-coverage]');
const PREFIX = 'packages/modules/carts/';
const SERVICES = 'packages/modules/carts/src/backend/services';

const DRAINED = [
  `${SERVICES}/cart-admin-service.ts:reject`,
  `${SERVICES}/cart-approval-service.ts:approve`,
  `${SERVICES}/cart-approval-service.ts:onMemberRoleChanged`,
  `${SERVICES}/cart-approval-service.ts:onRoleGainedOrderWithoutApproval`,
  `${SERVICES}/cart-approval-service.ts:reject`,
  `${SERVICES}/cart-approval-service.ts:releasePendingApprovals`,
  `${SERVICES}/cart-approval-service.ts:submitForApproval`,
];

const STILL_LEDGERED = [
  `${SERVICES}/cart-approval-service.ts:reArmWithin`,
  `${SERVICES}/cart-audit-service.ts:record`,
  `${SERVICES}/cart-audit-service.ts:recordWithin`,
  `${SERVICES}/cart-service.ts:#getOrCreateForCustomerOn`,
  `${SERVICES}/cart-service.ts:#recordLineAdded`,
  `${SERVICES}/cart-service.ts:#restoreRejectedLinesInto`,
  `${SERVICES}/cart-service.ts:addItem`,
  `${SERVICES}/cart-service.ts:addItems`,
  `${SERVICES}/cart-service.ts:mergeAnonymousIntoCustomer`,
  `${SERVICES}/cart-service.ts:removeItem`,
  `${SERVICES}/cart-service.ts:updateItem`,
];

describe('check:command-coverage — carts decisions drained (#2474)', () => {
  const sources = new Map(
    MODULE_LAYOUT.moduleWalkRoots.flatMap((root) =>
      collectScannedFiles(root)
        .map((file) => [MODULE_LAYOUT.keyOf(file), file] as const)
        .filter(([key]) => key.startsWith(PREFIX))
        .map(([key, file]) => [key, readFileSync(file, 'utf8')] as const),
    ),
  );

  it('reads the module', () => {
    for (const service of ['cart-admin-service.ts', 'cart-approval-service.ts', 'cart-service.ts']) {
      expect([...sources.keys()].some((key) => key.endsWith(`services/${service}`))).toBe(true);
    }
  });

  it('holds no ledger entry for the drained units, and only the line writes otherwise', () => {
    const module = Object.keys(HAND_WRITTEN_AUDIT_TO_DRAIN).filter((key) => key.startsWith(PREFIX));
    expect(module.filter((key) => DRAINED.includes(key))).toEqual([]);
    expect(module.sort()).toEqual([...STILL_LEDGERED].sort());
  });

  it('reports nothing in the module, and ledgers only the line writes', () => {
    const verdict = judgeCommandCoverage(sources);
    expect(verdict.findings.map((f) => `${f.filePath}:${f.method} → ${f.kind}`)).toEqual([]);
    expect(verdict.ledgered.map((f) => `${f.filePath}:${f.method}`).sort()).toEqual([...STILL_LEDGERED].sort());
  });
});
