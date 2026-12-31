import {
  apiAttributeTypeOf,
  ERROR_CODES,
  type CatalogAttributeReadPort,
  type CatalogAttributeView,
  type SettingWriteValidator,
  type SettingWriteValidationInput,
} from '@endora-commerce/contracts';
import { HttpError, localizableError } from '@endora-commerce/platform/http';
import { QUOTE_REQUESTS_SETTING_CODES } from '../../manifest.js';
import { kindAttributeFromSetting, lineAttributeColumnsFromSetting } from './line-settings.js';

const COLUMNS = QUOTE_REQUESTS_SETTING_CODES.LINE_ATTRIBUTE_COLUMNS;
const KIND = QUOTE_REQUESTS_SETTING_CODES.KIND_ATTRIBUTE;

const isSingleSelect = (attribute: CatalogAttributeView): boolean =>
  apiAttributeTypeOf(attribute.valueType, attribute.displayAsSlider) === 'select';

const refuse = (path: string, issue: string, key: string, params: Record<string, string>): HttpError =>
  localizableError(new HttpError(400, ERROR_CODES.VALIDATION_FAILED, issue, [{ path, issue }]), {
    moduleId: 'quote_requests',
    key,
    params,
  });

/**
 * `specs/208-quote-line-editing/` (data-model §1.5; FR-026, FR-029; Q-15, N-03) — the write rule
 * of the two line settings, on `settings`' validator registry. `settings` has already checked the
 * shape (a reference `string_list`: distinct keys, at most 50); this answers whether the keys name
 * attributes:
 *
 * - a column key the write **newly** introduces must name an attribute; any type is allowed;
 * - a kind key newly chosen must name a single-select attribute (API type `select`: stored `enum`
 *   or `select`); `''` clears it;
 * - a key already stored is accepted on re-save even if its attribute is gone or changed type, so
 *   an unavailable entry stays until the operator removes it (Q-15);
 * - a write that targets sales channels is refused: only the all-channels value is read, and a
 *   per-channel one would be silently ignored (N-03).
 *
 * The catalogue is read only when the write introduces a key. If it cannot be
 * read, the write is not judged and nothing is stored: the port's own refusal
 * (e.g. `503 MODULE_DISABLED`) reaches the caller unchanged, and any other
 * failure propagates as an error for the error handler to log in full.
 * Attributes are platform-wide records (`product_attributes` has no tenant
 * column), as these settings are, so the read is the same for every caller.
 */
export function createLineSettingsValidator(
  attributes: Pick<CatalogAttributeReadPort, 'listAll'>,
): SettingWriteValidator {
  const byKey = async (): Promise<Map<string, CatalogAttributeView>> =>
    new Map((await attributes.listAll()).map((attribute) => [attribute.key, attribute]));

  return {
    contributorModuleId: 'quote_requests',
    codes: [COLUMNS, KIND],
    async validate(input: SettingWriteValidationInput): Promise<void> {
      if (input.targetedChannelIds.length > 0) {
        throw refuse(
          'scope',
          `Setting "${input.code}" applies to all sales channels; it cannot be set per channel.`,
          'settingRefusals.allChannels',
          { setting: input.code },
        );
      }
      const current = input.currentValues ?? [];

      if (input.code === COLUMNS) {
        const stored = new Set(current.flatMap((value) => lineAttributeColumnsFromSetting(value)));
        const proposed = Array.isArray(input.proposedValue) ? input.proposedValue : [];
        const introduced = proposed
          .map((key, index) => ({ key, index }))
          .filter((entry): entry is { key: string; index: number } => typeof entry.key === 'string' && !stored.has(entry.key));
        if (introduced.length === 0) return;
        const known = await byKey();
        const unknown = introduced.find((entry) => !known.has(entry.key));
        if (unknown) {
          throw refuse(`value[${unknown.index}]`, `No attribute has the key "${unknown.key}".`, 'settingRefusals.unknownAttribute', {
            key: unknown.key,
          });
        }
        return;
      }

      const key = kindAttributeFromSetting(input.proposedValue);
      if (key === '' || current.some((value) => kindAttributeFromSetting(value) === key)) return;
      const attribute = (await byKey()).get(key);
      if (!attribute || !isSingleSelect(attribute)) {
        throw refuse(
          'value',
          `The kind attribute must be a single-select attribute; "${key}" is not one.`,
          'settingRefusals.kindAttribute',
          { key },
        );
      }
    },
  };
}
