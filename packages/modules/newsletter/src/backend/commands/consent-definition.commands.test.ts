import { describe, expect, it } from 'vitest';
import type { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import type { InlineRichText } from '@endora-commerce/contracts';
import { CommandBus } from '@endora-commerce/platform/commands';
import { EventBus, type EventBase } from '@endora-commerce/platform/events';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { NewsletterConsentDefinition } from '../entities/newsletter-consent-definition.entity.js';
import { NEWSLETTER_CONSENT_AUDIT_KEYS } from './consent-audit-state.js';
import {
  makeCreateConsentDefinitionCommand,
  makeDeleteConsentDefinitionCommand,
  makeMoveConsentDefinitionCommand,
  makeUpdateConsentDefinitionCommand,
  type ConsentDefinitionCommandDeps,
} from './consent-definition.commands.js';

/**
 * `specs/196-newsletter-consents/` T017 — the four definition Commands of
 * `contracts/commands-and-audit.md` §1, on the real {@link CommandBus} with a
 * recording audit port. The entry names codes, flags, channel ids, positions,
 * languages and changed fields — never a text document (FR-026).
 */

const SENTINEL = 'S196-CONSENT-TEXT';
const CHANNEL_A = '19400000-0000-4000-8000-00000000a017';
const CHANNEL_B = '19400000-0000-4000-8000-00000000b017';
const ID_1 = '19400000-0000-4000-8000-000000001701';
const ID_2 = '19400000-0000-4000-8000-000000001702';
const ID_3 = '19400000-0000-4000-8000-000000001703';
const NEW_ID = '19400000-0000-4000-8000-0000000017ff';

function text(words: string): InlineRichText {
  return { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: words }] }] };
}

type Row = NewsletterConsentDefinition;

function row(overrides: Partial<Row> & { id: string; code: string; position: number }): Row {
  return Object.assign(new NewsletterConsentDefinition(), {
    type: 'marketing',
    texts: { 'en-US': text(`${SENTINEL} en`), 'pl-PL': text(`${SENTINEL} pl`) },
    required: false,
    active: true,
    reviewedAt: null,
    firstGrantedAt: null,
    version: 1,
    ...overrides,
  });
}

function harness(options: { rows?: Row[]; channels?: Record<string, string[]> } = {}) {
  const rows: Row[] = [...(options.rows ?? [])];
  const channels: Record<string, string[]> = { ...(options.channels ?? {}) };
  const audits: Array<Record<string, unknown>> = [];
  const membershipCalls: Array<{ method: string; entityId: string; channelIds?: readonly string[]; enlisted: boolean }> = [];
  const pendingCreates: Row[] = [];
  const pendingRemoves: Row[] = [];
  const matches = (candidate: Row, where: Record<string, unknown>) =>
    Object.entries(where).every(([key, value]) => (candidate as unknown as Record<string, unknown>)[key] === value);
  const em = {
    async findOne(_entity: unknown, where: Record<string, unknown>) {
      return rows.find((candidate) => matches(candidate, where)) ?? null;
    },
    async find(_entity: unknown, where: Record<string, unknown> = {}) {
      return rows.filter((candidate) => matches(candidate, where));
    },
    create(_entity: unknown, data: Partial<Row>) {
      const created = Object.assign(new NewsletterConsentDefinition(), data);
      pendingCreates.push(created);
      return created;
    },
    remove(target: Row) {
      pendingRemoves.push(target);
    },
    async flush() {
      for (const created of pendingCreates.splice(0)) rows.push(created);
      for (const removed of pendingRemoves.splice(0)) rows.splice(rows.indexOf(removed), 1);
    },
    async transactional<T>(cb: (inner: EntityManager) => Promise<T>): Promise<T> {
      return cb(em as unknown as EntityManager);
    },
  };
  const orm = { em: { fork: () => em } } as unknown as MikroORM;
  const audit = {
    recordWithin(_em: EntityManager, input: Record<string, unknown>) {
      audits.push(input);
      return {} as never;
    },
    async record() {
      throw new Error('a definition write recorded its entry outside the Command Bus');
    },
  } as unknown as AuditPort;
  const bus = new CommandBus(orm, audit, new EventBus<Record<string, EventBase>>());
  const deps: ConsentDefinitionCommandDeps = {
    defaultLanguage: 'en-US',
    knownLanguages: ['en-US', 'pl-PL', 'de-DE'],
    membership: {
      async listChannelsForEntity(_type, entityId) {
        return (channels[entityId] ?? []).map((id) => ({ id })) as never;
      },
      async replaceChannelsForEntity(_type, entityId, channelIds, mutation) {
        membershipCalls.push({ method: 'replace', entityId, channelIds, enlisted: mutation?.em === (em as unknown as EntityManager) });
        channels[entityId] = [...channelIds];
        return { changed: true } as never;
      },
      async clearChannelsForEntity(_type, entityId, mutation) {
        membershipCalls.push({ method: 'clear', entityId, enlisted: mutation?.em === (em as unknown as EntityManager) });
        channels[entityId] = [];
        return { changed: true } as never;
      },
    },
  };
  return { rows, channels, audits, membershipCalls, bus, deps };
}

