'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';

/**
 * Issue #3642 — what checkout kept for one delivery method after a refused order (a pickup point,
 * a carrier's adapter data), shown and submitted only while that method is the selected one.
 *
 * The server renders it for the method it restored, so it is there without JavaScript; placement
 * ignores kept fields sent with another method anyway. With JavaScript, switching the method
 * removes it, line and fields, and switching back restores it.
 */
export function KeptDeliveryChoice({ methodId, children }: { methodId: string; children: ReactNode }): ReactNode {
  const anchor = useRef<HTMLSpanElement>(null);
  const [selected, setSelected] = useState(true);

  useEffect(() => {
    const form = anchor.current?.closest('form');
    if (!form) return undefined;
    const check = (): void => {
      setSelected(new FormData(form).get('deliveryMethodId') === methodId);
    };
    check();
    form.addEventListener('change', check);
    return () => form.removeEventListener('change', check);
  }, [methodId]);

  return (
    <>
      <span ref={anchor} hidden />
      {selected ? (
        <p role="status" className="b2b-auth__hint">
          {children}
        </p>
      ) : null}
    </>
  );
}
