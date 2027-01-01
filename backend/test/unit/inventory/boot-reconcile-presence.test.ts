import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { EventBus } from '@endora-commerce/platform/events';
import { createRootContainer, registerValues } from '@endora-commerce/platform/composition';
import { FormRegistry, composeModules } from '@endora-commerce/platform/composition';
import { registryCache } from '../../../src/kernel/lifecycle/registry-cache.js';
import { effectiveState } from '../../../src/kernel/lifecycle/effective-state.js';
import { REGISTERED_MANIFESTS } from '../../../src/lifecycle/registered-manifests.js';
import { CountryReferenceRegistry } from '../../../../packages/modules/dictionaries/src/backend/services/country-reference-registry.js';
import { AuditReferenceRegistry } from '../../../../packages/modules/audit_logs/src/backend/services/audit-reference-registry.js';

/**
 * Issue #146 / D-68 — `inventory`'s warehouse/channel reconcile decides presence
 * before it works.
 *
 * `WarehouseChannelReconciler.run()` creates a `warehouse_channel_assignments`
 * row per sales channel. With the module switched off it ran at every boot, so a
 * module an operator believes is stopped kept writing its own tables. This hook
 * is *not* mixed — it does work and nothing else — so it is probed as it stands.
 *
 * The consequence, stated where the probe is: a sales channel created while
 * `inventory` is off gets its default warehouse assignment at the next boot
 * rather than at reactivation. The reconciler is idempotent and every read of
 * those rows is gated anyway, so that is acceptable; if it stops being
 * acceptable the repair is to drive the reconcile from the activation event, not
 * to un-probe the hook.
 *
 * The other two hooks in the same file must **not** be probed: they push the
 * module's email defaults and its assistant tools into registries their hosts
 * filter by contributor presence. Probing them would mean a module switched back
 * on at runtime contributes nothing until the next restart.
 */

const reconcilerRun = vi.fn(async () => undefined);

vi.mock('../../../../packages/modules/inventory/src/backend/services/warehouse-channel-reconciler.js', () => ({
  WarehouseChannelReconciler: class {
    run = reconcilerRun;
  },
}));

// The plugin builds queues, workers and a Redis-backed cache; the boot hooks
// never touch it, so it is stubbed away rather than composed.
vi.mock('../../../../packages/modules/inventory/src/backend/plugin.js', () => ({
  inventoryModule: () => ({ handle: {}, plugin: async () => undefined }),
}));

// Named statically. `vi.mock` is hoisted above every import in this file, so the
// two stubs above are in place either way — and a dynamic import names no
// binding, which takes the whole import graph of the file it reaches
// (`check:singleton-identity`'s `whole-file-reach`). This test composes its own
// container out of `registerModule` and hands the ORM nothing, so the source
// copy is the only copy of anything behind `./backend` in this process; the
// published artefact it shares the process with is the package's **root**
// export, the manifest `manifest-index.generated.ts` imports.
import { registerModule } from '../../../../packages/modules/inventory/src/backend/index.js';

const ALL_IDS = REGISTERED_MANIFESTS.map((entry) => entry.manifest.id);

interface Composed {
  runBootHooks: () => Promise<void>;
  registeredEmailDefaults: string[];
  registeredPromptTools: string[];
  registeredSettingValidators: string[];
  countryReferences: CountryReferenceRegistry;
  auditReferences: AuditReferenceRegistry;
}

