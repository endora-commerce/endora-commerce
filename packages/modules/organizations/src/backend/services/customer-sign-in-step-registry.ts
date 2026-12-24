import type { CustomerSignInStep, CustomerSignInStepRegistryPort } from '@endora-commerce/contracts';

/**
 * What the modules do when a customer has signed in (issue #3096).
 *
 * **Enumeration policy: a step whose module is not present is not there.** Presence is asked at every
 * sign-in, so an operator's switch takes effect without a restart. The predicate is injected, so a test can
 * put it in either state.
 */
export class CustomerSignInStepRegistry implements CustomerSignInStepRegistryPort {
  private readonly steps = new Map<string, CustomerSignInStep>();

  constructor(private readonly isModulePresent: (moduleId: string) => boolean) {}

  register(step: CustomerSignInStep): void {
    const { code, contributorModuleId } = step;
    if (!code.startsWith(`${contributorModuleId}.`) || !/^[a-z0-9_]+\.[a-z0-9_]+$/.test(code)) {
      throw new Error(
        `Customer sign-in step '${code}' must be '${contributorModuleId}.<snake_case>': the module that registers it, then the step.`,
      );
    }
    const registered = this.steps.get(code);
    if (registered === step) return;
    if (registered) throw new Error(`Customer sign-in step '${code}' is already registered.`);
    this.steps.set(code, step);
  }

  /** The steps of the modules that are present, by code: the order does not depend on the composition's. */
  present(): readonly CustomerSignInStep[] {
    return [...this.steps.values()]
      .filter((step) => this.isModulePresent(step.contributorModuleId))
      .sort((a, b) => (a.code < b.code ? -1 : 1));
  }
}
