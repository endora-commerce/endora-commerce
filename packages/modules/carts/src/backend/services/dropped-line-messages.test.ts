import { readFileSync } from 'node:fs';
import { cartDroppedLineReasonSchema } from '@endora-commerce/contracts';
import { describe, expect, it } from 'vitest';
import { withDroppedLineMessages } from './dropped-line-messages.js';

/** Issue #2143 — a line the cart left out, worded for the reader. */
const bundle = (language: string): Record<string, string> =>
  JSON.parse(readFileSync(new URL(`../../../i18n/${language}.json`, import.meta.url), 'utf8')) as Record<string, string>;

type Request = Parameters<typeof withDroppedLineMessages>[0];
const answering = (answer: string | null, asked: unknown[] = []): Request => ({
  responseMessage: async (ref) => {
    asked.push(ref);
    return answer;
  },
});

describe('withDroppedLineMessages', () => {
  it.each(['en', 'pl'])('has a sentence for every reason (%s)', (language) => {
    const sentences = bundle(language);
    for (const reason of cartDroppedLineReasonSchema.options) {
      expect(sentences[`droppedLine.${reason}`], reason).toMatch(/\S/);
    }
  });

  it('asks for the sentence of the reason with its minimum, and keeps the reason', async () => {
    const asked: unknown[] = [];
    const line = { productId: 'p', reason: 'below_minimum', minimum: 10 };
    expect(await withDroppedLineMessages(answering('Below 10', asked), [line])).toEqual([{ ...line, message: 'Below 10' }]);
    expect(asked).toEqual([{ moduleId: 'carts', key: 'droppedLine.below_minimum', params: { minimum: 10 } }]);
  });

  it('sends no message when there is no sentence', async () => {
    const line = { productId: 'p', reason: 'recalled' };
    expect(await withDroppedLineMessages(answering(null), [line])).toEqual([line]);
  });
});
