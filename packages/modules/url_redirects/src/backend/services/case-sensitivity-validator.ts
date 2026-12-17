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
  /** The case-variant groups among the enabled rules a channel holds (its own and the all-channels rules). */
  variantGroups(salesChannelId: string): Promise<readonly CaseVariantGroup[]>;
}

/**
 * Owner ruling OD-2 (2026-12-17): `url_redirects.case_sensitive` cannot be turned off on a channel
 * while rules in force there differ only in case — off, the channel could no longer tell them
 * apart. Contributed to the `settings` module's validator registry (research R-17, the `seo`
 * precedent). Every channel the write leaves case-insensitive is checked, and the refusal lists
 * each group of variants so the operator can change or delete them first.
 */
export function createCaseSensitivityValidator(deps: CaseSensitivityValidatorDeps): SettingWriteValidator {
  const code = URL_REDIRECT_SETTING_CODES.CASE_SENSITIVE;
  return {
    contributorModuleId: 'url_redirects',
    codes: [code],
    async validate(input) {
      const targeted = new Set(input.targetedChannelIds);
      const turnedOff = input.projection
        .filter((channel) => channel.value !== true)
        .filter((channel) => targeted.size === 0 || targeted.has(channel.salesChannelId))
        .map((channel) => channel.salesChannelId);
      const salesChannelIds: string[] = [];
      const groups: CaseVariantGroup[] = [];
      for (const channelId of turnedOff) {
        const found = await deps.variantGroups(channelId);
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
