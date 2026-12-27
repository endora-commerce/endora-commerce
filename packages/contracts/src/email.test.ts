import { describe, expect, it } from 'vitest';
import { describeEmailFailure } from './email.js';

const smtp = (code: string, responseCode?: number) =>
  Object.assign(new Error('550 <someone@example.test> refused'), { code, ...(responseCode ? { responseCode } : {}) });

describe('describeEmailFailure', () => {
  it.each([
    ['a refused recipient', smtp('EENVELOPE', 550), 'Error, code EENVELOPE, SMTP status 550', true],
    ['a full mailbox', smtp('EENVELOPE', 452), 'Error, code EENVELOPE, SMTP status 452', false],
    ['a timeout', smtp('ETIMEDOUT'), 'Error, code ETIMEDOUT', false],
    ['a refused login', smtp('EAUTH', 535), 'Error, code EAUTH, SMTP status 535', false],
    ['another error', new TypeError('someone@example.test'), 'TypeError', false],
    ['a code that is a sentence', smtp('to someone@example.test'), 'Error', false],
    ['no error', 'someone@example.test', 'Error', false],
  ])('%s', (_case, error, text, permanent) => {
    expect(describeEmailFailure(error)).toEqual({ text, permanent });
  });
});
