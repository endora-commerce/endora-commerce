import { ERROR_CODES, type SeparatorInput } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { LineGroupingPlan, PlannedLineGroup, StoredLineGroup } from './line-grouping.js';

/**
 * `specs/208-quote-line-editing/` (research R-3, data-model §1.2) — the plan of
 * a separator write.
 *
 * Pure: it reads the stored groups, separators and lines (in display order),
 * the stored row each body line was paired with (`pairLines`) and the grouping
 * plan (`planLineGrouping`), and answers which separators to keep (with their
 * new place and title), which to create and which to remove. The writers
 * (`modify`, `createOnBehalf`, the customer's `patchDraft`) write it inside
 * their row lock, after the groups. It never moves a line (I-S4).
 *
 * - A body **with** `separators` replaces them: an `id` keeps a stored
 *   separator (renamed, moved), one without is created, a stored one the body
 *   leaves out is removed. `groupKey` names a body group — or, in a body
 *   without `groups`, a stored group by its id. `lineIndex` may be at most the
 *   number of body lines in that section. Refusals name the entry:
 *   `400 VALIDATION_FAILED` at `separators.<i>.<field>`.
 * - A body **without** them keeps every stored separator and re-anchors it: it
 *   stays before the stored line it preceded, as the pairing maps that line;
 *   if that line is gone (or left its section), before the next surviving line
 *   of the old order in the same section; if none survives, right after the
 *   last surviving earlier one — so a line the writer added lands after the
 *   separators — else at the end. A separator whose group the body deletes
 *   goes to the end of the ungrouped section, in its old order (F2).
 *
 * Ordinals are always rewritten as a set: `0…m-1` per `(section, lineIndex)`.
 */

/** The part of a stored separator the plan reads. */
export interface StoredSeparatorRow {
  readonly id: string;
  readonly groupId: string | null;
  readonly lineIndex: number;
  readonly ordinal: number;
  readonly title: string;
}

/** The part of a stored line the plan reads; `pairedRows` hold the same rows. */
export interface SeparatorAnchorRow {
  readonly id: string;
  readonly groupId?: string | null | undefined;
}

export interface PlannedSeparator {
  readonly title: string;
  readonly group: PlannedLineGroup;
  readonly lineIndex: number;
  readonly ordinal: number;
}

export interface SeparatorPlan {
  readonly keep: (PlannedSeparator & { readonly id: string })[];
  readonly create: PlannedSeparator[];
  readonly remove: string[];
}

const sectionOf = (group: PlannedLineGroup): string =>
  group === null ? '' : group.kind === 'existing' ? `id:${group.id}` : `key:${group.key}`;

export function planSeparators(input: {
  readonly storedGroups: readonly StoredLineGroup[];
  /** In display order. */
  readonly storedLines: readonly SeparatorAnchorRow[];
  readonly storedSeparators: readonly StoredSeparatorRow[];
  /** Index-aligned with the body's lines: the stored row each one is, or `null` for a new line. */
  readonly pairedRows: readonly (SeparatorAnchorRow | null)[];
  readonly grouping: LineGroupingPlan;
  readonly body: {
    readonly groups?: readonly { readonly key: string; readonly id?: string | undefined }[] | undefined;
    readonly separators?: readonly SeparatorInput[] | undefined;
  };
}): SeparatorPlan {
  const { grouping } = input;
  // Each new section's size, as the grouping plan numbers its lines.
  const sizeOf = new Map<string, number>();
  for (const line of grouping.lines) {
    const key = sectionOf(line.group);
    sizeOf.set(key, Math.max(sizeOf.get(key) ?? 0, line.position + 1));
  }
  const placed =
    input.body.separators !== undefined
      ? replaceSeparators(input, input.body.separators, sizeOf)
      : reanchorSeparators(input, sizeOf);
  return numberOrdinals(placed);
}

interface Placement {
  readonly id: string | null;
  readonly title: string;
  readonly group: PlannedLineGroup;
  readonly lineIndex: number;
}

function replaceSeparators(
  input: Parameters<typeof planSeparators>[0],
  separators: readonly SeparatorInput[],
  sizeOf: ReadonlyMap<string, number>,
): { placements: Placement[]; remove: string[] } {
  const storedIds = new Set(input.storedSeparators.map((separator) => separator.id));
  const storedGroupIds = new Set(input.storedGroups.map((group) => group.id));
  const bodyGroupByKey = new Map((input.body.groups ?? []).map((group) => [group.key, group]));
  const issues: { path: string; issue: string }[] = [];
  const seen = new Set<string>();
  const placements: Placement[] = [];

  separators.forEach((separator, index) => {
    let failed = false;
    if (separator.id !== undefined) {
      if (!storedIds.has(separator.id)) {
        issues.push({ path: `separators.${index}.id`, issue: 'Not a separator of this quote request.' });
        failed = true;
      } else if (seen.has(separator.id)) {
        issues.push({ path: `separators.${index}.id`, issue: 'Two separators name the same separator.' });
        failed = true;
      } else {
        seen.add(separator.id);
      }
    }
    let group: PlannedLineGroup = null;
    if (separator.groupKey !== null) {
      if (input.body.groups !== undefined) {
        const bodyGroup = bodyGroupByKey.get(separator.groupKey);
        group = bodyGroup?.id !== undefined ? { kind: 'existing', id: bodyGroup.id } : { kind: 'new', key: separator.groupKey };
      } else if (storedGroupIds.has(separator.groupKey)) {
        group = { kind: 'existing', id: separator.groupKey };
      } else {
        issues.push({ path: `separators.${index}.groupKey`, issue: 'Not a group of this quote request.' });
        return;
      }
    }
    if (separator.lineIndex > (sizeOf.get(sectionOf(group)) ?? 0)) {
      issues.push({ path: `separators.${index}.lineIndex`, issue: 'Past the last line of its section.' });
      return;
    }
    if (!failed) placements.push({ id: separator.id ?? null, title: separator.title, group, lineIndex: separator.lineIndex });
  });

  if (issues.length > 0) {
    throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, 'A separator cannot be placed.', issues);
  }
  return { placements, remove: input.storedSeparators.filter((separator) => !seen.has(separator.id)).map((s) => s.id) };
}