const asSystem = <T>(fn: () => Promise<T>): Promise<T> =>
  withSystemScope('newsletter unit test: consent definition commands', fn);

function expectAllowedKeys(audits: Array<Record<string, unknown>>): void {
  for (const entry of audits) {
    for (const side of ['stateBefore', 'stateAfter'] as const) {
      const state = entry[side] as Record<string, unknown> | null;
      if (state === null || state === undefined) continue;
      for (const key of Object.keys(state)) expect(NEWSLETTER_CONSENT_AUDIT_KEYS).toContain(key);
    }
  }
  expectNoAuditValues(audits as never, [SENTINEL]);
}

describe('newsletter_consent_definition.create (T017)', () => {
  it('creates an appended, reviewed definition, binds its channels inside the transaction and records names only', async () => {
    const h = harness({ rows: [row({ id: ID_1, code: 'newsletter_marketing', position: 0 }), row({ id: ID_2, code: 'b', position: 1 })] });
    const created = await asSystem(() =>
      h.bus.run(
        makeCreateConsentDefinitionCommand(
          {
            id: NEW_ID,
            code: 'privacy_policy',
            type: 'privacy',
            texts: { 'en-US': text(`${SENTINEL} new`) },
            required: true,
            active: true,
            salesChannelIds: [CHANNEL_A],
          },
          h.deps,
        ),
      ),
    );
    expect(created).toMatchObject({ id: NEW_ID, code: 'privacy_policy', position: 2, version: 1 });
    expect(created.reviewedAt).toBeInstanceOf(Date);
    expect(h.membershipCalls).toEqual([{ method: 'replace', entityId: NEW_ID, channelIds: [CHANNEL_A], enlisted: true }]);
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      action: 'newsletter_consent_definition.create',
      objectType: 'newsletter_consent_definition',
      objectId: NEW_ID,
      stateBefore: null,
      stateAfter: {
        code: 'privacy_policy',
        type: 'privacy',
        required: true,
        active: true,
        position: 0 + 2,
        salesChannelIds: [CHANNEL_A],
        languages: ['en-US'],
      },
    });
    expectAllowedKeys(h.audits);
  });

  it('starts at position 0 and binds no channel when the set is empty', async () => {
    const h = harness();
    const created = await asSystem(() =>
      h.bus.run(
        makeCreateConsentDefinitionCommand(
          { id: NEW_ID, code: 'a', type: 'terms', texts: { 'en-US': text('x') }, required: false, active: true, salesChannelIds: [] },
          h.deps,
        ),
      ),
    );
    expect(created.position).toBe(0);
    expect(h.membershipCalls).toEqual([]);
  });

  it('refuses 409 NEWSLETTER_CONSENT_CODE_TAKEN for a code that exists and records nothing', async () => {
    const h = harness({ rows: [row({ id: ID_1, code: 'privacy_policy', position: 0 })] });
    await expect(
      asSystem(() =>
        h.bus.run(
          makeCreateConsentDefinitionCommand(
            { id: NEW_ID, code: 'privacy_policy', type: 'privacy', texts: { 'en-US': text('x') }, required: false, active: true, salesChannelIds: [] },
            h.deps,
          ),
        ),
      ),
    ).rejects.toMatchObject({ statusCode: 409, code: 'NEWSLETTER_CONSENT_CODE_TAKEN', details: { consentCode: 'privacy_policy' } });
    expect(h.audits).toHaveLength(0);
  });

  it('refuses 422 NEWSLETTER_CONSENT_TEXT_MISSING without default-language text, also when it has no visible text', async () => {
    const h = harness();
    for (const texts of [{ 'pl-PL': text('x') }, { 'en-US': text('   '), 'pl-PL': text('x') }]) {
      await expect(
        asSystem(() =>
          h.bus.run(
            makeCreateConsentDefinitionCommand(
              { id: NEW_ID, code: 'a', type: 'privacy', texts, required: false, active: true, salesChannelIds: [] },
              h.deps,
            ),
          ),
        ),
      ).rejects.toMatchObject({ statusCode: 422, code: 'NEWSLETTER_CONSENT_TEXT_MISSING', details: { language: 'en-US' } });
    }
    expect(h.audits).toHaveLength(0);
  });

  it('refuses 422 VALIDATION_FAILED for a language the platform does not know', async () => {
    const h = harness();
    await expect(
      asSystem(() =>
        h.bus.run(
          makeCreateConsentDefinitionCommand(
            { id: NEW_ID, code: 'a', type: 'privacy', texts: { 'en-US': text('x'), 'xx-S196': text('y') }, required: false, active: true, salesChannelIds: [] },
            h.deps,
          ),
        ),
      ),
    ).rejects.toMatchObject({
      statusCode: 422,
      code: 'VALIDATION_FAILED',
      details: [{ path: 'texts.xx-S196', issue: 'unknown_language' }],
    });
  });

  it('stores the normalised text and drops an empty non-default language', async () => {
    const h = harness();
    const created = await asSystem(() =>
      h.bus.run(
        makeCreateConsentDefinitionCommand(
          {
            id: NEW_ID,
            code: 'a',
            type: 'privacy',
            texts: {
              'en-US': {
                type: 'doc',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'see', marks: [{ type: 'link', attrs: { href: 'javascript:x' } }] }] }],
              },
              'pl-PL': text(' '),
            },
            required: false,
            active: true,
            salesChannelIds: [],
          },
          h.deps,
        ),
      ),
    );
    expect(created.texts).toEqual({ 'en-US': text('see') });
  });
});

