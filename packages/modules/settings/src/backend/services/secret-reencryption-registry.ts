import type { SecretReencryptionRegistryPort, SecretReencryptionStore } from '@endora-commerce/contracts';
import type { ModulePresencePort } from './settings-admin.service.js';

/**
 * The stores outside the settings that `settings reencrypt-secrets` covers (issue #3020). A module that
 * keeps values under `SETTINGS_SECRET_ENCRYPTION_KEY` pushes its store from a boot hook, and re-encrypts its
 * own rows: `settings` never learns what they are.
 *
 * A store whose module is switched off is skipped and named by {@link absent}, so an operator does not
 * remove the previous key while it still has values under it.
 */
export class SecretReencryptionRegistry implements SecretReencryptionRegistryPort {
  private readonly stores: SecretReencryptionStore[] = [];

  /** Absent where there is no lifecycle: every contributor then counts as present. */
  constructor(private readonly presence?: ModulePresencePort) {}

  register(store: SecretReencryptionStore): void {
    this.stores.push(store);
  }

  present(): readonly SecretReencryptionStore[] {
    return this.stores.filter((store) => this.isPresent(store));
  }

  absent(): readonly SecretReencryptionStore[] {
    return this.stores.filter((store) => !this.isPresent(store));
  }

  private isPresent(store: SecretReencryptionStore): boolean {
    return this.presence?.presenceOf(store.contributorModuleId) ?? true;
  }
}
