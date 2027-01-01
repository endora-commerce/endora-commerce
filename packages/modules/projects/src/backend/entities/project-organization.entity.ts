import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { RuleScoped } from '@endora-commerce/platform/tenancy';

/**
 * An Organization a Project is for — the one foreign key out of the module
 * (`organizations`, `on delete restrict`). Read only through `ProjectAccess`.
 */
@RuleScoped()
@Entity({ tableName: 'project_organizations' })
export class ProjectOrganization {
  [OptionalProps]?: 'roleId';

  @PrimaryKey({ type: 'uuid' })
  projectId!: string;

  @PrimaryKey({ type: 'uuid' })
  organizationId!: string;

  /**
   * The Organization's role in the Project (`specs/223-project-value-and-parties/`
   * FR-029) — at most one, as the pair is the key; `null` for none. Refers to
   * `project_organization_roles`, `on delete restrict`.
   */
  @Property({ type: 'uuid', nullable: true })
  roleId?: string | null = null;
}
