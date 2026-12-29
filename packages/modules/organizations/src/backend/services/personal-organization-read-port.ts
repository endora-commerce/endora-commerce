import type { EntityManager } from '@mikro-orm/postgresql';
import type { PersonalOrganizationReadPort } from '@endora-commerce/contracts';
import { Organization } from '../entities/organization.entity.js';

/** How long an answer is kept: the storefront's footer asks, on every page. */
export const PERSONAL_ORGANIZATION_ANSWER_TTL_MS = 5 * 60_000;

/** `personalOrganizationReadPort` — whether the shop has a private customer at all (issue #905). */
export class PersonalOrganizationReadService implements PersonalOrganizationReadPort {
  #answer: { readonly exists: boolean; readonly until: number } | null = null;

  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly now: () => number = Date.now,
  ) {}

  async anyExists(): Promise<boolean> {
    if (this.#answer && this.now() < this.#answer.until) return this.#answer.exists;
    // The same for every reader, so no reader's Organization may narrow it.
    const found = await this.emFactory().findOne(
      Organization,
      { isPersonal: true, deletedAt: null },
      { fields: ['id'], filters: false },
    );
    this.#answer = { exists: found !== null, until: this.now() + PERSONAL_ORGANIZATION_ANSWER_TTL_MS };
    return this.#answer.exists;
  }
}
