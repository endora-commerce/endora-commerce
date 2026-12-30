import { useState, type ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  RuleBuilder,
  type RuleBuilderProps,
  type StructuralRule,
  type StructuralRuleCondition,
} from '@endora-commerce/admin-kit/components';
import { renderWithI18n } from '../helpers/render-with-i18n';
import { shippedCoreBundle } from '../helpers/core-bundle';

/**
 * Issue #3808 — a typed value is read as it was written. The builder is mounted as a page mounts it,
 * with the rule in the parent's state, and typed into one key at a time: the fault these cases pin
 * was the field rewriting itself between two keys.
 */
type Props = Omit<RuleBuilderProps<StructuralRule>, 'value' | 'onChange'>;

function mount(initial: StructuralRule, props: Props = {}, language: 'en' | 'pl' = 'en'): { rule: () => StructuralRule; values: () => unknown } {
  let current = initial;
  function Host(): ReactElement {
    const [rule, setRule] = useState(initial);
    return (
      <>
        <RuleBuilder<StructuralRule>
          value={rule}
          onChange={(next) => {
            current = next;
            setRule(next);
          }}
          {...props}
        />
        <button type="button">elsewhere</button>
      </>
    );
  }
  renderWithI18n(<Host />, shippedCoreBundle(language), { language });
  return { rule: () => current, values: () => (current as StructuralRuleCondition).values };
}

const condition = (key: string, op: string, values: StructuralRuleCondition['values'] = []): StructuralRuleCondition => ({
  kind: 'condition',
  field: { kind: 'builtin', key },
  op,
  values,
});
const attribute = (op: string, values: StructuralRuleCondition['values'] = []): StructuralRuleCondition => ({
  kind: 'condition',
  field: { kind: 'attribute', attributeKey: 'length' },
  op,
  values,
});
const LENGTH = { attributeFields: [{ attributeKey: 'length', label: 'Length', kind: 'number' as const }] };

async function type(name: string, text: string): Promise<void> {
  const field = screen.getByRole('textbox', { name });
  await userEvent.clear(field);
  await userEvent.type(field, text);
  await userEvent.tab();
}
async function paste(name: string, text: string): Promise<void> {
  const field = screen.getByRole('textbox', { name });
  await userEvent.clear(field);
  await userEvent.click(field);
  await userEvent.paste(text);
  await userEvent.tab();
}

