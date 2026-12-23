'use client';

import { startTransition, useActionState, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { format } from '../../lib/i18n/format';
import { useTranslator } from '../../lib/i18n/translation-overrides';
import {
  IDLE_REVIEW_FORM,
  REVIEW_ERRORS,
  REVIEW_FIELDS,
  REVIEW_LIMITS,
  type ReviewField,
  type ReviewFormState,
  type ReviewFormValues,
} from '../../lib/reviews/review-form-state';
import { Star } from './RatingStars';

/**
 * The review form (`specs/215-product-reviews/contracts/storefront-rendering.md` §2): five labelled
 * radios for the stars, a title, a text, and the name it is shown under, with that name spelled out
 * beside the field. It posts to a server action and works without JavaScript.
 *
 * As in `AddressForm`, the submit is dispatched from `onSubmit`, because React resets a form after an
 * `action`-prop submission, which is the text a refused save must keep. The status region is mounted
 * empty, so what arrives in it is announced; after an answer focus goes to the first field at fault,
 * or to the region.
 */
export function ReviewForm({
  action,
  locale,
  hidden,
  initial,
  submitLabel,
  pendingLabel,
  hint,
  cancel,
  children,
}: {
  action: (state: ReviewFormState, formData: FormData) => Promise<ReviewFormState>;
  locale: string;
  /** What the action needs beside the fields: the review and its version. */
  hidden: Readonly<Record<string, string>>;
  initial: ReviewFormValues;
  submitLabel: string;
  pendingLabel: string;
  /** A line above the fields, gone after a save. */
  hint?: string;
  /** Beside the submit button. */
  cancel?: ReactNode;
  /** Where to go on to, under the message of a save. */
  children?: ReactNode;
}): ReactNode {
  const t = useTranslator(locale);
  const idBase = useId();
  const [state, formAction, pending] = useActionState(action, IDLE_REVIEW_FORM);
  const [values, setValues] = useState<ReviewFormValues>(state.kind === 'refused' ? state.values : initial);
  const formRef = useRef<HTMLFormElement>(null);
  const regionRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (state.kind === 'idle') return;
    const first = state.kind === 'refused' ? REVIEW_FIELDS.find((field) => state.fields[field]) : undefined;
    const target = first ? formRef.current?.querySelector<HTMLElement>(`[name="${first}"]`) : null;
    (target ?? regionRef.current)?.focus();
  }, [state]);

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    startTransition(() => formAction(data));
  };

  const errors = state.kind === 'refused' ? state.fields : {};
  const errorKey = state.kind === 'refused' ? REVIEW_ERRORS.errorKey(state.error) : null;
  const saved = state.kind === 'saved' ? t(`reviews.form.saved.${state.status}`) : null;
  const errorId = (field: ReviewField): string => `${idBase}-${field}-error`;
  const noteId = (field: ReviewField): string => `${idBase}-${field}-note`;

  const textField = (field: 'title' | 'body' | 'displayName', label: string, note: string): ReactNode => {
    const error = errors[field];
    const shared = {
      id: `${idBase}-${field}`,
      name: field,
      value: values[field],
      maxLength: REVIEW_LIMITS[field],
      placeholder: ' ',
      'aria-invalid': error ? true : undefined,
      'aria-describedby': error ? `${errorId(field)} ${noteId(field)}` : noteId(field),
      onChange: (event: { target: { value: string } }): void => setValues((now) => ({ ...now, [field]: event.target.value })),
    };
    return (
      <div className="grid gap-1">
        <div className="b2b-auth__field">
          {field === 'body' ? <textarea {...shared} rows={5} /> : <input {...shared} type="text" />}
          <label htmlFor={shared.id}>{label}</label>
        </div>
        {error ? (
          <p id={errorId(field)} className="m-0 text-[13px] text-bad">
            {t(error)}
          </p>
        ) : null}
        <p id={noteId(field)} className="m-0 text-[12px] text-muted">
          {note}
        </p>
      </div>
    );
  };
  const lengthNote = (field: 'title' | 'body'): string =>
    format(t('reviews.form.length'), {
      count: values[field].length.toLocaleString(locale),
      max: REVIEW_LIMITS[field].toLocaleString(locale),
    });

  return (
    <div className="grid gap-4">
      <div
        ref={regionRef}
        role="status"
        tabIndex={-1}
        className={`focus:outline-none ${errorKey ? 'b2b-auth__error' : saved ? 'b2b-auth__success' : ''}`}
      >
        {errorKey ? t(errorKey) : saved}
      </div>
      {saved ? (
        <div>{children}</div>
      ) : (
        <form ref={formRef} action={formAction} onSubmit={onSubmit} className="grid gap-4">
          {hint ? <p className="m-0 text-[13px] text-muted">{hint}</p> : null}
          {Object.entries(hidden).map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
          <fieldset
            className="m-0 border-0 p-0"
            aria-describedby={errors.rating ? errorId('rating') : undefined}
          >
            <legend className="mb-1 p-0 text-[14px] font-medium text-fg">{t('reviews.form.rating')}</legend>
            <div className="flex flex-wrap gap-x-4">
              {[1, 2, 3, 4, 5].map((rating) => (
                <label key={rating} className="inline-flex min-h-touch cursor-pointer items-center gap-2 text-[14px]">
                  <input
                    type="radio"
                    name="rating"
                    value={rating}
                    required
                    checked={values.rating === rating}
                    onChange={(): void => setValues((now) => ({ ...now, rating }))}
                  />
                  <Star fill="full" />
                  <span>{format(t('reviews.form.ratingOption'), { rating: String(rating) })}</span>
                </label>
              ))}
            </div>
            {errors.rating ? (
              <p id={errorId('rating')} className="m-0 text-[13px] text-bad">
                {t(errors.rating)}
              </p>
            ) : null}
          </fieldset>
          {textField('title', t('reviews.form.title'), lengthNote('title'))}
          {textField('body', t('reviews.form.body'), lengthNote('body'))}
          {textField(
            'displayName',
            t('reviews.form.name'),
            format(t('reviews.form.shownAs'), { name: values.displayName.trim() || t('reviews.anonymous') }),
          )}
          <div className="flex flex-wrap items-center gap-3">
            <button type="submit" className="btn btn--primary min-h-touch" aria-disabled={pending || undefined} aria-busy={pending || undefined}>
              {pending ? pendingLabel : submitLabel}
            </button>
            {cancel}
          </div>
        </form>
      )}
    </div>
  );
}
