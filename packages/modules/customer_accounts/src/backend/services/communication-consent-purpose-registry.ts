import {
  communicationConsentPurposeCodeSchema,
  type CommunicationConsentPurpose,
  type CommunicationConsentPurposeRegistryPort,
} from '@endora-commerce/contracts';

/**
 * The consent purposes other modules declare
 * (`specs/215-product-reviews/contracts/communication-consents.md` §1).
 *
 * **Enumeration policy: a purpose whose module is not present is not there.** Presence is asked at every
 * read, so an operator's switch takes effect without a restart, and nothing of an absent module is called.
 * Whatever must keep working without the module (the stored consents, their withdrawal) never reads this
 * registry. The predicate is injected, so a test can put it in either state.
 */
export class CommunicationConsentPurposeRegistry implements CommunicationConsentPurposeRegistryPort {
  private readonly purposes = new Map<string, CommunicationConsentPurpose>();

  constructor(private readonly isModulePresent: (moduleId: string) => boolean) {}

  register(purpose: CommunicationConsentPurpose): void {
    const { code, contributorModuleId } = purpose;
    if (!communicationConsentPurposeCodeSchema.safeParse(code).success || !code.startsWith(`${contributorModuleId}.`)) {
      throw new Error(
        `Communication-consent purpose '${code}' must be '${contributorModuleId}.<snake_case>': the module that declares it, then the purpose.`,
      );
    }
    const declared = this.purposes.get(code);
    if (declared === purpose) return;
    if (declared) throw new Error(`Communication-consent purpose '${code}' is already declared.`);
    this.purposes.set(code, purpose);
  }

  /** The purpose, or `null` when nobody declares the code or its module is not present. */
  available(code: string): CommunicationConsentPurpose | null {
    const purpose = this.purposes.get(code);
    return purpose !== undefined && this.isModulePresent(purpose.contributorModuleId) ? purpose : null;
  }

  /** Whether any present module declares a purpose. */
  offered(): boolean {
    return [...this.purposes.values()].some((purpose) => this.isModulePresent(purpose.contributorModuleId));
  }
}