describe('RuleBuilder: a typed value', () => {
  for (const [how, enter] of [['typed key by key', type], ['pasted', paste]] as const) {
    describe(how, () => {
      it.each([
        ['500,50', 500.5, 'from 500.50'],
        ['500.50', 500.5, 'from 500.50'],
        ['0,5', 0.5, 'from 0.50'],
        ['1 500,50', 1500.5, 'from 1,500.50'],
        ['500', 500, 'from 500'],
      ])('%s is one number', async (text, value, read) => {
        const host = mount(condition('cartTotal', 'gte', [0]));
        await enter('Value', text);
        expect(host.values()).toEqual([value]);
        expect(screen.getByRole('textbox', { name: 'Value' })).toHaveProperty('value', text);
        expect(screen.getByRole('status').textContent).toBe(`Read as: ${read}`);
      });

      it('keeps every postal code of a list, and a space inside a value', async () => {
        const host = mount(condition('deliveryCountry', 'in'));
        await enter('Value', '00-001, 00-002; SW1A 1AA');
        expect(host.values()).toEqual(['00-001', '00-002', 'SW1A 1AA']);
        expect(screen.getByRole('status').textContent).toBe('Read as 3 values: 00-001; 00-002; SW1A 1AA');
      });

      it('takes two numbers for between, each in its own field', async () => {
        const host = mount(condition('cartTotal', 'between'));
        await enter('From', '10,5');
        await enter('To', '20');
        expect(host.values()).toEqual([10.5, 20]);
        expect(screen.getByRole('status').textContent).toBe('Read as: between 10.50 – 20');
      });
    });
  }

  it('says the number in the operator’s language', async () => {
    mount(condition('cartTotal', 'gte', [0]), {}, 'pl');
    await type('Wartość', '1500.5');
    expect(screen.getByRole('status').textContent?.replace(/\s/g, ' ')).toBe('Odczytano: od 1500,50');
  });

  it('reads nothing while the field has the focus, and reads it on Enter', async () => {
    const host = mount(condition('cartTotal', 'gte', [0]));
    const field = screen.getByRole('textbox', { name: 'Value' });
    await userEvent.clear(field);
    await userEvent.type(field, '500,5');
    expect(host.values()).toEqual([0]);
    await userEvent.type(field, '0{Enter}');
    expect(host.values()).toEqual([500.5]);
  });

  it('refuses text that is no number at the field and stores nothing in its place', async () => {
    const onInvalidChange = vi.fn();
    const host = mount(condition('cartTotal', 'gte', [100]), { onInvalidChange });
    await type('Value', '1.500,50');
    const field = screen.getByRole('textbox', { name: 'Value' });
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(field.getAttribute('aria-describedby')!)?.textContent).toBe(
      '“1.500,50” is not a number. Write a number, such as 500.50.',
    );
    // As typed, so that the server refuses a caller that saves anyway.
    expect(host.values()).toEqual(['1.500,50']);
    expect(onInvalidChange).toHaveBeenLastCalledWith(true);
    await type('Value', '1500,50');
    expect(onInvalidChange).toHaveBeenLastCalledWith(false);
  });

  it('asks which was meant when a list of numbers holds a bare comma', async () => {
    const host = mount(attribute('in'), LENGTH);
    await type('Value', '10,5');
    expect(screen.getByRole('status').textContent).toBe(
      '“10,5” can be one number or two. Write 10.5 for one number, or 10; 5 for two.',
    );
    await type('Value', '10,5; 20');
    expect(host.values()).toEqual(['10.5', '20']);
  });

  it('does not split a list of texts at a bare comma, and says how to', async () => {
    const host = mount(condition('deliveryCountry', 'in'));
    await type('Value', 'PL,DE');
    expect(host.values()).toEqual(['PL,DE']);
    expect(screen.getByRole('status').textContent).toBe(
      'Read as: is one of PL,DE. Separate several values with a semicolon.',
    );
  });

  it('splits a pasted column', async () => {
    const host = mount(condition('deliveryCountry', 'in'));
    await paste('Value', 'PL\nDE\r\nFR\n');
    expect(host.values()).toEqual(['PL', 'DE', 'FR']);
  });

  it('refuses half a range and a range that runs backwards', async () => {
    mount(condition('cartTotal', 'between'));
    await type('From', '20');
    expect(screen.getByRole('status').textContent).toBe('Fill in both values.');
    await type('To', '10');
    expect(screen.getByRole('status').textContent).toBe('The first value must not be greater than the second.');
  });

  it('shows no value field for an operator that takes none', () => {
    mount(condition('brand', 'isSet'), { builtinFields: [{ key: 'brand', kind: 'string', ops: ['eq', 'isSet'], label: 'Brand' }] });
    expect(screen.queryByRole('textbox')).toBeNull();
  });
});

