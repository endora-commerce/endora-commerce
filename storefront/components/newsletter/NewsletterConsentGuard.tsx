'use client';

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

/**
 * `specs/196-newsletter-consents/` US6-2, FR-019 — the registration form's browser-side check of its
 * newsletter consents. Registration never needs the newsletter: with no newsletter box ticked the
 * form goes through. With at least one ticked, every required one (`data-required="true"`) must be
 * ticked too, or the submission is stopped, each unticked required box is marked and the first is
 * focused. Without JavaScript the form still posts, the server refuses the subscription, and the
 * account page says no subscription was made.
 */
export function NewsletterConsentGuard({ message, name = 'newsletterConsents' }: { message: string; name?: string }): ReactNode {
  const ref = useRef<HTMLParagraphElement>(null);
  const id = useId();
  const [shown, setShown] = useState(false);

  useEffect(() => {
    const form = ref.current?.closest('form');
    if (!form) return undefined;
    const onSubmit = (event: Event): void => {
      const boxes = [...form.querySelectorAll<HTMLInputElement>(`input[type="checkbox"][name="${name}"]`)];
      for (const box of boxes) {
        if (box.getAttribute('aria-describedby') === id) {
          box.removeAttribute('aria-invalid');
          box.removeAttribute('aria-describedby');
        }
      }
      const unticked = boxes.some((box) => box.checked) ? boxes.filter((box) => box.dataset['required'] === 'true' && !box.checked) : [];
      setShown(unticked.length > 0);
      if (unticked.length === 0) return;
      event.preventDefault();
      for (const box of unticked) {
        box.setAttribute('aria-invalid', 'true');
        box.setAttribute('aria-describedby', id);
      }
      unticked[0]!.focus();
    };
    form.addEventListener('submit', onSubmit);
    return (): void => form.removeEventListener('submit', onSubmit);
  }, [id, name]);

  return (
    <p ref={ref} id={id} role="alert" className="b2b-auth__error" hidden={!shown}>
      {shown ? message : null}
    </p>
  );
}
