/** What a revision says about the header note: its text then, and who recorded it. */
export interface HeaderNoteRevision {
  readonly revisionNumber: number;
  readonly headerNoteSnapshot?: string | null;
  readonly createdByCustomerAccountId?: string | null;
}

/**
 * Whether the header note a quote holds now was written by an operator.
 *
 * The customer and the operator write the same field, and every revision snapshots it, also one
 * that changed only the lines. So the author is not the latest revision's: it is whoever recorded
 * the revision that brought in the text as it stands. An operator who rewrote a customer's note is
 * its author; one who repriced the lines beside it is not. A module writing through the quote
 * command port names no person: it writes on the operator's side.
 *
 * `false` when the revisions cannot tell (none recorded, one missing, or the latest holds another
 * text): a customer's remarks must not pass for an operator's note.
 */
export function headerNoteIsOperators(
  quote: { readonly headerNote: string | null; readonly currentRevisionNumber: number },
  revisions: readonly HeaderNoteRevision[],
): boolean {
  const note = textOf(quote.headerNote);
  if (note === '') return false;
  const byNumber = new Map(revisions.map((revision) => [revision.revisionNumber, revision]));
  let introduced: HeaderNoteRevision | undefined;
  for (let number = quote.currentRevisionNumber; number >= 1; number -= 1) {
    const revision = byNumber.get(number);
    if (revision === undefined) return false;
    if (textOf(revision.headerNoteSnapshot) !== note) break;
    introduced = revision;
  }
  return introduced !== undefined && introduced.createdByCustomerAccountId == null;
}

/** The edit forms trim what they send, so white space around the text is no change of it. */
function textOf(note: string | null | undefined): string {
  return (note ?? '').trim();
}