describe('RuleBuilder: a stored condition with more values than its operator reads', () => {
  it('says what counts and what was probably meant, and waits for a decision', async () => {
    const onInvalidChange = vi.fn();
    const host = mount(condition('cartTotal', 'gte', [500, 50]), { onInvalidChange });
    expect(
      screen.getByText(
        'This condition holds 2 values: 500; 50. Only the first counts: 500. Probably meant: 500.50. Choose one before you save.',
      ),
    ).toBeTruthy();
    expect(onInvalidChange).toHaveBeenLastCalledWith(true);
    // Passing through the field decides nothing.
    await userEvent.click(screen.getByRole('textbox', { name: 'Value' }));
    await userEvent.tab();
    expect(host.values()).toEqual([500, 50]);
    await userEvent.click(screen.getByRole('button', { name: 'Use 500.50' }));
    expect(host.values()).toEqual([500.5]);
    expect(onInvalidChange).toHaveBeenLastCalledWith(false);
  });

  it('can keep what counts today', async () => {
    const host = mount(condition('cartTotal', 'lte', [500, 50]));
    await userEvent.click(screen.getByRole('button', { name: 'Keep 500' }));
    expect(host.values()).toEqual([500]);
  });

  it('puts a split range together again', async () => {
    const host = mount(condition('cartTotal', 'between', [10, 5, 20, 5]));
    await userEvent.click(screen.getByRole('button', { name: 'Use 10.50 – 20.50' }));
    expect(host.values()).toEqual([10.5, 20.5]);
  });

  it('proposes nothing it cannot tell', () => {
    mount(condition('cartTotal', 'between', [10, 5, 20]));
    expect(screen.queryByRole('button', { name: /^Use/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Keep 10 – 5' })).toBeTruthy();
  });

  it('leaves "is" with several texts as it is where the rule reads them all', () => {
    const onInvalidChange = vi.fn();
    mount(condition('deliveryCountry', 'eq', ['PL', 'DE']), { onInvalidChange });
    expect(screen.getByRole('textbox', { name: 'Value' })).toHaveProperty('value', 'PL; DE');
    expect(onInvalidChange).not.toHaveBeenCalled();
  });

  it('offers one choice where the caller reads one', async () => {
    const host = mount(condition('status', 'eq', ['active', 'inactive']), {
      builtinFields: [{ key: 'status', kind: 'string', ops: ['eq', 'in'], label: 'Status' }],
      fieldOptions: { status: [{ value: 'active', label: 'Active' }, { value: 'inactive', label: 'Inactive' }] },
      singleValueOps: ['eq'],
    });
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Value' }), 'inactive');
    expect(host.values()).toEqual(['inactive']);
  });

  it('keeps only what the next operator reads when the operator changes', async () => {
    const host = mount(condition('cartTotal', 'between', [10, 20]));
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Operator' }), 'gte');
    expect(host.rule()).toMatchObject({ op: 'gte', values: [10] });
  });
});

describe('RuleBuilder: leaving a field', () => {
  it('says nothing new while the mouse button is down, so that the pressed button stays where it is', async () => {
    const { values } = mount(condition('cartTotal', 'gte'));
    const user = userEvent.setup();
    const field = screen.getByRole('textbox', { name: 'Value' });
    const other = screen.getByRole('button', { name: 'elsewhere' });
    await user.click(field);
    await user.keyboard('500,50');
    const before = document.getElementById(field.getAttribute('aria-describedby')!)!.outerHTML;

    await user.pointer({ keys: '[MouseLeft>]', target: other });
    expect(field).not.toHaveFocus();
    expect(values()).toEqual([500.5]);
    expect(document.getElementById(field.getAttribute('aria-describedby')!)!.outerHTML).toBe(before);

    await user.pointer({ keys: '[/MouseLeft]', target: other });
    expect(await screen.findByText('Read as: from 500.50')).toBeInTheDocument();
  });

  it('asks for the amount when the field is left empty', async () => {
    const onInvalidChange = vi.fn();
    mount(condition('cartTotal', 'gte', [100]), { onInvalidChange });
    await userEvent.clear(screen.getByRole('textbox', { name: 'Value' }));
    expect(onInvalidChange).not.toHaveBeenLastCalledWith(true);
    await userEvent.tab();
    expect(screen.getByText('Enter a number, such as 500.50.')).toBeInTheDocument();
    expect(onInvalidChange).toHaveBeenLastCalledWith(true);
  });

  it('leaves a condition just added unmarked until the field was left', async () => {
    const onInvalidChange = vi.fn();
    mount(attribute('gte'), { ...LENGTH, onInvalidChange });
    const field = screen.getByRole('textbox', { name: 'Value' });
    expect(onInvalidChange).toHaveBeenLastCalledWith(true);
    expect(field).not.toHaveAttribute('aria-invalid');
    expect(screen.queryByText(/Enter a number/)).toBeNull();
    await userEvent.click(field);
    await userEvent.tab();
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('Enter a number, such as 500.50.')).toBeInTheDocument();
  });
});
