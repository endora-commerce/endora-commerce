import { describe, expect, it } from 'vitest';
import { applyEmailRowLayoutPreset } from './email-row-layout-presets.js';
import type { EmailRowProps } from '../schema/component-types.js';

function text(id: string) {
  return { type: 'transactional_emails.EmailText', props: { id, text: id } };
}
function column(id: string, content: unknown[]) {
  return { type: 'transactional_emails.EmailColumn', props: { id, span: 4, content } };
}
function blockIds(row: EmailRowProps): string[][] {
  return (row.content as unknown as Array<{ props: { content: Array<{ props: { id: string } }> } }>).map((col) =>
    col.props.content.map((block) => block.props.id),
  );
}

const threeColumns = {
  content: [column('a', [text('a1')]), column('b', [text('b1'), text('b2')]), column('c', [text('c1')])],
} as unknown as EmailRowProps;

describe('applyEmailRowLayoutPreset', () => {
  it('fewer columns than the row has keeps the blocks of the ones that go, in the last column, in order', () => {
    expect(blockIds(applyEmailRowLayoutPreset(threeColumns, '2'))).toEqual([['a1'], ['b1', 'b2', 'c1']]);
    expect(blockIds(applyEmailRowLayoutPreset(threeColumns, '1'))).toEqual([['a1', 'b1', 'b2', 'c1']]);
  });

  it('more columns keeps each column where it was and adds empty ones', () => {
    expect(blockIds(applyEmailRowLayoutPreset(threeColumns, '4'))).toEqual([['a1'], ['b1', 'b2'], ['c1'], []]);
  });
});
