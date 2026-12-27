import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  collectScannedFiles,
  HAND_WRITTEN_AUDIT_TO_DRAIN,
  judgeCommandCoverage,
} from '../../../scripts/check-command-coverage.js';
import { requireModuleLayout } from '../../../scripts/lib/module-roots.js';

/**
 * Issue #2474 — the decisions taken on a `carts` cart as a whole, and its line
 * writes, are drained:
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
 * - `cartService.addItem`, `addItems` (one Command per line), `updateItem`,
 *   `removeItem`, `mergeAnonymousIntoCustomer` and the restore of a rejected
 *   basket's lines run the `cart.line_added`, `cart.line_qty_changed`,
 *   `cart.line_removed`, `cart.cart_merged_from_anon` and
 *   `cart.lines_restored_from_rejection` Commands, and the approval re-arm they
 *   cause runs as the child Command `cart.approval_resubmission_required`;
 *   `CartAuditService.record`, which only they called, is gone.
 *
 * - the coupon, the payer choice, the placement price refresh and the reorder
 *   seeding run the same Command for a cart in approval
 *   (`CartApprovalService.writeContents`), which writes the change too;
 * - `CartAuditService.recordWithin` is the recorder of the system's own steps —
 *   the abandonment sweep and the cascade — and is marked as one.
 *
 * None of those units is ledgered or reported, and nothing else in the module is.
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
  `${SERVICES}/cart-audit-service.ts:record`,
  `${SERVICES}/cart-service.ts:#getOrCreateForCustomerOn`,
  `${SERVICES}/cart-service.ts:#recordLineAdded`,
  `${SERVICES}/cart-service.ts:#restoreRejectedLinesInto`,
  `${SERVICES}/cart-service.ts:addItem`,
  `${SERVICES}/cart-service.ts:addItems`,
  `${SERVICES}/cart-service.ts:mergeAnonymousIntoCustomer`,
  `${SERVICES}/cart-service.ts:removeItem`,
  `${SERVICES}/cart-service.ts:updateItem`,
];

describe('check:command-coverage — carts decisions and line writes drained (#2474)', () => {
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

  it('holds no ledger entry for the module', () => {
    const module = Object.keys(HAND_WRITTEN_AUDIT_TO_DRAIN).filter((key) => key.startsWith(PREFIX));
    expect(module).toEqual([]);
  });

  it('reports none of the drained units, and nothing else in the module', () => {
    const verdict = judgeCommandCoverage(sources);
    expect(verdict.findings.map((f) => `${f.filePath}:${f.method} → ${f.kind}`)).toEqual([]);
    expect(verdict.ledgered).toEqual([]);
    expect(DRAINED.every((key) => sources.has(key.slice(0, key.lastIndexOf(':'))))).toBe(true);
  });
});
