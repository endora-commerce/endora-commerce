import { describe, expect, it } from 'vitest';
import {
  MULTIPART_BOUNDARY_MAX_LENGTH,
  SERVER_ACTION_BODY_BUDGET_BYTES,
  formActionBodyBytes,
  formActionFieldRoom,
} from '../../lib/server-action-body';
import { formActionWireBytes, formActionWireFields } from './form-action-wire';

/**
 * Issue #3729 — a `<form action>` server action sends its `FormData` as a multipart body, not as
 * the `encodeReply` text #3716 measured, and Next counts that body against its 1 MB limit. The
 * helper the quick-order page uses is compared here with React's real `encodeReply` and Node's
 * real multipart encoder (`./form-action-wire`), never with itself.
 */

/** The hidden field React's server render puts into a form whose action is a server action. */
const ACTION_ID = '$ACTION_ID_7f3c1a9e0b2d4f6a8c0e1b3d5f7a9c1e3b5d7f9a1c';

const CASES: Array<[string, Array<[string, string]>]> = [
  ['an empty paste', [[ACTION_ID, ''], ['csv', '']]],
  ['a pasted list with every kind of line break', [[ACTION_ID, ''], ['csv', 'sku,quantity\nA-1,2\r\nB-2,3\rC-3,4\n']]],
  ['Polish and an emoji', [[ACTION_ID, ''], ['csv', 'sku,quantity\nŻÓŁW-1,2 😀\n']]],
  ['a value that begins with "$"', [[ACTION_ID, ''], ['csv', '$1,2']]],
  ['a file read as base64', [[ACTION_ID, ''], ['quickOrderFilename', 'zamówienie "pilne".xlsx'], ['quickOrderFileContent', 'UEsDBBQAAAAI'.repeat(500)]]],
  ['a name with a quote and a line break', [['we"ird\nname', 'x']]],
];

describe('formActionBodyBytes — a form action’s multipart body (issue #3729)', () => {
  it('names the fields as React’s encodeReply does', async () => {
    expect(await formActionWireFields([[ACTION_ID, ''], ['csv', 'a']])).toEqual([
      [`_1_${ACTION_ID}`, ''],
      ['_1_csv', 'a'],
      ['0', '["$K1"]'],
    ]);
  });

  it.each(CASES)('is the byte length the real encoders send for %s', async (_case, fields) => {
    for (const boundary of [16, 38, MULTIPART_BOUNDARY_MAX_LENGTH]) {
      expect(formActionBodyBytes(fields, boundary)).toBe(await formActionWireBytes(fields, boundary));
    }
  });

  it('counts the longest boundary RFC 2046 allows unless told otherwise', async () => {
    expect(MULTIPART_BOUNDARY_MAX_LENGTH).toBe(70);
    const fields = CASES[1]![1];
    expect(formActionBodyBytes(fields)).toBe(await formActionWireBytes(fields, 70));
  });
});

describe('formActionFieldRoom — how many bytes one field may still hold (issue #3729)', () => {
  it('is the budget less the body with that field empty', async () => {
    const fields: Array<[string, string]> = [[ACTION_ID, ''], ['quickOrderFilename', 'list.csv'], ['quickOrderFileContent', 'abc']];
    const empty = await formActionWireBytes([[ACTION_ID, ''], ['quickOrderFilename', 'list.csv'], ['quickOrderFileContent', '']], 70);
    expect(formActionFieldRoom(fields, 'quickOrderFileContent')).toBe(SERVER_ACTION_BODY_BUDGET_BYTES - empty);
  });

  it('fills the budget exactly when the field holds that many bytes', async () => {
    const room = formActionFieldRoom([[ACTION_ID, ''], ['csv', '']], 'csv');
    expect(await formActionWireBytes([[ACTION_ID, ''], ['csv', 'x'.repeat(room)]], 70)).toBe(SERVER_ACTION_BODY_BUDGET_BYTES);
    expect(await formActionWireBytes([[ACTION_ID, ''], ['csv', 'x'.repeat(room + 1)]], 70)).toBe(SERVER_ACTION_BODY_BUDGET_BYTES + 1);
  });
});