function reanchorSeparators(
  input: Parameters<typeof planSeparators>[0],
  sizeOf: ReadonlyMap<string, number>,
): { placements: Placement[]; remove: string[] } {
  const { grouping } = input;
  const storedGroupIds = new Set(input.storedGroups.map((group) => group.id));
  const deleted = new Set(grouping.deleteGroupIds);
  const oldSectionOf = (groupId: string | null | undefined): string | null =>
    groupId != null && storedGroupIds.has(groupId) ? groupId : null;

  // Each stored line's new place: its section and position, when a body line is it.
  const newPlace = new Map<string, { section: string; position: number }>();
  input.pairedRows.forEach((row, index) => {
    const line = grouping.lines[index];
    if (row && line) newPlace.set(row.id, { section: sectionOf(line.group), position: line.position });
  });
  const oldLines = new Map<string | null, SeparatorAnchorRow[]>();
  for (const line of input.storedLines) {
    const key = oldSectionOf(line.groupId);
    oldLines.set(key, [...(oldLines.get(key) ?? []), line]);
  }

  // The stored display order: sections by group position (ungrouped last), then slot and ordinal.
  const groupRank = new Map([...input.storedGroups].sort((a, b) => a.position - b.position).map((g, i) => [g.id, i]));
  const rank = (separator: StoredSeparatorRow): number => {
    const group = oldSectionOf(separator.groupId);
    return group === null ? groupRank.size : (groupRank.get(group) ?? groupRank.size);
  };
  const ordered = input.storedSeparators
    .map((separator, index) => ({ separator, index }))
    .sort(
      (a, b) =>
        rank(a.separator) - rank(b.separator) ||
        a.separator.lineIndex - b.separator.lineIndex ||
        a.separator.ordinal - b.separator.ordinal ||
        a.index - b.index,
    )
    .map((entry) => entry.separator);

  const kept: Placement[] = [];
  const moved: Placement[] = [];
  for (const separator of ordered) {
    const oldGroup = oldSectionOf(separator.groupId);
    if (oldGroup !== null && deleted.has(oldGroup)) {
      moved.push({ id: separator.id, title: separator.title, group: null, lineIndex: sizeOf.get('') ?? 0 });
      continue;
    }
    const group: PlannedLineGroup = oldGroup === null ? null : { kind: 'existing', id: oldGroup };
    const section = sectionOf(group);
    const lines = oldLines.get(oldGroup) ?? [];
    const anchor = Math.min(Math.max(separator.lineIndex, 0), lines.length);
    const inSection = (line: SeparatorAnchorRow) => {
      const place = newPlace.get(line.id);
      return place !== undefined && place.section === section ? place : undefined;
    };
    let lineIndex: number | undefined;
    for (const line of lines.slice(anchor)) {
      const place = inSection(line);
      if (place) {
        lineIndex = place.position;
        break;
      }
    }
    if (lineIndex === undefined) {
      const earlier = lines.slice(0, anchor).flatMap((line) => {
        const place = inSection(line);
        return place ? [place.position] : [];
      });
      lineIndex = earlier.length > 0 ? Math.max(...earlier) + 1 : (sizeOf.get(section) ?? 0);
    }
    kept.push({ id: separator.id, title: separator.title, group, lineIndex });
  }
  return { placements: [...kept, ...moved], remove: [] };
}

/**
 * Ordinals per slot, as a set, in the order given: the body's order, or for a
 * re-anchor the stored display order with the separators of deleted groups last.
 */
function numberOrdinals({ placements, remove }: { placements: Placement[]; remove: string[] }): SeparatorPlan {
  const next = new Map<string, number>();
  const keep: SeparatorPlan['keep'] = [];
  const create: SeparatorPlan['create'] = [];
  for (const placement of placements) {
    const slot = `${sectionOf(placement.group)}@${placement.lineIndex}`;
    const ordinal = next.get(slot) ?? 0;
    next.set(slot, ordinal + 1);
    const planned = { title: placement.title, group: placement.group, lineIndex: placement.lineIndex, ordinal };
    if (placement.id !== null) keep.push({ id: placement.id, ...planned });
    else create.push(planned);
  }
  return { keep, create, remove };
}
