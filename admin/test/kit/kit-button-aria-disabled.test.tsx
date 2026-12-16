import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Button } from '@endora-commerce/admin-kit/ui';

/**
 * `specs/202-product-visibility-rules/` FR-102 — an `aria-disabled` button looks unavailable
 * from the kit's own variants, so a page does not repeat the classes, and it stays focusable.
 * `disabled` is unchanged.
 */
describe('Button — aria-disabled', () => {
  it('carries the unavailable look from its variants and stays focusable', () => {
    render(
      <Button type="button" aria-disabled="true">
        New
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'New' });
    expect(button.className).toContain('aria-disabled:opacity-50');
    expect(button.className).toContain('aria-disabled:cursor-not-allowed');
    button.focus();
    expect(document.activeElement).toBe(button);
  });

  it('keeps the disabled look for disabled, as before', () => {
    render(
      <Button type="button" disabled>
        Old
      </Button>,
    );
    expect(screen.getByRole('button', { name: 'Old' }).className).toContain('disabled:opacity-50');
  });
});
