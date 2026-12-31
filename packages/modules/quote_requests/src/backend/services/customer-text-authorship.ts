import type { QuoteRequestRevisionLine } from '../entities/quote-request-revision.entity.js';

/** A request as {@link customerTextsOf} reads it. */
export interface AuthoredQuote {
  readonly id: string;
  /** The request it was made from: *Submit again*'s source, or the base of a derived quote. */
  readonly sourceId: string | null;
  /** The contact, and whether an operator created the request: who a text of unknown origin is taken to be from. */
  readonly customerAccountId: string;
  readonly createdByAdminUserId: string | null;
  /** What the request holds now. */
  readonly headerNote?: string | null;
  readonly lines: readonly AuthoredLine[];
  /** In any order. */
  readonly revisions: readonly AuthoredRevision[];
}

/** A line, known from one revision to the next by its product and variant. */
export interface AuthoredLine extends Pick<QuoteRequestRevisionLine, 'productId'> {
  readonly variantId?: string | null;
  readonly lineNote?: string | null;
}

export interface AuthoredRevision {
  readonly revisionNumber: number;
  readonly createdByCustomerAccountId?: string | null;
  readonly headerNoteSnapshot?: string | null;
  readonly itemsSnapshot: readonly AuthoredLine[];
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
 *
 * Whoever edits a customer's text without removing it keeps the customer's words in the new one.
 * So in one place — the header note, or the same line — a later text that contains the whole of a
 * text that is theirs counts as theirs too ({@link carries}).
 */
export function customerTextsOf(quotes: readonly AuthoredQuote[], customerAccountId: string): Map<string, ReadonlySet<string>> {
  const byId = new Map(quotes.map((quote) => [quote.id, quote]));
  const authors = new Map<string, Known>();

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
    [...authors].map(([id, { byText }]) => [id, new Set([...byText].filter(([, theirs]) => theirs).map(([text]) => text))]),
  );
}

interface Known {
  /** Each text the request ever held, and whether it is the customer's. */
  readonly byText: Map<string, boolean>;
  /** The customer's texts each place held. */
  readonly theirsAt: Map<string, Set<string>>;
}

const HEADER = 'header';
const lineOf = (line: AuthoredLine): string => `${line.productId}:${line.variantId ?? ''}`;


function authorsIn(
  quote: AuthoredQuote,
  source: Known | undefined,
  customerAccountId: string,
): Known {
  const byText = new Map(source?.byText);
  const theirsAt = new Map([...(source?.theirsAt ?? [])].map(([place, texts]) => [place, new Set(texts)]));
  const unexplained = quote.createdByAdminUserId === null && quote.customerAccountId === customerAccountId;
  const learn = (headerNote: string | null | undefined, lines: readonly AuthoredLine[], byThem: boolean): void => {
    const texts = [[HEADER, headerNote], ...lines.map((line) => [lineOf(line), line.lineNote])] as const;
    for (const [place, text] of texts) {
      const key = noteText(text);
      if (key === '') continue;
      const before = theirsAt.get(place!) ?? new Set<string>();
      const theirs = (byText.get(key) ?? byThem) || [...before].some((their) => carries(key, their));
      byText.set(key, theirs);
      if (theirs) theirsAt.set(place!, before.add(key));
    }
  };
  let previous = 0;
  for (const revision of [...quote.revisions].sort((a, b) => a.revisionNumber - b.revisionNumber)) {
    const follows = revision.revisionNumber === previous + 1;
    learn(
      revision.headerNoteSnapshot,
      revision.itemsSnapshot,
      follows ? revision.createdByCustomerAccountId === customerAccountId : unexplained,
    );
    previous = revision.revisionNumber;
  }
  learn(quote.headerNote, quote.lines, unexplained);
  return { byText, theirsAt };
}

/** A shorter text is found by chance: "tak" says nothing about who wrote the rest. */
const CARRIED_TEXT_MIN_LENGTH = 5;
const PART_OF_A_WORD = /[\p{L}\p{N}]/u;

/** Whether `text` holds the whole of `their`, as words of its own: no letter or digit on either side. */
export function carries(noteTextNow: string, theirText: string): boolean {
  // Composed, so an accent stored apart from its letter is not taken for the end of a word.
  const text = noteTextNow.normalize('NFC');
  const their = theirText.normalize('NFC');
  if ([...their].length < CARRIED_TEXT_MIN_LENGTH) return text === their;
  for (let at = text.indexOf(their); at !== -1; at = text.indexOf(their, at + 1)) {
    // Whole code points on both sides, so a letter outside the basic plane counts as one.
    const before = [...text.slice(Math.max(0, at - 2), at)].at(-1) ?? '';
    const after = [...text.slice(at + their.length, at + their.length + 2)][0] ?? '';
    if (!PART_OF_A_WORD.test(before) && !PART_OF_A_WORD.test(after)) return true;
  }
  return false;
}

/** The forms trim what they send, so white space around a text is no other text. */
export function noteText(note: string | null | undefined): string {
  return (note ?? '').trim();
}
