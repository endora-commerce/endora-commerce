import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AdminZoneProps, SettingDto } from '@endora-commerce/contracts';
import { AdminZone, useAdminZone } from '@endora-commerce/admin-kit/zones';

/** A structured value, as the form is handed it: a JSON object, or `null` for nothing stored. */
type StructuredValue = Readonly<Record<string, unknown>> | null;

const ignore = (): void => {};
const NO_ERRORS: Readonly<Record<string, string>> = Object.freeze({});

/**
 * The value a `json` row's text holds, when a form can be handed it: `null` for
 * nothing stored (`''`, `null`), the object for a JSON object, and `undefined`
 * for anything else — text that is not JSON, an array, a string, a number — which
 * only the JSON box can show as it is.
 */
export function structuredValueOf(text: string): StructuredValue | undefined {
  if (text.trim() === '') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (parsed === null) return null;
  if (typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
  return parsed as Readonly<Record<string, unknown>>;
}

export type StructuredSettingEditor =
  | { readonly offered: false }
  | {
      readonly offered: true;
      readonly value: StructuredValue;
      readonly onUnsupportedValue: () => void;
    };

/**
 * Issue #3777 — whether a `json` row is edited through a contribution to
 * `settings.setting.editor` rather than as JSON text, and what it is handed.
 *
 * Offered when the row is a `json` setting (a secret is a type of its own, so
 * never), a contribution renders for it (the host's probe, the
 * `ReferenceSettingInput.tsx` precedent), and both the stored value and the
 * draft are a JSON object or nothing. A contribution that calls
 * `onUnsupportedValue` is not offered again for that stored value: the row
 * shows the JSON box until what is stored changes, so the operator can see and
 * fix what the form could not show.
 */
export function useStructuredSettingEditor(
  setting: SettingDto,
  draft: { readonly text: string; readonly initialText: string },
): StructuredSettingEditor {
  const probe = useMemo<AdminZoneProps<'settings.setting.editor'>>(
    () => ({
      settingCode: setting.code,
      ownerModule: setting.ownerModule,
      channelCode: null,
      value: null,
      onChange: ignore,
      readOnly: true,
      describedById: undefined,
      errors: NO_ERRORS,
      onUnsupportedValue: ignore,
    }),
    [setting.code, setting.ownerModule],
  );
  const contributions = useAdminZone('settings.setting.editor', probe);
  // The stored text the form said it cannot show; the JSON box stands for it.
  const [unsupportedFor, setUnsupportedFor] = useState<string | null>(null);
  const storedRef = useRef(draft.initialText);
  storedRef.current = draft.initialText;
  const onUnsupportedValue = useCallback(() => setUnsupportedFor(storedRef.current), []);
  // Parsed once per text, so the form is handed the same object until the text changes.
  const stored = useMemo(() => structuredValueOf(draft.initialText), [draft.initialText]);
  const value = useMemo(() => structuredValueOf(draft.text), [draft.text]);

  if (setting.valueType !== 'json' || contributions.length === 0) return { offered: false };
  if (unsupportedFor !== null && unsupportedFor === draft.initialText) return { offered: false };
  if (stored === undefined || value === undefined) return { offered: false };
  return { offered: true, value, onUnsupportedValue };
}

interface Props {
  setting: SettingDto;
  editor: Extract<StructuredSettingEditor, { offered: true }>;
  /** `null` for the whole shop's value, else the sales channel being viewed. */
  channelContext: string | null;
  readOnly: boolean;
  describedById: string | undefined;
  /** The last refused save's `details[].path` → `issue`, or empty. */
  errors: Readonly<Record<string, string>> | undefined;
  /** The row's draft text: the next value, serialised. */
  onChange: (text: string) => void;
}

/**
 * The control of a structured setting with a contributed form: the zone, handed
 * the parsed draft. What the form reports becomes the row's JSON text, so the
 * page's one Save and the settings write path are unchanged.
 */
export function StructuredSettingInput({
  setting,
  editor,
  channelContext,
  readOnly,
  describedById,
  errors,
  onChange,
}: Props): ReactNode {
  const report = useCallback(
    (next: Readonly<Record<string, unknown>>) => {
      if (readOnly) return;
      onChange(JSON.stringify(next));
    },
    [onChange, readOnly],
  );
  const props = useMemo<AdminZoneProps<'settings.setting.editor'>>(
    () => ({
      settingCode: setting.code,
      ownerModule: setting.ownerModule,
      channelCode: channelContext,
      value: editor.value,
      onChange: report,
      readOnly,
      describedById,
      errors: errors ?? NO_ERRORS,
      onUnsupportedValue: editor.onUnsupportedValue,
    }),
    [
      setting.code,
      setting.ownerModule,
      channelContext,
      editor.value,
      editor.onUnsupportedValue,
      report,
      readOnly,
      describedById,
      errors,
    ],
  );
  return <AdminZone name="settings.setting.editor" props={props} />;
}
