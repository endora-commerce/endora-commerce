import type { QuoteRequestRevisionLine } from '../entities/quote-request-revision.entity.js';

/** A request as {@link customerTextsOf} reads it. */
export interface AuthoredQuote {
  readonly id: string;
  /** The request it was made from: *Submit again*'s source, or the base of a derived quote. */
  readonly sourceId: string | null;
  /** The contact, and whether an operator created the request: who a text of unknown origin is taken to be from. */
  readonly customerAccountId: string;
  readonly createdByAdminUserId: string | null;
  /** The header note and the line notes the request holds now. */
  readonly texts: readonly (string | null | undefined)[];
  /** In any order. */
  readonly revisions: readonly AuthoredRevision[];
}

export interface AuthoredRevision {
  readonly revisionNumber: number;
  readonly createdByCustomerAccountId?: string | null;
  readonly headerNoteSnapshot?: string | null;
  readonly itemsSnapshot: readonly Pick<QuoteRequestRevisionLine, 'lineNote'>[];
}

/**
 * Which texts of a family of requests one customer wrote (issue #3914): per request, the header
 * and line notes that are theirs, trimmed. `quotes` is a whole family — every request linked to
 * another by its source — because a request made from another carries its notes along.
 *
 * The author of a text is whoever recorded the revision that brought it in, the rule
 * `header-note-author.ts` states for the header note. A text the source already had keeps the
 * author it had there, so a colleague who submits a request again does not become the author of its
 * notes, and the copy goes with the original. A text no revision explains — none recorded, or one
 * missing before it — counts as the contact's when no operator created the request.
 */
export function customerTextsOf(quotes: readonly AuthoredQuote[], customerAccountId: string): Map<string, ReadonlySet<string>> {
  const byId = new Map(quotes.map((quote) => [quote.id, quote]));
  const authors = new Map<string, Map<string, boolean>>();

  // A loop, not recursion: a chain is as long as its users made it. A cycle cannot be written, and would end here.
  for (const start of quotes) {
    const path: AuthoredQuote[] = [];
    const onPath = new Set<string>();
    for (
      let quote: AuthoredQuote | undefined = start;
      quote && !authors.has(quote.id) && !onPath.has(quote.id);
      quote = quote.sourceId === null ? undefined : byId.get(quote.sourceId)
    ) {
      path.push(quote);
      onPath.add(quote.id);
    }
    for (const quote of path.reverse()) {
      authors.set(quote.id, authorsIn(quote, authors.get(quote.sourceId ?? ''), customerAccountId));
    }
  }

  return new Map(
    [...authors].map(([id, texts]) => [id, new Set([...texts].filter(([, theirs]) => theirs).map(([text]) => text))]),
  );
}

/** Each text the request ever held, and whether the customer wrote it. */
function authorsIn(
  quote: AuthoredQuote,
  source: ReadonlyMap<string, boolean> | undefined,
  customerAccountId: string,
): Map<string, boolean> {
  const known = new Map(source);
  const unexplained = quote.createdByAdminUserId === null && quote.customerAccountId === customerAccountId;
  const learn = (texts: readonly (string | null | undefined)[], theirs: boolean): void => {
    for (const text of texts) {
      const key = noteText(text);
      if (key !== '' && !known.has(key)) known.set(key, theirs);
    }
  };
  let previous = 0;
  for (const revision of [...quote.revisions].sort((a, b) => a.revisionNumber - b.revisionNumber)) {
    const follows = revision.revisionNumber === previous + 1;
    learn(
      [revision.headerNoteSnapshot, ...revision.itemsSnapshot.map((line) => line.lineNote)],
      follows ? revision.createdByCustomerAccountId === customerAccountId : unexplained,
    );
    previous = revision.revisionNumber;
  }
  learn(quote.texts, unexplained);
  return known;
}

/** The forms trim what they send, so white space around a text is no other text. */
export function noteText(note: string | null | undefined): string {
  return (note ?? '').trim();
}
