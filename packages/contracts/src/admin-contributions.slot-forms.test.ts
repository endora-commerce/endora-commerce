import { describe, expect, it } from 'vitest';

import { RECORD_TAB_HOSTS, type RecordTabHostDeclaration, type RecordTabZoneName } from './admin-contributions.js';
import { adminFormIdRe } from './admin-forms.js';
import { CUSTOMER_ACCOUNT_FORMS } from './customer-account-form.js';
import { ORGANIZATION_FORMS } from './organization-form.js';
import { PRODUCT_FORMS } from './product-form.js';

/**
 * `specs/197-universal-record-tabs/` WP-14 (FR-050; data-model §1,
 * `contracts/record-tab-participation.md` P1, P4) — the declared forms whose
 * slot fields may be anchored to a contributed tab of a host.
 *
 * A host lists a form only when it renders its contributed panels inside that
 * form's `DeclaredFormProvider`, so the kit's `ContributedTabFields` finds the
 * form there and the slot values ride in the host's one request. The three
 * hosts with one Save and a declared edit form do: the organization detail,
 * the customer detail and the product editor. The Opportunity and Project
 * screens render their declared form inside one tab of their own, not around
 * the strip, so they list none until they do.
 */
const hosts = RECORD_TAB_HOSTS as Readonly<Record<RecordTabZoneName, RecordTabHostDeclaration>>;

describe('RECORD_TAB_HOSTS — slotForms (FR-050)', () => {
  it('lists each host’s own declared edit form', () => {
    expect(hosts['organization.detail.tabs'].slotForms).toEqual([ORGANIZATION_FORMS.edit.id]);
    expect(hosts['customer.detail.tabs'].slotForms).toEqual([CUSTOMER_ACCOUNT_FORMS.edit.id]);
    expect(hosts['product.editor.tabs'].slotForms).toEqual([PRODUCT_FORMS.edit.id]);
  });

  it('is declared by those three hosts only', () => {
    const listing = Object.entries(hosts)
      .filter(([, host]) => host.slotForms !== undefined)
      .map(([zone]) => zone)
      .sort();
    expect(listing).toEqual(['customer.detail.tabs', 'organization.detail.tabs', 'product.editor.tabs']);
  });

  it('names form ids, each once, on hosts that run one Save', () => {
    for (const host of Object.values(hosts)) {
      const forms = host.slotForms ?? [];
      for (const form of forms) expect(form).toMatch(adminFormIdRe);
      expect(new Set(forms).size).toBe(forms.length);
      if (forms.length > 0) expect(host.saveSession).toBe(true);
    }
  });
});
