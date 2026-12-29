import { BigIntType, OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property, Unique } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/** The unique key's name, which the layout Commands match a concurrent first write by. */
export const FORM_LAYOUT_OVERRIDE_UNIQUE = 'custom_field_form_layout_overrides_form_field_unique';

/**
 * One operator override of one field on one admin form
 * (`specs/193-admin-form-extensions/` FR-090, `contracts/operator-form-layout.md`
 * §1): presentation only — what an API accepts never reads it (FR-100).
 *
 * `fieldKey` is a core key, a family member (`attributeValues.color`) or a
 * slot's wire key (`<moduleId>.<localKey>`). Texts are `{ <language>: text }`
 * with English and any other translation language the operator filled in, or
 * `null` when the operator left that kind to code and core. At most one of `before` and `after`. A row with
 * nothing set is deleted, not kept. `version` is the optimistic-concurrency
 * token the screen sends back; the Commands keep it.
 *
 * Platform-global deployment configuration (`@GlobalEntity`), like the
 * definitions beside it: no tenant data.
 */
@GlobalEntity()
@Entity({ tableName: 'custom_field_form_layout_overrides' })
@Unique({ name: FORM_LAYOUT_OVERRIDE_UNIQUE, properties: ['formId', 'fieldKey'] })
export class FormLayoutOverride {
  [OptionalProps]?: 'id' | 'labels' | 'helps' | 'placeholders' | 'section' | 'before' | 'after' | 'hidden' | 'readOnly' | 'version' | 'updatedAt';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'text' })
  formId!: string;

  @Property({ type: 'text' })
  fieldKey!: string;

  @Property({ type: 'json', nullable: true })
  labels: Record<string, string> | null = null;

  @Property({ type: 'json', nullable: true })
  helps: Record<string, string> | null = null;

  @Property({ type: 'json', nullable: true })
  placeholders: Record<string, string> | null = null;

  @Property({ type: 'text', nullable: true })
  section: string | null = null;

  @Property({ type: 'text', nullable: true })
  before: string | null = null;

  @Property({ type: 'text', nullable: true })
  after: string | null = null;

  @Property({ type: 'boolean' })
  hidden: boolean = false;

  @Property({ type: 'boolean' })
  readOnly: boolean = false;

  /**
   * Drawn from `custom_field_form_layout_version_seq` on every write, never
   * reused; no stored row reads `0` (D-300.43). Read as a number: a sequence
   * that outgrew 2^53 would be a different deployment's problem.
   */
  @Property({ type: new BigIntType('number') })
  version: number = 0;

  @Property({ type: 'datetime' })
  updatedAt: Date = new Date();
}
