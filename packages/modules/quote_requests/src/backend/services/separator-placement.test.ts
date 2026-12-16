import { describe, expect, it } from 'vitest';
import { HttpError } from '@endora-commerce/platform/http';
import type { SeparatorInput } from '@endora-commerce/contracts';
import { planLineGrouping, type StoredLineGroup } from './line-grouping.js';
import { planSeparators, type SeparatorPlan, type StoredSeparatorRow } from './separator-placement.js';

/**
 * `specs/208-quote-line-editing/` T007 — the pure planner of a separator write
 * (research R-3, data-model §1.2 I-S1 … I-S4). A body carrying `separators`
 * replaces them; a body without keeps every stored separator before the line
 * it preceded, through the line pairing the writer already computed.
 */

const G1 = '11111111-1111-4111-8111-111111111111';
const G2 = '22222222-2222-4222-8222-222222222222';
const S1 = 'aaaaaaa1-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const S2 = 'aaaaaaa2-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const S3 = 'aaaaaaa3-aaaa-4aaa-8aaa-aaaaaaaaaaa3';
const S4 = 'aaaaaaa4-aaaa-4aaa-8aaa-aaaaaaaaaaa4';
const FOREIGN = '99999999-9999-4999-8999-999999999999';

const GROUPS: StoredLineGroup[] = [
  { id: G1, name: 'Ground floor', position: 0 },
  { id: G2, name: 'First floor', position: 1 },
];

interface Row {
  id: string;
  groupId: string | null;
}

const row = (id: string, groupId: string | null = null): Row => ({ id, groupId });
const sep = (id: string, groupId: string | null, lineIndex: number, ordinal = 0, title = id): StoredSeparatorRow => ({
  id,
  groupId,
  lineIndex,
  ordinal,
  title,
});

/** Plan with the stored groups kept (a body without `groups`) and `paired` naming stored rows. */
function plan(input: {
  storedLines: Row[];
  storedSeparators: StoredSeparatorRow[];
  /** Body lines: the stored row id each one is, or `null` for a new line. */
  paired: (string | null)[];
  groups?: { key: string; id?: string; name: string }[];
  itemGroupKeys?: (string | null)[];
  separators?: SeparatorInput[];
  storedGroups?: StoredLineGroup[];
}): SeparatorPlan {
  const storedGroups = input.storedGroups ?? GROUPS;
  const pairedRows = input.paired.map((id) => (id === null ? null : input.storedLines.find((r) => r.id === id)!));
  const items = input.paired.map((_, index) => ({ groupKey: input.itemGroupKeys?.[index] ?? null }));
  const grouping = planLineGrouping({ storedGroups, body: { groups: input.groups, items }, pairedRows });
  return planSeparators({
    storedGroups,
    storedLines: input.storedLines,
    storedSeparators: input.storedSeparators,
    pairedRows,
    grouping,
    body: { groups: input.groups, separators: input.separators },
  });
}

/** Each planned separator as `id-or-title@group:lineIndex#ordinal`, keep and create alike. */
function placed(result: SeparatorPlan): string[] {
  const group = (g: SeparatorPlan['keep'][number]['group']): string =>
    g === null ? '-' : g.kind === 'existing' ? (g.id === G1 ? 'G1' : g.id === G2 ? 'G2' : g.id) : `new:${g.key}`;
  return [
    ...result.keep.map((s) => `${s.id === S1 ? 'S1' : s.id === S2 ? 'S2' : s.id === S3 ? 'S3' : s.id === S4 ? 'S4' : s.id}@${group(s.group)}:${s.lineIndex}#${s.ordinal}`),
    ...result.create.map((s) => `${s.title}@${group(s.group)}:${s.lineIndex}#${s.ordinal}`),
  ].sort();
}

function refusal(fn: () => unknown): { status: number; paths: string[] } {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(HttpError);
    const error = err as HttpError;
    return { status: error.statusCode, paths: ((error.details ?? []) as { path: string }[]).map((d) => d.path) };
  }
  throw new Error('expected a refusal');
}

