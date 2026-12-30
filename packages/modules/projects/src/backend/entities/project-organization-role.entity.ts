import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property, Unique } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/**
 * An Organization role — what an Organization does in one Project: *Designer*,
 * *Installer*, … (`specs/223-project-value-and-parties/` FR-026, data-model §2).
 * A label on the pair (`project_organizations.role_id`); it grants and withdraws
 * no permission (FR-031) and does not change who sees the Project (FR-032).
 *
 * Platform-wide configuration, in the shape of {@link ProjectRole}. The platform
 * seeds none (FR-027), so `isSystem` is always `false`. An archived role stays
 * on the Projects that hold it and is no longer handed out.
 */
@GlobalEntity()
@Entity({ tableName: 'project_organization_roles' })
export class ProjectOrganizationRole {
  [OptionalProps]?: 'id' | 'name' | 'isSystem' | 'archivedAt' | 'createdAt' | 'updatedAt';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  /** The slug of the default name when the role was added; immutable. */
  @Property({ type: 'text' })
  @Unique()
  code!: string;

  /** Names per translation language, e.g. `{ en: 'Installer', pl: 'Wykonawca', de: 'Monteur' }`, read with `pickOperatorText`. */
  @Property({ type: 'json' })
  name: Record<string, string> = {};

  /** Fallback when the reader's language is missing from `name`. */
  @Property({ type: 'text' })
  defaultName!: string;

  @Property({ type: 'boolean' })
  isSystem: boolean = false;

  @Property({ type: 'datetime', nullable: true })
  archivedAt?: Date | null;

  @Property({ type: 'integer' })
  position!: number;

  @Property({ type: 'datetime', onCreate: () => new Date() })
  createdAt: Date = new Date();

  @Property({ type: 'datetime', onUpdate: () => new Date() })
  updatedAt: Date = new Date();
}
