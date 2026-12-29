'use client';

import { useEffect, useRef, useState, useTransition, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { LocalizedForm, useLocalizedPath } from '../lib/i18n/localized-link';
import { startNavigation } from './NavigationFeedback';

/**
 * The form of the variant picker around its options, and what is bought with the choice (issue #377).
 *
 * Without JavaScript the form is sent with its button and the server renders the choice. With it, a
 * change goes to the same address at once, so there is one rendering of price, stock and buttons.
 * While that runs, `children` cannot be used: they would still order the variant chosen before.
 */
export function VariantChoice({
  productPath,
  options,
  chosen,
  submitLabel,
  children,
}: {
  /** The product page's logical path, without a query. */
  productPath: string;
  /** The picker's server-rendered options; `null`: the product has none to choose by. */
  options: ReactNode;
  /** The value the server holds as chosen, by field name; `''` for none. */
  chosen: Readonly<Record<string, string>>;
  submitLabel: string;
  children: ReactNode;
}): ReactNode {
  const router = useRouter();
  const localizedPath = useLocalizedPath();
  const form = useRef<HTMLFormElement>(null);
  const [enhanced, setEnhanced] = useState(false);
  const [pending, startTransition] = useTransition();
  useEffect(() => setEnhanced(true), []);

  // A choice the server took back, or the browser's Back button: a field the buyer has used keeps
  // its own state, whatever is rendered into it.
  const state = JSON.stringify(chosen);
  useEffect(() => {
    if (pending) return;
    for (const [name, value] of Object.entries(JSON.parse(state) as Record<string, string>)) {
      for (const field of form.current?.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input[type=radio], select') ?? []) {
        if (field.name !== name) continue;
        if (field instanceof HTMLInputElement) field.checked = field.value === value;
        else field.value = value;
      }
    }
  }, [state, pending]);

  if (options === null) return children;

  const choose = (): void => {
    if (!form.current) return;
    const query = new URLSearchParams();
    for (const [name, value] of new FormData(form.current)) if (typeof value === 'string' && value !== '') query.set(name, value);
    startNavigation();
    startTransition(() => router.replace(`${localizedPath(productPath)}?${query.toString()}`, { scroll: false }));
  };

  return (
    <>
      <LocalizedForm
        ref={form}
        id="variants"
        method="get"
        action={`${productPath}#variants`}
        onChange={choose}
        className="mt-4 flex flex-col gap-4"
      >
        {options}
        {enhanced ? null : (
          <button type="submit" className="btn btn--outline min-h-touch self-start">
            {submitLabel}
          </button>
        )}
      </LocalizedForm>
      <div inert={pending} aria-busy={pending || undefined}>
        {children}
      </div>
    </>
  );
}
