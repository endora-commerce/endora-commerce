import type { ReactNode } from 'react';
import { AssetFieldPicker } from '@endora-commerce/admin-kit/components';
interface Props {
  value: string;
  onChange: (next: string) => void;
  /**
   * Issue #3238 — the row is locked: the chosen asset is shown, the picker
   * does not open (so it offers no upload and no drop target) and there is no
   * clear.
   */
  readOnly?: boolean;
}

/**
 * Settings editor for string values that store an Assets Library UUID
 * (convention: code ends with `_asset_id`).
 */
export function AssetIdSettingInput({ value, onChange, readOnly = false }: Props): ReactNode {
  return (
    <AssetFieldPicker
      value={value}
      onChange={onChange}
      acceptMimePrefix="image/"
      allowUpload={!readOnly}
      disabled={readOnly}
      placeholder="Select an image from the Assets Library"
    />
  );
}
