import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('@endora-commerce/admin-kit/i18n', () => ({ useTranslation: () => (key: string) => key }));
const { SecondaryTextField } = await import('../../../../packages/modules/invoices/src/admin/templates/SecondaryTextField');

afterEach(cleanup);

it('edits the text of the second language under its translated label (issue #2556)', () => {
  const onChange = vi.fn();
  render(<SecondaryTextField value={undefined} onChange={onChange} />);
  const field = screen.getByLabelText('template.textSecondary.label');
  expect((field as HTMLTextAreaElement).value).toBe('');
  fireEvent.change(field, { target: { value: 'Thank you' } });
  expect(onChange).toHaveBeenCalledWith('Thank you');
});
