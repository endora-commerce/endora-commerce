/**
 * Issue #2457 — a Stage deadline alert e-mail is written in the member's saved
 * admin language whenever that language is enabled on the Languages screen,
 * not only in English or Polish; no saved language, or one that is not
 * enabled, is English. The deadline is worded in the same language.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TransactionalEmailSendInput } from '@endora-commerce/contracts';
import { registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import { createStageAlertEmail, stageAlertDeadlineWords, type StageAlertEmailInput } from './stage-alert-email.js';

const INPUT: StageAlertEmailInput = {
  deliveryId: 'a1',
  projectId: '00000000-0000-4000-8000-0000000000f1',
  adminUserId: 'ada',
  to: 'ada@example.test',
  preferredLanguage: null,
  number: 'PRJ-000042',
  stageName: 'Design',
  deadlineOn: '2026-10-29',
  daysLeft: 3,
};

let unregister: (() => void) | undefined;

afterEach(() => {
  unregister?.();
  unregister = undefined;
});

function sending() {
  const sent: TransactionalEmailSendInput[] = [];
  const email = createStageAlertEmail({
    sender: () => ({ send: async (input) => (sent.push(input), { status: 'sent' as const }) }),
    log: vi.fn(),
  });
  return { email, sent };
}

const sentIn = async (preferredLanguage: string | null) => {
  const { email, sent } = sending();
  await email.send({ ...INPUT, preferredLanguage });
  return sent[0]!;
};

const deadlineOf = (message: TransactionalEmailSendInput): unknown =>
  (message.variables['stage'] as Record<string, unknown>)['deadline'];

describe('the language of the stage deadline alert e-mail', () => {
  it('is the admin language while it is enabled, and the deadline is worded in it', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    const german = await sentIn('de');
    expect(german.language).toBe('de');
    expect(deadlineOf(german)).toBe('29. Oktober 2026');
    const polish = await sentIn('pl');
    expect(polish.language).toBe('pl');
    expect(deadlineOf(polish)).toBe('29 października 2026');
  });

  it('is English for a language that is not enabled, and for no saved language', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl']));
    for (const preferredLanguage of ['de', null]) {
      const message = await sentIn(preferredLanguage);
      expect(message.language).toBe('en');
      expect(deadlineOf(message)).toBe('October 29, 2026');
    }
  });

  it('two members with different languages each get their own', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    const { email, sent } = sending();
    await email.send({ ...INPUT, adminUserId: 'ada', to: 'ada@example.test', preferredLanguage: 'de' });
    await email.send({ ...INPUT, adminUserId: 'olek', to: 'olek@example.test', preferredLanguage: 'pl' });
    expect(sent.map((message) => [message.to, message.language, deadlineOf(message)])).toEqual([
      ['ada@example.test', 'de', '29. Oktober 2026'],
      ['olek@example.test', 'pl', '29 października 2026'],
    ]);
  });
});

describe('stageAlertDeadlineWords', () => {
  it('words a day in any language, English and Polish as by their regional tags', () => {
    expect(stageAlertDeadlineWords('2026-10-29', 'de')).toBe('29. Oktober 2026');
    expect(stageAlertDeadlineWords('2026-10-29', 'en')).toBe(stageAlertDeadlineWords('2026-10-29', 'en-US'));
    expect(stageAlertDeadlineWords('2026-10-29', 'pl')).toBe(stageAlertDeadlineWords('2026-10-29', 'pl-PL'));
    expect(stageAlertDeadlineWords('2026-10-29', 'en')).toBe('October 29, 2026');
  });
});
