import { waitFor } from '@testing-library/react';

/**
 * Presses a control as soon as a render has put `ready` on the page, before React has run the
 * effects of that render: a person, or a screen reader's own command, can be that fast on a busy
 * page. `then` waits for what the press leads to.
 *
 * The render has to come from an answer (a request, a timer), not from a press: React runs the
 * effects of a press's own render at once.
 */
export async function pressOnCommit(options: {
  readonly ready: () => HTMLElement | null;
  /** What to press; `ready` itself when left out. */
  readonly press?: () => HTMLElement;
  /** Brings the render about; called once the page is watched. */
  readonly after?: () => unknown;
  readonly then: () => void;
}): Promise<void> {
  let pressed = false;
  const observer = new MutationObserver(() => {
    const found = options.ready();
    if (pressed || found === null) return;
    pressed = true;
    const control = options.press?.() ?? found;
    control.focus();
    control.click();
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
  });
  try {
    await options.after?.();
    await waitFor(() => {
      if (!pressed) throw new Error('the render the press waits for has not come');
    });
    await waitFor(options.then);
  } finally {
    observer.disconnect();
  }
}
