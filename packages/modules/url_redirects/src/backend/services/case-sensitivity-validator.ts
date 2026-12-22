import type { SettingWriteValidator } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { URL_REDIRECT_SETTING_CODES } from './host-list-validator.js';

/** Rules in force on a channel that differ only in case: one scope, language, match type and folded source. */
export interface CaseVariantGroup {
  readonly salesChannelId: string | null;
  readonly languageCode: string | null;
  readonly matchType: 'exact' | 'prefix' | 'pattern';
  readonly sourcePathFolded: string;
  readonly rules: ReadonlyArray<{ readonly id: string; readonly sourcePath: string }>;
}

export interface CaseSensitivityValidatorDeps {
  /**
   * The case-variant groups among the enabled rules a channel holds (its own and the all-channels
   * rules), read on `em` — the settings write's transaction — when there is one.
   */
  variantGroups(salesChannelId: string, em?: unknown): Promise<readonly CaseVariantGroup[]>;
  /** Takes the rules' transaction-scoped lock on `em` (`lockRules`). */
  lockRules?(em: unknown): Promise<void>;
}

/**
 * Owner ruling OD-2 (2026-12-17): `url_redirects.case_sensitive` cannot be turned off on a channel
 * while rules in force there differ only in case — off, the channel could no longer tell them
 * apart. Contributed to the `settings` module's validator registry (research R-17, the `seo`
 * precedent). Every channel the write leaves case-insensitive is checked, and the refusal lists
 * each group of variants so the operator can change or delete them first.
 *
 * It opts in (`transactional: true`), so `settings` runs it inside the write's transaction and
 * hands that over as `input.em`; the validator takes the rules' lock there before reading (T136,
 * review N6, review of #2726 finding 2), and the lock is held
 * until the setting commits. A rule save holding the lock is waited for, so its rule is seen; a
 * rule save arriving later waits, then reads the committed setting.
 */
export function createCaseSensitivityValidator(deps: CaseSensitivityValidatorDeps): SettingWriteValidator {
  const code = URL_REDIRECT_SETTING_CODES.CASE_SENSITIVE;
  return {
    contributorModuleId: 'url_redirects',
    codes: [code],
    transactional: true,
    async validate(input) {
      const targeted = new Set(input.targetedChannelIds);
      const turnedOff = input.projection
        .filter((channel) => channel.value !== true)
        .filter((channel) => targeted.size === 0 || targeted.has(channel.salesChannelId))
        .map((channel) => channel.salesChannelId);
      const salesChannelIds: string[] = [];
      const groups: CaseVariantGroup[] = [];
      if (turnedOff.length === 0) return;
      if (input.em !== undefined) await deps.lockRules?.(input.em);
      for (const channelId of turnedOff) {
        const found = await deps.variantGroups(channelId, input.em);
        if (found.length === 0) continue;
        salesChannelIds.push(channelId);
        for (const group of found) {
          if (!groups.some((g) => sameGroup(g, group))) groups.push(group);
        }
      }
      if (salesChannelIds.length === 0) return;
      throw new HttpError(
        422,
        'URL_REDIRECT_CASE_VARIANTS_EXIST',
        'Case sensitivity cannot be turned off while redirects on this sales channel differ only in capital letters.',
        { settingCode: code, salesChannelIds, groups },
      );
    },
  };
}

function sameGroup(a: CaseVariantGroup, b: CaseVariantGroup): boolean {
  return (
    a.salesChannelId === b.salesChannelId &&
    a.languageCode === b.languageCode &&
    a.matchType === b.matchType &&
    a.sourcePathFolded === b.sourcePathFolded
  );
}