describe('newsletter_consent_definition.update (T017)', () => {
  it('names the changed fields, marks it reviewed, bumps the version and records no text', async () => {
    const h = harness({ rows: [row({ id: ID_1, code: 'newsletter_marketing', position: 0, required: true })] });
    const updated = await asSystem(() =>
      h.bus.run(
        makeUpdateConsentDefinitionCommand(
          {
            id: ID_1,
            expectedVersion: 1,
            texts: { 'en-US': text(`${SENTINEL} en`), 'pl-PL': text(`${SENTINEL} pl changed`) },
          },
          h.deps,
        ),
      ),
    );
    expect(updated.version).toBe(2);
    expect(updated.reviewedAt).toBeInstanceOf(Date);
    expect(h.membershipCalls).toEqual([]);
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      action: 'newsletter_consent_definition.update',
      objectId: ID_1,
      stateBefore: { code: 'newsletter_marketing', reviewed: false, languages: ['en-US', 'pl-PL'] },
      stateAfter: { code: 'newsletter_marketing', reviewed: true, changedFields: ['texts.pl-PL'] },
    });
    expectAllowedKeys(h.audits);
  });

  it('records a removed language and flag changes, sorted', async () => {
    const h = harness({ rows: [row({ id: ID_1, code: 'c', position: 0 })] });
    await asSystem(() =>
      h.bus.run(
        makeUpdateConsentDefinitionCommand(
          { id: ID_1, expectedVersion: 1, texts: { 'en-US': text(`${SENTINEL} en`) }, required: true, active: false, type: 'privacy' },
          h.deps,
        ),
      ),
    );
    expect((h.audits[0]!['stateAfter'] as Record<string, unknown>)['changedFields']).toEqual([
      'active',
      'required',
      'texts.pl-PL',
      'type',
    ]);
  });

  it('replaces the channel set through the port, and clears it for an empty set', async () => {
    const h = harness({ rows: [row({ id: ID_1, code: 'c', position: 0 })], channels: { [ID_1]: [CHANNEL_A] } });
    await asSystem(() =>
      h.bus.run(makeUpdateConsentDefinitionCommand({ id: ID_1, expectedVersion: 1, salesChannelIds: [CHANNEL_B] }, h.deps)),
    );
    await asSystem(() =>
      h.bus.run(makeUpdateConsentDefinitionCommand({ id: ID_1, expectedVersion: 2, salesChannelIds: [] }, h.deps)),
    );
    expect(h.membershipCalls).toEqual([
      { method: 'replace', entityId: ID_1, channelIds: [CHANNEL_B], enlisted: true },
      { method: 'clear', entityId: ID_1, enlisted: true },
    ]);
    expect(h.audits[0]).toMatchObject({
      stateBefore: { salesChannelIds: [CHANNEL_A] },
      stateAfter: { salesChannelIds: [CHANNEL_B], changedFields: ['salesChannelIds'] },
    });
    expect(h.audits[1]).toMatchObject({ stateAfter: { salesChannelIds: [], changedFields: ['salesChannelIds'] } });
  });

  it('refuses 409 VERSION_CONFLICT for a stale version and 404 for an unknown id, recording nothing', async () => {
    const h = harness({ rows: [row({ id: ID_1, code: 'c', position: 0, version: 3 })] });
    await expect(
      asSystem(() => h.bus.run(makeUpdateConsentDefinitionCommand({ id: ID_1, expectedVersion: 2, required: true }, h.deps))),
    ).rejects.toMatchObject({ statusCode: 409, code: 'VERSION_CONFLICT' });
    await expect(
      asSystem(() => h.bus.run(makeUpdateConsentDefinitionCommand({ id: NEW_ID, expectedVersion: 1 }, h.deps))),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(h.audits).toHaveLength(0);
  });

  it('refuses texts without the default language', async () => {
    const h = harness({ rows: [row({ id: ID_1, code: 'c', position: 0 })] });
    await expect(
      asSystem(() =>
        h.bus.run(makeUpdateConsentDefinitionCommand({ id: ID_1, expectedVersion: 1, texts: { 'pl-PL': text('x') } }, h.deps)),
      ),
    ).rejects.toMatchObject({ statusCode: 422, code: 'NEWSLETTER_CONSENT_TEXT_MISSING' });
  });
});