async function composeInventory(): Promise<Composed> {
  const container = createRootContainer();
  const registeredEmailDefaults: string[] = [];
  const registeredPromptTools: string[] = [];
  const registeredSettingValidators: string[] = [];
  const countryReferences = new CountryReferenceRegistry();
  // Presence-blind on purpose: this fixture asks whether the *contribution* ran,
  // and the registry's own skip policy is pinned in
  // `test/unit/audit_logs/audit-reference-registry.test.ts`.
  const auditReferences = new AuditReferenceRegistry(() => true);
  registerValues(container, {
    emFactory: (): EntityManager => ({}) as EntityManager,
    eventBus: new EventBus(),
    auditLogService: {},
    emailDefaultsPort: {
      register: (code: string) => registeredEmailDefaults.push(code),
    },
    promptActionToolRegistry: {
      register: (tool: { name?: string }) => registeredPromptTools.push(tool.name ?? '?'),
    },
    // `settings` owns this one and is not composed here either (issue #3920).
    settingWriteValidatorRegistry: {
      register: (validator: { codes: readonly string[] }) => registeredSettingValidators.push(...validator.codes),
    },
    // `dictionaries` owns `countryReferenceRegistry` and is not composed here.
    // Its contribution belongs with the two above: a deactivated `inventory`
    // still owns warehouses carrying a country code, so `dictionaries` must
    // still refuse to delete one out from under them (feature 077, D-87).
    countryReferenceRegistry: countryReferences,
    // `audit_logs` owns `auditReferenceRegistry` and is not composed here. Its
    // contribution belongs with the three above: the registry's host filters by
    // contributor, so probing here would leave the dashboard unable to name a
    // warehouse until the next restart after a reactivation (feature 075, D-87).
    auditReferenceRegistry: auditReferences,
  });
  const composed = composeModules([{ id: 'inventory', version: '1.0.0', registerModule }], {
    container,
    eventBus: new EventBus(),
    log: { info: () => {}, warn: () => {}, error: () => {} },
    formRegistry: new FormRegistry({ permissionChecker: () => undefined }),
    forms: {
      fieldSets: [],
      adminForms: [],
      formOverrides: [],
      inputControls: [],
      hookableActions: [],
      moduleDependencies: { inventory: [] },
      permissionCodes: [],
      erasureActions: [{ moduleId: 'inventory', action: 'availability_notification.erase_for_account' }],
    },
  });
  return {
    runBootHooks: () => composed.runBootHooks(),
    registeredEmailDefaults,
    registeredPromptTools,
    registeredSettingValidators,
    countryReferences,
    auditReferences,
  };
}

describe('inventory boot reconcile is gated on effective presence', () => {
  beforeEach(() => {
    reconcilerRun.mockClear();
    registryCache.__setEnabledForTesting(ALL_IDS);
  });

  afterAll(() => {
    registryCache.__setEnabledForTesting(ALL_IDS);
  });

  it('assigns no warehouse to any channel while the module is off', async () => {
    registryCache.__setEnabledForTesting(ALL_IDS, { deactivated: ['inventory'] });
    expect(effectiveState.isPresent('inventory'), 'the fixture did not switch the module off').toBe(
      false,
    );

    const { runBootHooks } = await composeInventory();
    await runBootHooks();

    expect(
      reconcilerRun,
      'a switched-off module wrote warehouse/channel assignments at boot',
    ).not.toHaveBeenCalled();
  });

  it('still contributes its email defaults and assistant tools while off', async () => {
    registryCache.__setEnabledForTesting(ALL_IDS, { deactivated: ['inventory'] });

    const {
      runBootHooks,
      registeredEmailDefaults,
      registeredPromptTools,
      registeredSettingValidators,
      countryReferences,
      auditReferences,
    } = await composeInventory();
    await runBootHooks();

    expect(
      registeredEmailDefaults,
      'a contribution hook was probed, so switching the module back on at runtime would ' +
        'contribute nothing until the next restart',
    ).toEqual(['low_stock_alert', 'low_stock_digest', 'stock_sync_variants', 'availability_back_in_stock']);
    expect(registeredPromptTools.length).toBeGreaterThan(0);
    expect(registeredSettingValidators).toContain('inventory.fulfilment_strategy');
    expect(
      countryReferences.owners(),
      'the warehouse country scanner was probed too, so an operator can now delete a ' +
        'country a deactivated warehouse still sits in',
    ).toContain('inventory');
    expect(
      auditReferences.owners(),
      'the audit label resolver was probed, so an operator switching the module back on ' +
        'would read raw warehouse ids on the dashboard until the next restart',
    ).toContain('inventory');
  });

  it('reconciles again once the module is back on', async () => {
    const { runBootHooks } = await composeInventory();
    await runBootHooks();

    expect(reconcilerRun).toHaveBeenCalledTimes(1);
  });
});
