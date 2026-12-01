import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { OrgScoped } from '@endora-commerce/platform/tenancy';

/**
 * One Organization's slot values — the side row `form_extension_fixture` keeps
 * on `organizations.Organization` (`specs/187-side-table-extensions/`, declared
 * in the manifest's `extends`).
 *
 * Shaped as 187's rules require of a side table on `organizations`: one
 * primary-key property, a `uuid`, which **is** the Organization's id and a
 * cascading foreign key to it; and `@OrgScoped()` keyed by that same property,
 * so the tenancy filter is what makes another Organization's profile
 * "not found".
 */
@OrgScoped()
@Entity({ tableName: 'form_extension_fixture_organization_profiles' })
export class FormExtensionFixtureProfile {
  [OptionalProps]?: 'customerNumber' | 'dispatchPolicy' | 'updatedAt';

  @PrimaryKey({ type: 'uuid', fieldName: 'organization_id' })
  organizationId!: string;

  /** The customer number the shop's ERP gives the Organization. */
  @Property({ type: 'text', nullable: true })
  customerNumber: string | null = null;

  /** One of `DISPATCH_POLICIES`; core's `fulfilmentStrategy` holds its projection. */
  @Property({ type: 'text', nullable: true })
  dispatchPolicy: string | null = null;

  @Property({ type: 'timestamptz', onUpdate: () => new Date() })
  updatedAt: Date = new Date();
}
