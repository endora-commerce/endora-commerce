import { describe, expect, it } from 'vitest';
import type { EffectiveFormsResponse, EffectiveMember } from '@endora-commerce/contracts';
import { FORM_LAYOUT_VECTORS } from '@endora-commerce/contracts/admin-forms.vectors';
import { declaredFamilyMembers } from '@endora-commerce/admin-kit/lib';

/**
 * `specs/193-admin-form-extensions/` T065d (WP-P7a; FR-123, D-300.85, D-300.86;
 * `contracts/field-slots.md` §5, `field-overrides.md` §2) — the kit's order of a family's live
 * members. The server serves each overridden member's position among its siblings
 * (`forms[].members`) and does not know which members exist; the consumer lays the live ones out
 * with the contracts' one `applyFieldMoves` (D-300.14), over one section in the host's base
 * order, and is told which named members it could not find, so it can ask whether they exist.
 */

type EffectiveForm = EffectiveFormsResponse['forms'][number];

const FAMILY = 'attributeValues.*';

const member = (key: string, extra: Partial<EffectiveMember> = {}): EffectiveMember => ({
  key,
  family: FAMILY,
  overriddenBy: [],
  operatorKinds: [],
  ...extra,
});

const formWith = (members: EffectiveMember[] | undefined): EffectiveForm => ({
  id: 'product.edit',
  fieldSet: 'product',
  fields: [],
  ...(members === undefined ? {} : { members }),
});

const LIVE = ['attributeValues.color', 'attributeValues.size', 'attributeValues.weight'] as const;

describe('declaredFamilyMembers (T065d)', () => {
  it('returns the live members unchanged with no effective form, or none for the family', () => {
    for (const effective of [undefined, formWith(undefined), formWith([member('optionValues.red', { family: 'optionValues.*', position: { module: 'acme', after: 'optionValues.blue' } })])]) {
      expect(declaredFamilyMembers({ effective, family: FAMILY, live: LIVE })).toEqual({ keys: [...LIVE], entries: new Map(), unresolved: [] });
    }
  });

  it('applies the served positions through applyFieldMoves, in (module id, key) order', () => {
    const effective = formWith([
      member('attributeValues.weight', { position: { module: 'custom_fields', before: 'attributeValues.color' } }),
      member('attributeValues.size', { position: { module: 'acme', after: 'attributeValues.weight' } }),
    ]);
    // acme moves size after weight first, then custom_fields moves weight before color.
    expect(declaredFamilyMembers({ effective, family: FAMILY, live: LIVE }).keys).toEqual(['attributeValues.weight', 'attributeValues.color', 'attributeValues.size']);
  });

  it('runs the member vector of FORM_LAYOUT_VECTORS', () => {
    const vectors = FORM_LAYOUT_VECTORS.filter((vector) => vector.family !== undefined);
    expect(vectors.length).toBeGreaterThan(0);
    for (const vector of vectors) {
      const effective = formWith(
        (vector.moves ?? []).map((move) =>
          member(move.key, {
            family: vector.family!,
            position: move.before !== undefined ? { module: move.moduleId, before: move.before } : { module: move.moduleId, after: move.after! },
          }),
        ),
      );
      const result = declaredFamilyMembers({ effective, family: vector.family!, live: vector.sections[0]!.keys });
      expect(result.keys, vector.name).toEqual(vector.expected[0]!.items);
    }
  });

  it('returns the served entry per live member, and none for a member that is not live', () => {
    const color = member('attributeValues.color', { label: { source: 'operator', text: { en: 'Shade' } } });
    const gone = member('attributeValues.gone', { label: { source: 'operator', text: { en: 'Gone' } } });
    const result = declaredFamilyMembers({ effective: formWith([color, gone]), family: FAMILY, live: LIVE });
    expect(result.entries).toEqual(new Map([['attributeValues.color', color]]));
    expect(result.keys).toEqual([...LIVE]);
  });

  it('lists as unresolved every member a served entry names, as target or anchor, that is not live — once, in key order', () => {
    const effective = formWith([
      member('attributeValues.gone', { label: { source: 'operator', text: { en: 'Gone' } } }),
      member('attributeValues.color', { position: { module: 'acme', after: 'attributeValues.alsoGone' } }),
      member('attributeValues.size', { position: { module: 'acme', before: 'attributeValues.gone' } }),
      member('attributeValues.weight', { position: { module: 'acme', after: 'attributeValues.color' } }),
    ]);
    const result = declaredFamilyMembers({ effective, family: FAMILY, live: LIVE });
    expect(result.unresolved).toEqual(['attributeValues.alsoGone', 'attributeValues.gone']);
    // A move on an anchor that is not live is ignored: color keeps its base place.
    expect(result.keys).toEqual(['attributeValues.color', 'attributeValues.weight', 'attributeValues.size']);
  });
});
