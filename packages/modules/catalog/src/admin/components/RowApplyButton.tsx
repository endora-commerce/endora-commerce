import type { ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@endora-commerce/admin-kit/ui';

/**
 * A per-warehouse row's immediate write. `outline`, never filled: the editor's one
 * Save is the page's only primary (DS-07, #1441). Its visible word stays "Apply"
 * while the write is in flight — a spinner and `aria-busy` say busy — so the
 * accessible name, which adds the warehouse and the variant, keeps containing the visible label
 * (WCAG 2.5.3) and the row does not reflow. Disabled while busy (no double write,
 * Doherty) and while the draft equals what is stored (nothing to apply).
 */
export function RowApplyButton({
  label,
  text,
  busy,
  disabled,
  onApply,
}: {
  label: string;
  text: string;
  busy: boolean;
  disabled: boolean;
  onApply: () => void;
}): ReactNode {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      aria-label={label}
      aria-busy={busy ? true : undefined}
      disabled={busy || disabled}
      onClick={onApply}
    >
      {busy ? <Loader2 aria-hidden="true" className="motion-safe:animate-spin" /> : null}
      {text}
    </Button>
  );
}