describe('planSeparators — (a) a body carrying separators replaces them', () => {
  const storedLines = [row('a1', G1), row('a2', G1), row('u1')];

  it('keeps ids, creates new ones, deletes the stored ones left out, renaming as sent', () => {
    const result = plan({
      storedLines,
      storedSeparators: [sep(S1, G1, 0), sep(S2, null, 1)],
      paired: ['a1', 'a2', 'u1'],
      separators: [
        { id: S1, title: 'Renamed', groupKey: G1, lineIndex: 2 },
        { title: 'New', groupKey: null, lineIndex: 0 },
      ],
    });
    expect(result.remove).toEqual([S2]);
    expect(result.keep).toEqual([{ id: S1, title: 'Renamed', group: { kind: 'existing', id: G1 }, lineIndex: 2, ordinal: 0 }]);
    expect(result.create).toEqual([{ title: 'New', group: null, lineIndex: 0, ordinal: 0 }]);
  });

  it('numbers ordinals per slot in body order', () => {
    const result = plan({
      storedLines,
      storedSeparators: [],
      paired: ['a1', 'a2', 'u1'],
      separators: [
        { title: 'A', groupKey: null, lineIndex: 1 },
        { title: 'B', groupKey: G1, lineIndex: 1 },
        { title: 'C', groupKey: null, lineIndex: 1 },
        { title: 'D', groupKey: null, lineIndex: 0 },
      ],
    });
    expect(placed(result)).toEqual(['A@-:1#0', 'B@G1:1#0', 'C@-:1#1', 'D@-:0#0']);
  });

  it('resolves a groupKey to a body group — kept or new — when the body carries groups', () => {
    const result = plan({
      storedLines,
      storedSeparators: [],
      paired: ['a1', null, 'u1'],
      groups: [
        { key: 'g1', id: G1, name: 'Ground floor' },
        { key: 'n', name: 'Options' },
      ],
      itemGroupKeys: ['g1', 'n', null],
      separators: [
        { title: 'In g1', groupKey: 'g1', lineIndex: 1 },
        { title: 'In new', groupKey: 'n', lineIndex: 0 },
      ],
    });
    expect(placed(result)).toEqual(['In g1@G1:1#0', 'In new@new:n:0#0']);
  });

  it('refuses an index past the section end, a group not of this quote and an id not of this quote, naming each', () => {
    const result = refusal(() =>
      plan({
        storedLines,
        storedSeparators: [sep(S1, null, 0)],
        paired: ['a1', 'a2', 'u1'],
        separators: [
          { title: 'Fine', groupKey: G1, lineIndex: 2 },
          { title: 'Too far', groupKey: G1, lineIndex: 3 },
          { title: 'Foreign group', groupKey: FOREIGN, lineIndex: 0 },
          { id: FOREIGN, title: 'Foreign id', groupKey: null, lineIndex: 0 },
          { id: S1, title: 'Twice', groupKey: null, lineIndex: 0 },
          { id: S1, title: 'Twice', groupKey: null, lineIndex: 0 },
        ],
      }),
    );
    expect(result.status).toBe(400);
    expect(result.paths).toEqual(['separators.1.lineIndex', 'separators.2.groupKey', 'separators.3.id', 'separators.5.id']);
  });

  it("(a') a body that deletes a group deletes that group's separators it leaves out", () => {
    const result = plan({
      storedLines,
      storedSeparators: [sep(S1, G2, 0), sep(S2, G1, 0)],
      paired: ['a1', 'a2', 'u1'],
      groups: [{ key: 'g1', id: G1, name: 'Ground floor' }],
      itemGroupKeys: ['g1', 'g1', null],
      separators: [{ id: S2, title: S2, groupKey: 'g1', lineIndex: 0 }],
    });
    expect(result.remove).toEqual([S1]);
    expect(placed(result)).toEqual(['S2@G1:0#0']);
  });
});

