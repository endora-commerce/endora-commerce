import { describe, expect, it } from 'vitest';
import { BUILT_IN_QUOTE_TRIGGERS } from '@endora-commerce/contracts';
import { QuoteTriggerRegistry } from './quote-trigger-registry.js';

/**
 * `specs/209-quote-led-crm/` T029, contracts/events-and-ports.md §8 — the trigger registry: the
 * built-ins (eight since `specs/213-quote-base-document/`), a trigger another module registers, and the enumeration policy (an absent
 * owner's trigger is not listed).
 */
describe('QuoteTriggerRegistry', () => {
  const present = new Set(['crm', 'acme']);
  const registry = () => new QuoteTriggerRegistry((moduleId) => present.has(moduleId));

  it('lists the built-in triggers first, owned by crm, with their label keys', () => {
    const listed = registry().list();
    expect(listed.map((trigger) => trigger.code)).toEqual([...BUILT_IN_QUOTE_TRIGGERS]);
    for (const trigger of listed) {
      expect(trigger.ownerModuleId).toBe('crm');
      expect(trigger.labelKey).toBe(`quoteLed.trigger.${trigger.code}.label`);
    }
  });

  it('lists a registered trigger after the built-ins, and only while its owner is present', () => {
    const subject = registry();
    subject.register({ ownerModuleId: 'acme', code: 'acme_signed_off', labelKey: 'trigger.signedOff' });
    subject.register({ ownerModuleId: 'gone', code: 'gone_trigger', labelKey: 'trigger.gone' });
    expect(subject.list().map((trigger) => trigger.code)).toEqual([...BUILT_IN_QUOTE_TRIGGERS, 'acme_signed_off']);
    present.add('gone');
    try {
      expect(subject.list().map((trigger) => trigger.code)).toContain('gone_trigger');
    } finally {
      present.delete('gone');
    }
  });

  it('refuses a code outside the grammar, and a code another owner already registered', () => {
    const subject = registry();
    expect(() => subject.register({ ownerModuleId: 'acme', code: 'Signed-Off', labelKey: 'x' })).toThrow(/Signed-Off/);
    expect(() => subject.register({ ownerModuleId: 'acme', code: 'shared', labelKey: 'x' })).toThrow(/shared/);
    subject.register({ ownerModuleId: 'acme', code: 'acme_signed_off', labelKey: 'x' });
    expect(() => subject.register({ ownerModuleId: 'other', code: 'acme_signed_off', labelKey: 'y' })).toThrow(
      /acme_signed_off/,
    );
  });

  it('re-registering the same trigger by the same owner is a no-op', () => {
    const subject = registry();
    subject.register({ ownerModuleId: 'acme', code: 'acme_signed_off', labelKey: 'x' });
    subject.register({ ownerModuleId: 'acme', code: 'acme_signed_off', labelKey: 'x' });
    expect(subject.list().filter((trigger) => trigger.code === 'acme_signed_off')).toHaveLength(1);
  });

  it('answers whether a code is registered by a present owner', () => {
    const subject = registry();
    subject.register({ ownerModuleId: 'gone', code: 'gone_trigger', labelKey: 'x' });
    expect(subject.has('accepted')).toBe(true);
    expect(subject.has('gone_trigger')).toBe(false);
    expect(subject.has('nothing')).toBe(false);
  });
});