describe('newsletter_consent_definition.move (T017)', () => {
  it('moves a definition and keeps positions dense', async () => {
    const h = harness({
      rows: [
        row({ id: ID_1, code: 'a', position: 0 }),
        row({ id: ID_2, code: 'b', position: 1 }),
        row({ id: ID_3, code: 'c', position: 2 }),
      ],
    });
    await asSystem(() => h.bus.run(makeMoveConsentDefinitionCommand({ id: ID_3, position: 0, expectedVersion: 1 })));
    const order = [...h.rows].sort((x, y) => x.position - y.position).map((r) => [r.code, r.position]);
    expect(order).toEqual([
      ['c', 0],
      ['a', 1],
      ['b', 2],
    ]);
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      action: 'newsletter_consent_definition.move',
      objectId: ID_3,
      stateBefore: { code: 'c', position: 2 },
      stateAfter: { code: 'c', position: 0 },
    });
    expectAllowedKeys(h.audits);
  });

  it('clamps a position past the end and re-densifies gaps', async () => {
    const h = harness({ rows: [row({ id: ID_1, code: 'a', position: 3 }), row({ id: ID_2, code: 'b', position: 7 })] });
    await asSystem(() => h.bus.run(makeMoveConsentDefinitionCommand({ id: ID_1, position: 9, expectedVersion: 1 })));
    expect([...h.rows].sort((x, y) => x.position - y.position).map((r) => [r.code, r.position])).toEqual([
      ['b', 0],
      ['a', 1],
    ]);
  });

  it('refuses a stale version', async () => {
    const h = harness({ rows: [row({ id: ID_1, code: 'a', position: 0, version: 2 })] });
    await expect(
      asSystem(() => h.bus.run(makeMoveConsentDefinitionCommand({ id: ID_1, position: 0, expectedVersion: 1 }))),
    ).rejects.toMatchObject({ statusCode: 409, code: 'VERSION_CONFLICT' });
  });
});

describe('newsletter_consent_definition.delete (T017)', () => {
  it('clears the channels through the port first, deletes the row and records the snapshot', async () => {
    const h = harness({
      rows: [row({ id: ID_1, code: 'a', position: 0 }), row({ id: ID_2, code: 'b', position: 1 })],
      channels: { [ID_1]: [CHANNEL_A] },
    });
    await asSystem(() => h.bus.run(makeDeleteConsentDefinitionCommand({ id: ID_1 }, h.deps)));
    expect(h.rows.map((r) => [r.code, r.position])).toEqual([['b', 0]]);
    expect(h.membershipCalls).toEqual([{ method: 'clear', entityId: ID_1, enlisted: true }]);
    expect(h.audits[0]).toMatchObject({
      action: 'newsletter_consent_definition.delete',
      stateBefore: { code: 'a', salesChannelIds: [CHANNEL_A] },
      stateAfter: null,
    });
    expectAllowedKeys(h.audits);
  });

  it('refuses 409 NEWSLETTER_CONSENT_GRANTED for a granted definition and changes nothing', async () => {
    const h = harness({ rows: [row({ id: ID_1, code: 'a', position: 0, firstGrantedAt: new Date() })] });
    await expect(asSystem(() => h.bus.run(makeDeleteConsentDefinitionCommand({ id: ID_1 }, h.deps)))).rejects.toMatchObject({
      statusCode: 409,
      code: 'NEWSLETTER_CONSENT_GRANTED',
      details: { consentCode: 'a' },
    });
    expect(h.rows).toHaveLength(1);
    expect(h.membershipCalls).toEqual([]);
    expect(h.audits).toHaveLength(0);
  });
});
