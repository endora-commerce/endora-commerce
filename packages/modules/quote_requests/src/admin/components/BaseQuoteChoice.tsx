import { useId, type ReactNode } from 'react';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import type { BaseQuoteOnShare } from '@endora-commerce/contracts';

/**
 * `specs/219-quote-base-document/` (FR-052, FR-053; contracts/ui.md §1, §3) — what sharing this
 * quote does to its base quote: close it, or keep it open. A native `fieldset` with two native
 * radios (the kit has no radio group, and ui.md says not to add one): the legend names the base,
 * each option is described by its hint, and the browser walks the group with the arrow keys.
 *
 * Controlled: the create screen keeps the value until it saves, the quote screen saves on change.
 * `busy` marks the group while a save is in flight. It never disables the radios: a disabled radio
 * drops the keyboard focus, so the caller queues a change made meanwhile instead.
 */
export function BaseQuoteChoice(props: {
  readonly baseNumber: string;
  readonly value: BaseQuoteOnShare;
  readonly onChange: (next: BaseQuoteOnShare) => void;
  readonly disabled?: boolean;
  readonly busy?: boolean;
}): ReactNode {
  const t = useTranslation('quote_requests');
  const id = useId();
  const options: ReadonlyArray<{ value: BaseQuoteOnShare; label: string; hint: string }> = [
    { value: 'close', label: t('base.choice.close', { id: props.baseNumber }), hint: t('base.choice.closeHint') },
    { value: 'keep_open', label: t('base.choice.keep', { id: props.baseNumber }), hint: t('base.choice.keepHint') },
  ];
  return (
    <fieldset className="space-y-3" aria-busy={props.busy || undefined}>
      <legend className="mb-2 text-sm font-medium">{t('base.choice.legend', { id: props.baseNumber })}</legend>
      {options.map((option) => {
        const inputId = `${id}-${option.value}`;
        return (
          <div key={option.value} className="flex items-start gap-3">
            <input
              id={inputId}
              type="radio"
              name={`${id}-on-share`}
              value={option.value}
              className="mt-1 size-4 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              checked={props.value === option.value}
              disabled={props.disabled ?? false}
              aria-describedby={`${inputId}-hint`}
              onChange={(): void => props.onChange(option.value)}
            />
            <div className="min-w-0">
              <label htmlFor={inputId} className="text-sm leading-6">
                {option.label}
              </label>
              <p id={`${inputId}-hint`} className="text-xs text-muted-foreground">
                {option.hint}
              </p>
            </div>
          </div>
        );
      })}
    </fieldset>
  );
}
