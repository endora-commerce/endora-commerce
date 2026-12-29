import {
  createContext,
  useContext,
  useEffect,
  useId,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { Alert, AlertDescription } from '../../ui/alert.js';
import { Button } from '../../ui/button.js';
import { Input } from '../../ui/input.js';
import { Select } from '../../ui/select.js';
import { useTranslationContext } from '../../i18n/TranslationProvider.js';
import { useTranslation } from '../../i18n/useTranslation.js';
import { useAfterPress } from '../../lib/use-after-press.js';
import { isStoredNumber, numberFieldText, probablyMeant, readList, readNumber, writeNumber, type ValueShape } from './rule-values.js';

type Value = string | number | boolean;

/** Tells the builder whether a condition holds values that must not be saved. */
export const RuleValidityContext = createContext<(id: string, invalid: boolean) => void>(() => undefined);

export interface ConditionValuesInput {
  values: Value[];
  shape: ValueShape;
  /** What is typed is a number: a comma or a dot is its decimal sign. */
  numeric: boolean;
  /** Store numbers as numbers; an attribute's are stored as text, as they always were. */
  storeNumbers: boolean;
  /** The operator as the select names it, for the sentence that says how the value was read. */
  operatorLabel: string;
  valueLabel: string;
  placeholder: string;
  disabled: boolean;
  /** One choice of these, for an operator that takes one value. */
  options?: Array<{ value: string; label: string }> | undefined;
  unlistedLabel: string;
  onChange: (values: Value[]) => void;
}

/** How many values an operator reads; `null` when it reads all of them. */
const READ: Readonly<Record<ValueShape, number | null>> = { none: null, one: 1, two: 2, list: null };

/**
 * The value fields of one condition and what is said about them (issue #3808).
 *
 * A field keeps what is typed until it is left, or Enter is pressed; only then is it read. What was
 * read is said below it. Text that is not a value is stored as it was typed and refused: the
 * builder marks the field, and the server refuses the write. A stored condition that holds more
 * values than its operator reads is shown with what counts and what was probably meant, and stays
 * invalid until one of them is chosen.
 */
export function useConditionValues(input: ConditionValuesInput): { inputs: ReactNode; message: ReactNode } {
  const { values, shape, numeric, storeNumbers, operatorLabel, valueLabel, placeholder, disabled, options, onChange } = input;
  const t = useTranslation('core');
  const { language } = useTranslationContext();
  const id = useId();
  const report = useContext(RuleValidityContext);
  const { watch, afterPress } = useAfterPress();
  // What was said when the field was left by a press: it stays until the release, so that nothing moves.
  const [held, setHeld] = useState<{ message: ReactNode } | null>(null);
  /** The fields were left once, or a save was refused for them. */
  const [visited, setVisited] = useState(false);

  const shown = (value: Value): string => {
    const option = options?.find((entry) => entry.value === String(value));
    if (option) return option.label;
    const number = numeric ? readNumber(String(value)) : null;
    return number === null ? String(value) : writeNumber(number, language);
  };
  const fieldText = (value: Value | undefined): string =>
    value === undefined ? '' : numeric ? numberFieldText(value, language) : String(value);
  const textsOf = (stored: Value[]): string[] =>
    shape === 'list'
      ? [stored.map(fieldText).join('; ')]
      : shape === 'two'
        ? [fieldText(stored[0]), fieldText(stored[1])]
        : [fieldText(stored[0])];

  // What is typed belongs to the values it was read as: any other values replace it.
  const key = `${shape}|${JSON.stringify(values)}`;
  const [state, setState] = useState(() => ({ key, texts: textsOf(values), typed: false, read: false }));
  if (state.key !== key) setState({ key, texts: textsOf(values), typed: false, read: false });
  const texts = state.key === key ? state.texts : textsOf(values);

  const stored = (text: string): Value => {
    const number = numeric ? readNumber(text) : null;
    if (number === null) return text.trim();
    return storeNumbers ? number : String(number);
  };
  const readTexts = (): Value[] => {
    if (shape === 'list') {
      const reading = readList(texts[0] ?? '', numeric);
      if (!reading.ok) return [(texts[0] ?? '').trim()];
      return reading.values.map(stored);
    }
    if (texts.every((text) => text.trim() === '')) return [];
    return texts.map(stored);
  };
  const commit = (): void => {
    if (!state.typed) return;
    const next = readTexts();
    setState({ key: `${shape}|${JSON.stringify(next)}`, texts, typed: false, read: true });
    onChange(next);
  };

  const readCount = READ[shape];
  const extra = readCount !== null && values.length > readCount;
  const example = writeNumber(500.5, language);
  const pairText = (pair: ReadonlyArray<Value>): string => pair.map(shown).join(' – ');

  const errorText = ((): string | null => {
    if (extra || shape === 'none') return null;
    if (shape === 'two' && (values.length < 2 || values.some((value) => String(value).trim() === ''))) {
      return t('ruleBuilder.values.error.pair');
    }
    if (!numeric) return null;
    // An amount to compare with nothing never matches; it is a field somebody emptied.
    if (shape === 'one' && values.length === 0) return t('ruleBuilder.values.error.empty', { example });
    for (const value of values) {
      if (isStoredNumber(value)) continue;
      const text = String(value);
      const reading = shape === 'list' ? readList(text, true) : null;
      if (reading && !reading.ok && reading.problem === 'ambiguous') {
        return t('ruleBuilder.values.error.ambiguous', {
          text: reading.text,
          one: reading.text.replace(',', '.'),
          two: reading.text.split(',').join('; '),
        });
      }
      return t('ruleBuilder.values.error.number', { text: reading && !reading.ok ? reading.text : text, example });
    }
    if (shape === 'two' && readNumber(String(values[0]))! > readNumber(String(values[1]))!) {
      return t('ruleBuilder.values.error.order');
    }
    return null;
  })();
  const invalid = extra || errorText !== null;
  // A condition just added is not finished yet: a save is refused, but nothing is marked before the operator was there.
  const quiet = invalid && !visited && values.every((value) => String(value).trim() === '');

  useEffect(() => {
    report(id, invalid);
    return () => report(id, false);
  }, [report, id, invalid]);

  if (shape === 'none') return { inputs: null, message: null };

  const readText = ((): string | null => {
    if (!state.read || invalid || values.length === 0) return null;
    if (shape === 'list' && values.length === 1) {
      const one = t('ruleBuilder.values.readAs', { value: `${operatorLabel} ${shown(values[0]!)}` });
      return String(values[0]).includes(',') ? `${one}. ${t('ruleBuilder.values.listHint')}` : one;
    }
    if (shape !== 'list') {
      return t('ruleBuilder.values.readAs', { value: `${operatorLabel} ${shape === 'two' ? pairText(values) : shown(values[0]!)}` });
    }
    return t('ruleBuilder.values.readAsList', { count: values.length, values: values.map(shown).join('; ') });
  })();

  const messageId = `${id}-message`;
  const setText = (index: number, text: string): void =>
    setState((current) => ({
      ...current,
      typed: true,
      read: false,
      texts: current.texts.map((old, at) => (at === index ? text : old)),
    }));
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    // Enter submits the form around the builder, so the value is read before that.
    if (event.key === 'Enter') commit();
  };
  // A one-line field drops the line breaks of a pasted column, which would join its values.
  const onPaste = (event: ClipboardEvent<HTMLInputElement>): void => {
    const pasted = event.clipboardData.getData('text');
    if (shape !== 'list' || !/\r?\n/.test(pasted.trim())) return;
    event.preventDefault();
    const field = event.currentTarget;
    const start = field.selectionStart ?? field.value.length;
    const end = field.selectionEnd ?? start;
    const text = pasted.trim().split(/\r?\n/).join('; ');
    setText(0, `${field.value.slice(0, start)}${text}${field.value.slice(end)}`);
  };

  const textField = (index: number, label: string, hint: string): ReactNode => (
    <Input
      key={index}
      className={shape === 'two' ? 'w-32' : 'w-48'}
      value={texts[index] ?? ''}
      disabled={disabled}
      inputMode={numeric && shape !== 'list' ? 'decimal' : undefined}
      aria-label={label}
      aria-invalid={(invalid && !quiet) || undefined}
      aria-describedby={messageId}
      placeholder={hint}
      onChange={(event) => setText(index, event.target.value)}
      data-incomplete={quiet || undefined}
      onInvalid={() => setVisited(true)}
      onFocus={watch}
      onBlur={() => {
        setHeld({ message });
        afterPress(() => {
          setHeld(null);
          setVisited(true);
        });
        commit();
      }}
      onKeyDown={onKeyDown}
      onPaste={onPaste}
    />
  );

  const chosen = values.length > 0 ? String(values[0]) : '';
  const inputs = options ? (
    <Select
      className="w-48"
      value={chosen}
      disabled={disabled}
      aria-label={valueLabel}
      aria-invalid={invalid || undefined}
      aria-describedby={messageId}
      onChange={(event) => onChange(event.target.value === '' ? [] : [event.target.value])}
    >
      <option value="">{placeholder}</option>
      {chosen !== '' && !options.some((entry) => entry.value === chosen) ? (
        <option value={chosen}>{`${chosen} (${input.unlistedLabel})`}</option>
      ) : null}
      {options.map((entry) => (
        <option key={entry.value} value={entry.value}>
          {entry.label}
        </option>
      ))}
    </Select>
  ) : shape === 'two' ? (
    <>
      {textField(0, t('ruleBuilder.values.from'), t('ruleBuilder.values.from'))}
      {textField(1, t('ruleBuilder.values.to'), t('ruleBuilder.values.to'))}
    </>
  ) : (
    textField(0, valueLabel, placeholder)
  );

  const meant = extra && numeric ? probablyMeant(values, shape) : null;
  const counted = readCount === null ? values : values.slice(0, readCount);
  const choose = (next: ReadonlyArray<Value>): void => onChange(next.map((value) => stored(String(value))));
  const message = extra ? (
    <Alert variant="warning" id={messageId} className="basis-full p-3">
      <AlertDescription className="flex flex-col gap-2">
        <span>
          {[
            t('ruleBuilder.values.extra.title', { count: values.length, values: values.map(shown).join('; ') }),
            t(shape === 'two' ? 'ruleBuilder.values.extra.firstTwoCount' : 'ruleBuilder.values.extra.firstCounts', {
              value: pairText(counted),
            }),
            ...(meant ? [t('ruleBuilder.values.extra.meant', { value: pairText(meant) })] : []),
            t('ruleBuilder.values.extra.decide'),
          ].join(' ')}
        </span>
        <span className="flex flex-wrap gap-2">
          {meant ? (
            <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => choose(meant)}>
              {t('ruleBuilder.values.extra.use', { value: pairText(meant) })}
            </Button>
          ) : null}
          <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => choose(counted)}>
            {t('ruleBuilder.values.extra.keep', { value: pairText(counted) })}
          </Button>
        </span>
      </AlertDescription>
    </Alert>
  ) : (
    <p
      id={messageId}
      role="status"
      className={
        !quiet && (errorText !== null || readText !== null)
          ? `basis-full text-xs ${errorText !== null ? 'text-destructive' : 'text-muted-foreground'}`
          : 'sr-only'
      }
    >
      {quiet ? null : (errorText ?? readText)}
    </p>
  );
  return { inputs, message: held ? held.message : message };
}
