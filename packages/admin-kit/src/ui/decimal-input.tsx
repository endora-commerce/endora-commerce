import {
  forwardRef,
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type InputHTMLAttributes,
  type Ref,
} from 'react';
import { decimalSign, plainDecimal } from '../lib/decimal.js';
import { useAfterPress } from '../lib/use-after-press.js';
import { cn } from '../lib/utils.js';
import { useTranslation } from '../i18n/useTranslation.js';
import { useTranslationContext } from '../i18n/TranslationProvider.js';
import { Input } from './input.js';

export interface DecimalInputProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'defaultValue' | 'onChange' | 'type' | 'inputMode' | 'step' | 'min' | 'max'> {
  /** The number held: as a number, or as text with a dot for the decimal sign. */
  value: number | string | null | undefined;
  /**
   * What was typed: with a dot for the decimal sign when it is a number (`150,50` is `150.50`), an
   * empty string for an empty field, and the text itself, with `readable` false, when it is neither.
   */
  onValueChange: (text: string, readable: boolean) => void;
  min?: number;
  max?: number;
  /** The digits taken after the decimal sign. More are refused, never cut. */
  places?: number;
}

type Problem = 'notNumber' | 'min' | 'max' | 'places';

function shownText(value: DecimalInputProps['value'], language: string): string {
  if (value === null || value === undefined || (typeof value === 'number' && !Number.isFinite(value))) return '';
  const text = String(value);
  return plainDecimal(text) === null ? text : text.replace('.', decimalSign(language));
}

function problemOf(text: string, limits: { min?: number | undefined; max?: number | undefined; places?: number | undefined }): Problem | null {
  if (text.trim() === '') return null;
  const plain = plainDecimal(text);
  if (plain === null) return 'notNumber';
  if (limits.min !== undefined && Number(plain) < limits.min) return 'min';
  if (limits.max !== undefined && Number(plain) > limits.max) return 'max';
  // Zeros at the end say nothing more: a stored 12.5000 is 12.50.
  const digits = (plain.split('.')[1] ?? '').replace(/0+$/, '').length;
  return limits.places !== undefined && digits > limits.places ? 'places' : null;
}

/**
 * A field for an amount, a rate or another decimal. The browser's own number field knows only the
 * decimal sign of the browser's language and drops the other one without a word: `150,50` becomes
 * 15050 (issue #3817). This one takes a comma and a dot, keeps what was typed on screen, and refuses
 * text that is not a number. A whole number keeps the browser’s field.
 *
 * Inside a form with native validation the refusal stops the submit. A screen that saves in another
 * way calls {@link focusInvalidDecimal} first.
 */
export const DecimalInput = forwardRef<HTMLInputElement, DecimalInputProps>(function DecimalInput(
  { value, onValueChange, min, max, places, className, onFocus, onBlur, onInvalid, ...rest },
  ref,
) {
  const t = useTranslation('core');
  const { language } = useTranslationContext();
  const [typed, setTyped] = useState<string | null>(null);
  const [left, setLeft] = useState(false);
  const { watch, afterPress } = useAfterPress();
  const element = useRef<HTMLInputElement | null>(null);
  const seen = useRef(value);
  const emitted = useRef(false);
  const problemId = useId();

  // What the operator typed stays on screen until the owner holds another number.
  useLayoutEffect(() => {
    if (!Object.is(seen.current, value)) {
      if (!emitted.current) {
        setTyped((text) => (text !== null && plainDecimal(text) !== null && Number(plainDecimal(text)) === Number(value ?? Number.NaN) ? text : null));
      }
      seen.current = value;
    }
    emitted.current = false;
  });

  const text = typed ?? shownText(value, language);
  const problem = rest.readOnly || rest.disabled ? null : problemOf(text, { min, max, places });
  const local = (number: number): string => shownText(number, language);
  const message =
    problem === null
      ? ''
      : t(`common.decimalInput.${problem}`, {
          text: text.trim(),
          example: `150${decimalSign(language)}50`,
          min: min === undefined ? '' : local(min),
          max: max === undefined ? '' : local(max),
          places: places ?? '',
        });
  useLayoutEffect(() => {
    element.current?.setCustomValidity(message);
  }, [message]);

  const setElement = useCallback(
    (node: HTMLInputElement | null): void => {
      element.current = node;
      assign(ref, node);
    },
    [ref],
  );

  const callerInvalid = rest['aria-invalid'];
  const marked = problem !== null && left;
  const describedBy = [marked ? problemId : undefined, rest['aria-describedby']].filter(Boolean).join(' ');
  return (
    <>
      <Input
        {...rest}
        ref={setElement}
        type="text"
        inputMode="decimal"
        autoComplete={rest.autoComplete ?? 'off'}
        className={cn('tabular-nums', className)}
        value={text}
        data-decimal-problem={problem ?? undefined}
        aria-invalid={marked || callerInvalid === true || callerInvalid === 'true' ? true : undefined}
        aria-describedby={describedBy === '' ? undefined : describedBy}
        onChange={(event): void => {
          const next = event.target.value;
          const plain = plainDecimal(next);
          emitted.current = true;
          setTyped(next);
          // Nothing is said in the middle of a number.
          setLeft(false);
          onValueChange(plain ?? next.trim(), plain !== null || next.trim() === '');
        }}
        onFocus={(event): void => {
          watch();
          onFocus?.(event);
        }}
        onBlur={(event): void => {
          afterPress(() => setLeft(true));
          onBlur?.(event);
        }}
        onInvalid={(event: FormEvent<HTMLInputElement>): void => {
          setLeft(true);
          onInvalid?.(event);
          if (problem === null) return;
          // The browser's own bubble would cover the message below the field; the focus is its other half.
          event.preventDefault();
          const field = event.currentTarget;
          if (field.form?.querySelector('input:invalid, select:invalid, textarea:invalid') === field) field.focus();
        }}
      />
      <p id={problemId} aria-live="polite" className={marked ? 'mt-1 text-xs text-destructive' : 'sr-only'}>
        {marked ? message : ''}
      </p>
    </>
  );
});

function assign(ref: Ref<HTMLInputElement>, node: HTMLInputElement | null): void {
  if (typeof ref === 'function') ref(node);
  else if (ref) ref.current = node;
}

/**
 * Whether a {@link DecimalInput} inside `root` holds something it refuses. Focus goes to the first,
 * which says what is wrong. For a screen that saves without a form's native validation.
 */
export function focusInvalidDecimal(root: ParentNode | null): boolean {
  const field = root?.querySelector<HTMLInputElement>('input[data-decimal-problem]') ?? null;
  if (field === null) return false;
  field.focus();
  // Marks the field and shows its message, as a refused submit does.
  field.dispatchEvent(new Event('invalid', { cancelable: true }));
  return true;
}
