import {
  BUILT_IN_QUOTE_TRIGGERS,
  quoteTriggerCodeSchema,
  type QuoteTriggerRegistryPort,
  type RegisteredQuoteTrigger,
} from '@endora-commerce/contracts';

/**
 * The quote triggers the trigger mapping offers (`specs/209-quote-led-crm/` FR-047,
 * contracts/events-and-ports.md §8): CRM's built-ins (`BUILT_IN_QUOTE_TRIGGERS`), derived from the quote's own events
 * and record, and any trigger another module registers and fires through
 * `opportunityCommandPort.applyQuoteTrigger`.
 *
 * A contribution seam, registered ungated as `quoteTriggerRegistry` and pushed into from a
 * contributor's contribution-only boot hook, as the transition guard registry is.
 *
 * **Enumeration policy, applied when read**: a trigger whose owner module is not effectively
 * present is not listed and is not a known code; its stored mapping row is kept, so switching
 * the owner back on brings it back without a restart.
 */
export class QuoteTriggerRegistry implements QuoteTriggerRegistryPort {
  readonly #triggers: RegisteredQuoteTrigger[] = BUILT_IN_QUOTE_TRIGGERS.map((code) => ({
    ownerModuleId: 'crm',
    code,
    labelKey: `quoteLed.trigger.${code}.label`,
  }));

  constructor(private readonly isModulePresent: (moduleId: string) => boolean) {}

  /**
   * Adds a trigger. A code outside {@link quoteTriggerCodeSchema}, or one another owner already
   * registered, is a contributor's defect and is thrown at boot; the same owner registering the
   * same code again is a no-op.
   */
  register(trigger: { ownerModuleId: string; code: string; labelKey: string; descriptionKey?: string }): void {
    if (!quoteTriggerCodeSchema.safeParse(trigger.code).success) {
      throw new Error(
        `Quote trigger code "${trigger.code}" of module "${trigger.ownerModuleId}" is not snake_case (at most 64 characters).`,
      );
    }
    const existing = this.#triggers.find((entry) => entry.code === trigger.code);
    if (existing !== undefined) {
      if (existing.ownerModuleId === trigger.ownerModuleId) return;
      throw new Error(
        `Quote trigger code "${trigger.code}" of module "${trigger.ownerModuleId}" is already registered by "${existing.ownerModuleId}".`,
      );
    }
    this.#triggers.push(Object.freeze({ ...trigger }));
  }

  /** The triggers whose owner is effectively present: the built-ins first, then in registration order. */
  list(): readonly RegisteredQuoteTrigger[] {
    return this.#triggers.filter((trigger) => this.isModulePresent(trigger.ownerModuleId));
  }

  /** Whether `code` is a trigger a present owner offers — what a mapping write and a fired trigger are held to. */
  has(code: string): boolean {
    return this.list().some((trigger) => trigger.code === code);
  }
}
