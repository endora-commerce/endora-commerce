import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { moduleIdForAuditAction } from './routes.admin.js';

/**
 * The escape-hatch audit rows (owner decision of 2026-10-03) read well on the
 * audit log screen.
 *
 * The viewer translates an action as `auditLog.<action>` in the bundle of the
 * module `moduleIdForAuditAction` names, and falls back to the raw code when
 * the key is missing — so a row whose module mapping and bundle disagree shows
 * `tenant.escape_hatch` instead of a sentence. The writer is the platform's,
 * and the label is this module's: the audit log is where an operator reads it.
 */

const ESCAPE_HATCH_ACTION = 'tenant.escape_hatch';

function bundle(locale: 'en' | 'pl'): Record<string, string> {
  return JSON.parse(
    readFileSync(new URL(`../../i18n/${locale}.json`, import.meta.url), 'utf8'),
  ) as Record<string, string>;
}

describe('the cross-organization access row on the audit log screen', () => {
  it('is labelled from this module`s bundle', () => {
    expect(moduleIdForAuditAction(ESCAPE_HATCH_ACTION)).toBe('audit_logs');
  });

  it.each(['en', 'pl'] as const)('has a %s label', (locale) => {
    const label = bundle(locale)[`auditLog.${ESCAPE_HATCH_ACTION}`];
    expect(label).toBeTruthy();
    expect(label).not.toBe(ESCAPE_HATCH_ACTION);
  });
});

/**
 * A module's audited actions read as sentences when their prefix names the
 * module whose bundle holds `auditLog.<action>`.
 */
describe('the module an audited action is labelled from', () => {
  it.each([
    ['setting.update', 'settings'],
    ['product.update', 'catalog'],
    ['sales_channel.create', 'sales_channels'],
    ['crm.opportunity.transition', 'crm'],
    ['crm.tag.create', 'crm'],
    // Spec 202 T022 — labelled from `product_visibility_rules`' own bundle.
    ['product_visibility.category.create', 'product_visibility_rules'],
    ['product_visibility.role_mapping.set', 'product_visibility_rules'],
  ])('%s → %s', (action, moduleId) => {
    expect(moduleIdForAuditAction(action)).toBe(moduleId);
  });

  it('leaves an action nobody names to the host', () => {
    expect(moduleIdForAuditAction('crmx.something')).toBe('core');
  });
});

/**
 * Issue #844 — the one row the platform writes when it erases an anonymised
 * subject's audit history. Its label is this module's, beside the escape hatch's:
 * the writer is the platform's, and the audit log is where an operator reads it.
 */
describe('the audit.redacted row on the audit log screen', () => {
  it('is labelled from this module`s bundle', () => {
    expect(moduleIdForAuditAction('audit.redacted')).toBe('audit_logs');
  });

  it.each(['en', 'pl'] as const)('has a %s label for the row and for the erased value', (locale) => {
    const labels = bundle(locale);
    expect(labels['auditLog.audit.redacted']).toBeTruthy();
    expect(labels['auditLog.erased']).toBeTruthy();
    expect(labels['auditLog.erased']).not.toBe('[erased]');
  });
});
