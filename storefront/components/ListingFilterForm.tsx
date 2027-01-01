'use client';

import { useEffect, useRef, type ReactNode } from 'react';

/**
 * The listing's filter form: a plain `GET` form, so it works without JavaScript. With JavaScript an
 * empty field stays out of the address (issue #3047), where a browser would send `minPrice=&maxPrice=`.
 * The fields are left out of what is sent, not disabled, so they still work after *Back*.
 */
export function ListingFilterForm(props: { action: string; children: ReactNode }): ReactNode {
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const form = ref.current;
    if (form === null) return;
    const dropEmpty = ({ formData }: FormDataEvent): void => {
      for (const name of new Set(formData.keys())) {
        const values = formData.getAll(name);
        const kept = values.filter((value) => value !== '');
        if (kept.length === values.length) continue;
        formData.delete(name);
        for (const value of kept) formData.append(name, value);
      }
    };
    form.addEventListener('formdata', dropEmpty);
    return () => form.removeEventListener('formdata', dropEmpty);
  }, []);
  return (
    <form ref={ref} action={props.action} method="GET">
      {props.children}
    </form>
  );
}
