import { useState, type ReactElement } from 'react';
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { useFocusFirstInvalid } from '@endora-commerce/admin-kit/lib';

/**
 * `useFocusFirstInvalid` — after a refused submit the focus moves to the first
 * field marked `aria-invalid="true"` (WCAG 3.3.1, 4.1.3). One copy in the kit,
 * shared by every module form that used to carry its own.
 */

function Form(): ReactElement {
  const [invalid, setInvalid] = useState(false);
  const focus = useFocusFirstInvalid<HTMLFormElement>();
  return (
    <form
      ref={focus.containerRef}
      onSubmit={(event): void => {
        event.preventDefault();
        setInvalid(true);
        focus.refuse();
      }}
    >
      <input aria-label="valid" />
      <input aria-label="first" aria-invalid={invalid ? 'true' : undefined} />
      <input aria-label="second" aria-invalid={invalid ? 'true' : undefined} />
      <button type="submit">Save</button>
    </form>
  );
}

describe('useFocusFirstInvalid', () => {
  it('does not move the focus before a refusal', () => {
    render(<Form />);
    expect(document.activeElement).toBe(document.body);
  });

  it('moves the focus to the first field marked invalid after the refusing render', () => {
    render(<Form />);
    const submit = screen.getByRole('button', { name: 'Save' });
    submit.focus();
    fireEvent.click(submit);
    expect(document.activeElement).toBe(screen.getByLabelText('first'));
  });

  it('moves it again on each further refusal', () => {
    render(<Form />);
    const submit = screen.getByRole('button', { name: 'Save' });
    fireEvent.click(submit);
    submit.focus();
    fireEvent.click(submit);
    expect(document.activeElement).toBe(screen.getByLabelText('first'));
  });
});
