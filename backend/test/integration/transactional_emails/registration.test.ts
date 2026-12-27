import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ModuleManifest } from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import {
  TransactionalEmailReconciler,
  TransactionalEmailCodeCollision,
} from '../../../../packages/modules/transactional_emails/src/backend/services/manifest-reconciler.js';
import { EmailDefaultsRegistry } from '../../../../packages/modules/transactional_emails/src/backend/services/email-defaults-registry.js';
import { TransactionalEmail, TransactionalEmailContent } from '../../helpers/package-entities.js';

const CODE = 'test_registered_email';

function manifest(id: string, codes: string[]): ModuleManifest {
  return {
    id,
    name: id,
    version: '1.0.0',
    dependencies: [],
    transactionalEmails: codes.map((code) => ({ code, name: code, variables: [] })),
  } as ModuleManifest;
}

describe('transactional emails — registration + prune (US5)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('upserts a declared email, preserves customizations, and prunes when removed', async () => {
    const defaults = new EmailDefaultsRegistry();
    defaults.register(
      CODE,
      {
        defaultSubject: { 'en-US': 'Default subj' },
        defaultContent: {
          schema_version: 1,
          languages: { 'en-US': { root: { props: {} }, content: [] } },
        },
      },
      // The contributing module, required since D-39: a contribution seam
      // records who contributed, so the registry can state a policy for an
      // absent owner rather than having no way to express one.
      'test_mod',
    );
    const reconciler = new TransactionalEmailReconciler(h.em, defaults);

    // Reconcile with a manifest set that includes our test module. Real modules'
    // manifests are not passed here, so they would be pruned — guard by passing
    // them through alongside (use the registered set + ours).
    const { REGISTERED_MANIFESTS } = await import(
      '../../../src/lifecycle/registered-manifests.js'
    );
    const base = REGISTERED_MANIFESTS.map((e) => e.manifest);

    await reconciler.reconcile([...base, manifest('test_mod', [CODE])]);
    let row = await h.em().findOne(TransactionalEmail, { code: CODE });
    expect(row).toBeTruthy();
    expect(row!.defaultSubject['en-US']).toBe('Default subj');

    // Save an admin customization, then reconcile again — it must be preserved.
    const writeEm = h.em();
    writeEm.create(TransactionalEmailContent, {
      emailId: row!.id,
      salesChannelId: null,
      language: 'en-US',
      subject: 'CUSTOM',
      content: { root: { props: {} }, content: [] },
      version: 1,
    });
    await writeEm.flush();

    await reconciler.reconcile([...base, manifest('test_mod', [CODE])]);
    const content = await h.em().findOne(TransactionalEmailContent, { emailId: row!.id, language: 'en-US' });
    expect(content?.subject).toBe('CUSTOM');

    // Reconcile WITHOUT the test module — its definition (and the customization
    // via FK cascade) is pruned.
    await reconciler.reconcile(base);
    row = await h.em().findOne(TransactionalEmail, { code: CODE });
    expect(row).toBeNull();
  });

  it('starts an e-mail that is off after an upgrade off where the module had e-mails, and on in a new installation', async () => {
    const { REGISTERED_MANIFESTS } = await import('../../../src/lifecycle/registered-manifests.js');
    const base = REGISTERED_MANIFESTS.map((e) => e.manifest);
    const reconciler = new TransactionalEmailReconciler(h.em, new EmailDefaultsRegistry());
    const released = manifest('test_mod', [CODE]);
    const newEmail = { code: `${CODE}_new`, name: 'new', variables: [], offAfterUpgrade: true };
    const upgraded = { ...released, transactionalEmails: [...released.transactionalEmails!, newEmail] };
    const activeOf = async (code: string) => (await h.em().fork().findOneOrFail(TransactionalEmail, { code })).active;

    // The module's earlier release, then the one that adds the e-mail.
    await reconciler.reconcile([...base, released]);
    await reconciler.reconcile([...base, upgraded]);
    expect([await activeOf(CODE), await activeOf(newEmail.code)]).toEqual([true, false]);

    // Switched on by an operator, it stays on.
    await h.em().fork().nativeUpdate(TransactionalEmail, { code: newEmail.code }, { active: true });
    await reconciler.reconcile([...base, upgraded]);
    expect(await activeOf(newEmail.code)).toBe(true);

    // A module that is new to the installation starts with all its e-mails on.
    await reconciler.reconcile(base);
    await reconciler.reconcile([...base, upgraded]);
    expect([await activeOf(CODE), await activeOf(newEmail.code)]).toEqual([true, true]);
    await reconciler.reconcile(base);
  });

  it('rejects a cross-module code collision', async () => {
    const reconciler = new TransactionalEmailReconciler(h.em, new EmailDefaultsRegistry());
    await expect(
      reconciler.reconcile([manifest('mod_a', ['dup_code']), manifest('mod_b', ['dup_code'])]),
    ).rejects.toBeInstanceOf(TransactionalEmailCodeCollision);
  });
});