describe('planSeparators — (b) a body without separators re-anchors them', () => {
  // G1: a1 a2 a3 · G2: b1 · ungrouped: u1 u2
  const storedLines = [row('a1', G1), row('a2', G1), row('a3', G1), row('b1', G2), row('u1'), row('u2')];
  const all = ['a1', 'a2', 'a3', 'b1', 'u1', 'u2'];

  it('changes nothing when every line survives in place', () => {
    const storedSeparators = [sep(S1, G1, 0), sep(S2, G1, 2), sep(S3, null, 2), sep(S4, G2, 1)];
    const result = plan({ storedLines, storedSeparators, paired: all });
    expect(result.remove).toEqual([]);
    expect(result.create).toEqual([]);
    expect(placed(result)).toEqual(['S1@G1:0#0', 'S2@G1:2#0', 'S3@-:2#0', 'S4@G2:1#0']);
  });

  it('follows its anchor line; a removed anchor passes to the next surviving line of its section', () => {
    const result = plan({
      storedLines,
      storedSeparators: [sep(S1, G1, 1), sep(S2, G1, 2)],
      // a2 removed: S1 (before a2) now precedes a3, at index 1; S2 (before a3) too.
      paired: ['a1', 'a3', 'b1', 'u1', 'u2'],
    });
    expect(placed(result)).toEqual(['S1@G1:1#0', 'S2@G1:1#1']);
  });

  it('goes to the end of its section when no later line survives', () => {
    const result = plan({
      storedLines,
      storedSeparators: [sep(S1, null, 1)],
      paired: ['a1', 'a2', 'a3', 'b1', 'u1'],
    });
    expect(placed(result)).toEqual(['S1@-:1#0']);
  });

  it('places new lines after the separators of their section (the customer adds a line)', () => {
    const result = plan({
      storedLines,
      storedSeparators: [sep(S1, null, 2), sep(S2, G1, 3)],
      // New lines appended to the ungrouped section; G1 untouched.
      paired: ['a1', 'a2', 'a3', 'b1', 'u1', 'u2', null, null],
    });
    expect(placed(result)).toEqual(['S1@-:2#0', 'S2@G1:3#0']);
  });

  it('follows a line moved within its section', () => {
    const result = plan({
      storedLines,
      storedSeparators: [sep(S1, G1, 2)],
      // a3 moved to the top of G1: S1 stays before a3.
      paired: ['a3', 'a1', 'a2', 'b1', 'u1', 'u2'],
    });
    expect(placed(result)).toEqual(['S1@G1:0#0']);
  });

  it("a group the body deletes: its separators go to the end of the ungrouped section, in their old order, after that section's own", () => {
    const result = plan({
      storedLines,
      storedSeparators: [sep(S1, G1, 0), sep(S2, G1, 2), sep(S3, null, 2), sep(S4, G2, 0)],
      groups: [{ key: 'g2', id: G2, name: 'First floor' }],
      itemGroupKeys: [null, null, null, 'g2', null, null],
      paired: all,
    });
    // Ungrouped after the body: a1 a2 a3 u1 u2 (5 lines).
    expect(result.remove).toEqual([]);
    expect(placed(result)).toEqual(['S1@-:5#1', 'S2@-:5#2', 'S3@-:5#0', 'S4@G2:0#0']);
  });

  it('keeps a separator in its section when its anchor line moves to another group', () => {
    const result = plan({
      storedLines,
      storedSeparators: [sep(S1, G1, 1)],
      groups: [
        { key: 'g1', id: G1, name: 'Ground floor' },
        { key: 'g2', id: G2, name: 'First floor' },
      ],
      // a2 moves to G2; S1 (before a2) now precedes a3 in G1.
      itemGroupKeys: ['g1', 'g2', 'g1', 'g2', null, null],
      paired: all,
    });
    expect(placed(result)).toEqual(['S1@G1:1#0']);
  });

  it('reads a stale group or index as ungrouped and the end, as the read clamp does', () => {
    const result = plan({
      storedLines,
      storedSeparators: [sep(S1, FOREIGN, 0), sep(S2, null, 9)],
      paired: all,
    });
    expect(placed(result)).toEqual(['S1@-:0#0', 'S2@-:2#0']);
  });
});

describe('planSeparators — (c) idempotence and (d) I-S4', () => {
  const storedLines = [row('a1', G1), row('u1'), row('u2')];

  it('the same explicit body twice plans the same placement', () => {
    const input = {
      storedLines,
      storedSeparators: [sep(S1, G1, 0)],
      paired: ['a1', 'u1', 'u2'] as (string | null)[],
      separators: [
        { id: S1, title: 'A', groupKey: G1, lineIndex: 1 },
        { title: 'B', groupKey: null, lineIndex: 2 },
      ],
    };
    const first = plan(input);
    const second = plan({ ...input, storedSeparators: [sep(S1, G1, 1, 0, 'A')] });
    expect(placed(second)).toEqual(placed(first));
  });

  it('re-anchoring a stored placement with nothing changed answers it unchanged', () => {
    const storedSeparators = [sep(S1, G1, 1), sep(S2, null, 0), sep(S3, null, 0, 1)];
    const result = plan({ storedLines, storedSeparators, paired: ['a1', 'u1', 'u2'] });
    expect(placed(result)).toEqual(['S1@G1:1#0', 'S2@-:0#0', 'S3@-:0#1']);
  });

  it('never changes a line: the grouping plan it reads is left as it was', () => {
    const storedGroups = GROUPS;
    const pairedRows = [storedLines[0]!, storedLines[1]!, null];
    const grouping = planLineGrouping({ storedGroups, body: { items: [{}, {}, {}] }, pairedRows });
    const before = JSON.stringify(grouping);
    planSeparators({
      storedGroups,
      storedLines,
      storedSeparators: [sep(S1, null, 1)],
      pairedRows,
      grouping,
      body: { separators: [{ title: 'X', groupKey: null, lineIndex: 0 }] },
    });
    expect(JSON.stringify(grouping)).toBe(before);
  });
});
