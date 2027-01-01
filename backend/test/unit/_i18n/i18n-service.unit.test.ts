import { describe, expect, it, vi } from 'vitest';
import { I18nService } from '@endora-commerce/mod-i18n/backend';
import { MissingKeyLogger } from '@endora-commerce/mod-i18n/backend';

/**
 * T048 / FR-013 — backend resolver fallback chain.
 *
 * The translate() path is unit-tested over a stub instance snapshot (spec
 * 206: the service reads layers 1, 3 and 4 from a per-process snapshot), so no
 * real EM/Knex is needed and reaching one is a failure.
 */
describe('I18nService.translate', () => {
  function makeService(opts: {
    en?: Record<string, Record<string, string>>;
    pl?: Record<string, Record<string, string>>;
    enVersion?: number;
    plVersion?: number;
  }): { svc: I18nService; logger: MissingKeyLogger; logSink: ReturnType<typeof vi.fn> } {
    const logSink = vi.fn();
    const logger = new MissingKeyLogger({ logger: { info: logSink } });
    const snapshotOf = (language: string, bundles: Record<string, Record<string, string>>, version: number) => ({
      language,
      bundleVersion: version,
      overrideRevision: 0,
      bundles: new Map(Object.entries(bundles)),
      overlay: new Map(),
      overlayOwners: new Map(),
      instance: new Map(),
    });
    const svc = new I18nService({
      em: () => {
        throw new Error('EM should not be called when the snapshot is stubbed');
      },
      missingKeyLogger: logger,
      snapshot: {
        get: async (language: string) =>
          language === 'en'
            ? snapshotOf('en', opts.en ?? {}, opts.enVersion ?? 1)
            : snapshotOf(language, opts.pl ?? {}, opts.plVersion ?? 1),
      },
      channelDeltas: { get: async () => new Map() },
      ambientReader: () => null,
    });
    return { svc, logger, logSink };
  }

  it('returns the requested-language value when present', async () => {
    const { svc, logSink } = makeService({
      pl: { settings: { 'actions.save': 'Zapisz' } },
      en: { settings: { 'actions.save': 'Save' } },
    });
    expect(await svc.translate('settings', 'actions.save', 'pl')).toBe('Zapisz');
    expect(logSink).not.toHaveBeenCalled();
  });

  it('falls back to English when missing in pl, and emits one log line', async () => {
    const { svc, logSink } = makeService({
      pl: {},
      en: { settings: { 'actions.save': 'Save' } },
    });
    expect(await svc.translate('settings', 'actions.save', 'pl')).toBe('Save');
    expect(logSink).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(logSink.mock.calls[0]![0] as string);
    expect(payload.fellBackTo).toBe('en');
    expect(payload.languageCode).toBe('pl');
    expect(payload.key).toBe('actions.save');
  });

  it('returns the placeholder when both languages are missing, and emits one log line', async () => {
    const { svc, logSink } = makeService({ pl: {}, en: {} });
    expect(await svc.translate('settings', 'actions.unknown', 'pl')).toBe(
      'settings.actions.unknown',
    );
    expect(logSink).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(logSink.mock.calls[0]![0] as string);
    expect(payload.fellBackTo).toBe('placeholder');
  });

  it('does not consult EN when language is already EN — emits placeholder log line directly', async () => {
    const { svc, logSink } = makeService({ en: {} });
    expect(await svc.translate('settings', 'actions.unknown', 'en')).toBe(
      'settings.actions.unknown',
    );
    expect(logSink).toHaveBeenCalledTimes(1);
  });

  it('interpolates {name} placeholders from the params map', async () => {
    const { svc } = makeService({
      pl: { orders: { 'toast.created': 'Zamówienie {id} utworzone' } },
    });
    expect(
      await svc.translate('orders', 'toast.created', 'pl', { id: '42' }),
    ).toBe('Zamówienie 42 utworzone');
  });

  it('leaves unfilled placeholders visible (no silent elision)', async () => {
    const { svc } = makeService({
      pl: { orders: { 'toast.created': 'Zamówienie {id} utworzone' } },
    });
    expect(await svc.translate('orders', 'toast.created', 'pl')).toBe(
      'Zamówienie {id} utworzone',
    );
  });

  it('returns the placeholder when the scope itself is absent from both bundles', async () => {
    const { svc } = makeService({
      pl: { other: { 'k.v': 'pl-other' } },
      en: { other: { 'k.v': 'en-other' } },
    });
    expect(await svc.translate('absent_module', 'whatever.key', 'pl')).toBe(
      'absent_module.whatever.key',
    );
  });
});
