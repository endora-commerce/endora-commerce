/**
 * The polymorphic-reference advisory of `check:merge-participation` (issue
 * #2070). The coverage rule derives its population from property names
 * (`organizationId`, `*OrganizationId`, …), so a reference held behind a
 * discriminator — `targetType` / `targetId` — is invisible to it, and a module
 * holding one is reported complete though it declares nothing. The advisory
 * names such a pair so its author decides; it is never a finding and never
 * moves the exit code.
 */
import { describe, expect, it } from 'vitest';

import type { MergeDeclarationWithModule } from '@endora-commerce/contracts';

import {
  checkMergeParticipation,
  describeAdvisory,
  polymorphicCandidatesFromSource,
  polymorphicReferenceAdvisories,
} from './merge-participation.js';

const SOURCE = `
import { Entity, ManyToOne, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';

type LinkKind = 'post' | 'category';

@Entity({ tableName: 'notes' })
export class Note {
  @PrimaryKey({ type: 'uuid' })
  id!: string;

  /** What the note is about: an organization, an order, … */
  @Property({ type: 'text' })
  targetType!: string;

  @Property({ type: 'uuid' })
  targetId!: string;

  /** A discriminator with no partner column. */
  @Property({ type: 'string' })
  channelType!: string;

  /** A numeric partner is not an id a merge could move. */
  @Property({ type: 'string' })
  counterType!: string;

  @Property({ type: 'integer' })
  counterId!: number;

  /** A relation is a typed FK, not a polymorphic one. */
  @Property({ type: 'string' })
  ownerType!: string;

  @ManyToOne(() => Note)
  ownerId!: Note;

  /** An external key held as text, behind a discriminator. */
  @Property({ columnType: 'varchar(32)' })
  subjectKind!: string;

  @Property({ columnType: 'varchar(255)' })
  subjectKey!: string;

  /** A discriminator whose declared values name no mergeable host. */
  @Property({ type: 'string' })
  linkKind!: LinkKind;

  @Property({ type: 'uuid' })
  linkId!: string;

  @Property({ type: 'string' })
  sourceKind!: 'manual' | 'import';

  @Property({ type: 'uuid' })
  sourceId!: string;

  /** Not persisted: no decorator. */
  scratchType?: string;
  scratchId?: string;
}

@Entity()
export class Mapping {
  @PrimaryKey() id!: string;

  /** Its literal values include a host, so it stays a candidate. */
  @Property({ type: 'string' })
  entityType!: 'organization' | 'product';

  @Property()
  entityId!: string;

  // merge-participation: no-host-reference — names a warehouse bin, never a mergeable record
  @Property({ type: 'string' })
  binType!: string;

  @Property({ type: 'uuid' })
  binId!: string;
}
`;

const candidates = polymorphicCandidatesFromSource(SOURCE, 'note.entity.ts').map((candidate) => ({
  moduleId: 'notes',
  ...candidate,
}));

const declaration = (references: MergeDeclarationWithModule['references'], moduleId = 'notes'): MergeDeclarationWithModule => ({
  moduleId,
  host: 'organization',
  key: 'notes',
  phase: 'records',
  references,
});

const advised = (declarations: MergeDeclarationWithModule[]): string[] =>
  polymorphicReferenceAdvisories({ candidates, declarations }).map(
    (advisory) => `${advisory.entity}.${advisory.property}:${advisory.discriminator}`,
  );

describe('polymorphicCandidatesFromSource', () => {
  it('pairs <p>Type / <p>Kind with a string-typed <p>Id / <p>Key / <p>Ref, and nothing else', () => {
    expect(candidates.map((c) => `${c.entity}.${c.property}:${c.discriminator}`)).toEqual([
      'Note.targetId:targetType',
      'Note.subjectKey:subjectKind',
      'Mapping.entityId:entityType',
    ]);
  });
});

describe('polymorphicReferenceAdvisories', () => {
  it('red: advises every undeclared pair, sorted, with a message that names the declaration to write', () => {
    expect(advised([])).toEqual([
      'Mapping.entityId:entityType',
      'Note.subjectKey:subjectKind',
      'Note.targetId:targetType',
    ]);
    const [first] = polymorphicReferenceAdvisories({ candidates, declarations: [] });
    expect(first?.kind).toBe('undeclared-polymorphic-reference');
    expect(describeAdvisory(first!)).toMatch(/^\[advisory\] notes Mapping\.entityId \(discriminator entityType\): /);
    expect(first?.message).toMatch(/polymorphic: \{ discriminator: 'entityType'/);
  });

  it('green: a declaration of the module naming the pair silences it, whatever its disposition', () => {
    expect(
      advised([
        declaration([
          {
            entity: 'Note',
            property: 'targetId',
            polymorphic: { discriminator: 'targetType', value: 'organization' },
            disposition: 're_point',
          },
          { entity: 'Note', property: 'subjectKey', disposition: 'kept' },
        ]),
      ]),
    ).toEqual(['Mapping.entityId:entityType']);
  });

  it('a declaration by another module does not silence it', () => {
    expect(
      advised([declaration([{ entity: 'Note', property: 'targetId', disposition: 're_point' }], 'elsewhere')]),
    ).toContain('Note.targetId:targetType');
  });

  it('is deterministic: the same input in any order gives the same output', () => {
    const forward = polymorphicReferenceAdvisories({ candidates, declarations: [] });
    const backward = polymorphicReferenceAdvisories({ candidates: [...candidates].reverse(), declarations: [] });
    expect(backward).toEqual(forward);
  });
});

describe('the coverage verdict is untouched', () => {
  it('an advisory is not a finding', () => {
    const population = [{ moduleId: 'notes', entity: 'Note', properties: ['id', 'targetType', 'targetId'] }];
    expect(checkMergeParticipation({ population, declarations: [] }).findings).toEqual([]);
  });
});
