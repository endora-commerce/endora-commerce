import { describe, expect, it, vi } from 'vitest';
import { sealedErasureGrants } from '@endora-commerce/test-kit/command-middleware';
import { composeModuleForTest } from '@endora-commerce/test-kit/module';
import { customerAccountFieldSetRegistration } from './forms/customer-account-field-set.js';
import { manifest } from '../manifest.js';
import { registerModule } from './index.js';

/**
 * `specs/189-command-middleware/` D-296.12 (issue #2171): the module asks the
 * kernel, while it registers, for the grant of the erasure its own field set
 * declares — the one the composed bus binds `customer_account.anonymized` to —
 * and for the one its manifest's `erasureActions` declares (issue #3585), and
 * for no other. The registry is sealed with this module's erasures only,
 * so a grant asked for any other action refuses the composition here.
 */
describe('customer_accounts — the erasure grant', () => {
  it('asks for the grant of its own declared erasure while it registers', () => {
    const declared = [
      ...(customerAccountFieldSetRegistration.erasures ?? []).map(({ action }) => action),
      // Issue #3585 — the erasure no field set carries, from the manifest (D-296.13).
      ...(manifest.erasureActions ?? []),
    ].map((action) => ({ action, moduleId: 'customer_accounts' }));
    expect(declared.map(({ action }) => action)).toEqual([
      'customer_account.anonymized',
      'customer_account.history_redaction_recorded',
      // Issue #3020 — a consent's proof whose time has passed.
      'communication_consent_proof.expired',
    ]);
    const grants = sealedErasureGrants(declared);
    const asked = vi.spyOn(grants.registry, 'grant');
    const composed = composeModuleForTest({
      // 189 D-296.14 — the module also asks for its buyer-self-service grants, judged at the call.
      module: { id: 'customer_accounts', registerModule, buyerSelfServiceActions: manifest.buyerSelfServiceActions ?? [] },
      erasureGrantRegistry: grants.registry,
    });
    try {
      expect(asked.mock.calls).toEqual([
        ['customer_accounts', 'customer_account.anonymized'],
        ['customer_accounts', 'customer_account.history_redaction_recorded'],
        ['customer_accounts', 'communication_consent_proof.expired'],
      ]);
      expect(asked.mock.results[0]?.value).toBe(grants.grantOf('customer_account.anonymized'));
      expect(asked.mock.results[1]?.value).toBe(grants.grantOf('customer_account.history_redaction_recorded'));
    } finally {
      composed.dispose();
    }
  });
});
