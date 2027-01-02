import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PromotionRule } from '@endora-commerce/contracts';
import {
  RuleBuilder,
  type RuleBuilderBuiltinField,
  type StructuralRule,
} from '@endora-commerce/admin-kit/components';
import { renderWithI18n } from '../helpers/render-with-i18n';
import { shippedCoreBundle } from '../helpers/core-bundle';

// The component's own copy comes from the `core` bundle since issue #1433, so
// every case renders it under the bundle as it ships.
const render = (ui: ReactElement): ReturnType<typeof renderWithI18n> =>
  renderWithI18n(ui, shippedCoreBundle('en'));

describe('RuleBuilder', () => {
  it('converts the match-all node into a condition on "Add condition"', async () => {
    const onChange = vi.fn();
    render(<RuleBuilder value={{ kind: 'all' }} onChange={onChange} />);

    await userEvent.click(screen.getByRole('button', { name: /add condition/i }));

    expect(onChange).toHaveBeenCalledTimes(1);
    const next = onChange.mock.calls[0]![0] as PromotionRule;
    expect(next.kind).toBe('condition');
  });

  it('renders an existing condition with its field and operator', () => {
    const rule: PromotionRule = {
      kind: 'condition',
      field: { kind: 'builtin', key: 'cartTotal' },
      op: 'gte',
      values: [500],
    };
    render(<RuleBuilder value={rule} onChange={vi.fn()} />);
    // The value text input echoes the configured values.
    expect(screen.getByDisplayValue('500')).toBeTruthy();
  });

  /**
   * Feature 067 / T064 — the component became parametric over its built-in
   * field catalogue so the product feed criteria panel could reuse it instead
   * of the admin growing a third rule builder (Principle IX).
   *
   * Promotions is the incumbent caller and passes **no** `builtinFields`. These
   * cases pin that path: same catalogue, same seed condition, same copy. If a
   * future edit to the generalisation changes any of them, it changes a live
   * promotions screen, and that is what this block exists to catch.
   */
  describe('the default catalogue (promotions regression)', () => {
    it('offers exactly today’s cart-context fields, in today’s order', () => {
      render(<RuleBuilder value={{ kind: 'all' }} onChange={vi.fn()} />);
      const rule: PromotionRule = {
        kind: 'condition',
        field: { kind: 'builtin', key: 'cartTotal' },
        op: 'gte',
        values: [500],
      };
      const { container } = render(<RuleBuilder value={rule} onChange={vi.fn()} />);
      const options = [...container.querySelectorAll('optgroup option')].map((o) => o.textContent);
      expect(options).toEqual([
        'Cart total',
        'Payment method',
        'Delivery method',
        'Delivery country',
        'Delivery postal code',
        'Organization',
        'Customer group',
        'Category',
      ]);
      expect(container.querySelector('optgroup')?.getAttribute('label')).toBe(
        'Cart & relationship',
      );
    });

    it('still seeds `cartTotal >= 0`, and says everything matches rather than "all carts"', async () => {
      // "Matches all carts." was promotion copy shown on every rule editor
      // (product feeds, forms); the kit's default says what an empty rule means
      // anywhere (issue #1433, SHELL-07).
      const onChange = vi.fn();
      render(<RuleBuilder value={{ kind: 'all' }} onChange={onChange} />);
      expect(screen.getByText('No conditions: everything matches.')).toBeTruthy();

      await userEvent.click(screen.getByRole('button', { name: /add condition/i }));
      expect(onChange.mock.calls[0]![0]).toEqual({
        kind: 'condition',
        field: { kind: 'builtin', key: 'cartTotal' },
        op: 'gte',
        values: [0],
      });
    });

    it('still offers today’s operators for the seeded field', () => {
      const rule: PromotionRule = {
        kind: 'condition',
        field: { kind: 'builtin', key: 'cartTotal' },
        op: 'gte',
        values: [500],
      };
      const { container } = render(<RuleBuilder value={rule} onChange={vi.fn()} />);
      const selects = [...container.querySelectorAll('select')];
      const operators = [...selects[1]!.querySelectorAll('option')].map((o) => o.textContent);
      expect(operators).toEqual(['is', 'is not', 'more than', 'from', 'less than', 'up to', 'between']);
      expect([...selects[1]!.options].map((o) => o.value)).toEqual(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between']);
    });
  });

  describe('a caller-supplied catalogue', () => {
    const PRODUCT_FIELDS: RuleBuilderBuiltinField[] = [
      { key: 'category', kind: 'set', ops: ['in', 'notIn'], label: 'Category' },
      { key: 'price', kind: 'number', ops: ['gte', 'lte', 'between'], label: 'Price' },
    ];

    it('replaces the built-in fields and their labels', () => {
      const rule: StructuralRule = {
        kind: 'condition',
        field: { kind: 'builtin', key: 'price' },
        op: 'gte',
        values: [10],
      };
      const { container } = render(
        <RuleBuilder
          value={rule}
          onChange={vi.fn()}
          builtinFields={PRODUCT_FIELDS}
          labels={{ builtinGroup: 'Product', matchAll: 'Every product in this channel.' }}
        />,
      );
      const options = [...container.querySelectorAll('optgroup option')].map((o) => o.textContent);
      expect(options).toEqual(['Category', 'Price']);
      expect(container.querySelector('optgroup')?.getAttribute('label')).toBe('Product');
    });

    it('seeds the first supplied field rather than a cart field', async () => {
      const onChange = vi.fn();
      render(
        <RuleBuilder
          value={{ kind: 'all' }}
          onChange={onChange}
          builtinFields={PRODUCT_FIELDS}
          labels={{ matchAll: 'Every product in this channel.' }}
        />,
      );
      expect(screen.getByText('Every product in this channel.')).toBeTruthy();

      await userEvent.click(screen.getByRole('button', { name: /add condition/i }));
      expect(onChange.mock.calls[0]![0]).toEqual({
        kind: 'condition',
        field: { kind: 'builtin', key: 'category' },
        op: 'in',
        values: [],
      });
    });

    /**
     * The value picker used to be a raw `<select multiple>`: a fixed-height
     * scrolling box whose only way to pick a second option is ctrl-click — a
     * control most people have never been taught, with no search, no visible
     * selection summary and no way back once you mis-click. Categories and
     * product types are exactly the long lists that makes worst.
     *
     * It is now the admin's own `MultiSelect`, which every other filter surface
     * already uses (Principle IX): a trigger summarising the selection, a
     * checkbox panel, and a diacritic-insensitive search.
     */
    describe('the value picker for a field with a known option set', () => {
      const OPTIONS = {
        category: [
          { value: 'c1', label: 'Śruby' },
          { value: 'c2', label: 'Wiertła' },
          { value: 'c3', label: 'Rękawice' },
        ],
      };

      function renderPicker(values: string[], onChange = vi.fn()): typeof onChange {
        render(
          <RuleBuilder
            value={{
              kind: 'condition',
              field: { kind: 'builtin', key: 'category' },
              op: 'in',
              values,
            }}
            onChange={onChange}
            builtinFields={PRODUCT_FIELDS}
            fieldOptions={OPTIONS}
          />,
        );
        return onChange;
      }

      it('is not a native multi-select box any more', () => {
        const { container } = render(
          <RuleBuilder
            value={{
              kind: 'condition',
              field: { kind: 'builtin', key: 'category' },
              op: 'in',
              values: [],
            }}
            onChange={vi.fn()}
            builtinFields={PRODUCT_FIELDS}
            fieldOptions={OPTIONS}
          />,
        );
        expect(container.querySelector('select[multiple]')).toBeNull();
      });

      it('summarises the current selection on the trigger', () => {
        renderPicker(['c1', 'c2']);
        const trigger = screen.getByRole('button', { name: /value/i });
        expect(trigger.textContent).toContain('2');
      });

      it('adds a value by clicking it, keeping the ones already chosen', async () => {
        const onChange = renderPicker(['c1']);
        await userEvent.click(screen.getByRole('button', { name: /value/i }));
        await userEvent.click(await screen.findByText('Wiertła'));

        const next = onChange.mock.calls[0]![0] as StructuralRule;
        expect(next).toMatchObject({ values: ['c1', 'c2'] });
      });

      it('removes a value by clicking it again — no ctrl-click required', async () => {
        const onChange = renderPicker(['c1', 'c2']);
        await userEvent.click(screen.getByRole('button', { name: /value/i }));
        await userEvent.click(await screen.findByText('Śruby'));

        const next = onChange.mock.calls[0]![0] as StructuralRule;
        expect(next).toMatchObject({ values: ['c2'] });
      });

      it('filters the options, ignoring diacritics', async () => {
        renderPicker([]);
        await userEvent.click(screen.getByRole('button', { name: /value/i }));
        await userEvent.type(screen.getByRole('textbox', { name: /search/i }), 'reka');

        expect(await screen.findByText('Rękawice')).toBeTruthy();
        expect(screen.queryByText('Wiertła')).toBeNull();
      });
    });

    it('keeps a caller’s field kind when it is not in the catalogue at all', () => {
      // A rule saved before a field was removed must still render rather than
      // crash — the operator has to be able to see and fix it.
      const rule: StructuralRule = {
        kind: 'condition',
        field: { kind: 'attribute', attributeKey: 'colour' },
        op: 'eq',
        values: ['red'],
      };
      render(
        <RuleBuilder
          value={rule}
          onChange={vi.fn()}
          builtinFields={PRODUCT_FIELDS}
          attributeFields={[{ attributeKey: 'colour', label: 'Colour' }]}
        />,
      );
      expect(screen.getByDisplayValue('red')).toBeTruthy();
    });
  });

  /**
   * Issue #1433 (DS-16) and SHELL-07: every word the component draws itself
   * was an English literal, so a Polish operator editing a promotion, a feed's
   * criteria or a form condition read English, and the icon-only remove button
   * had no accessible name at all.
   */
  describe('its own copy, in the operator\'s language', () => {
    const group: StructuralRule = {
      kind: 'group',
      op: 'AND',
      children: [
        { kind: 'condition', field: { kind: 'builtin', key: 'cartTotal' }, op: 'gte', values: [1] },
        { kind: 'condition', field: { kind: 'builtin', key: 'cartTotal' }, op: 'lte', values: [9] },
      ],
    };

    it('renders the kit defaults from the Polish bundle', () => {
      const pl = shippedCoreBundle('pl');
      renderWithI18n(<RuleBuilder value={{ kind: 'all' }} onChange={vi.fn()} />, pl, { language: 'pl' });
      expect(screen.getByText(pl.core!['ruleBuilder.matchAll']!)).toBeTruthy();
      expect(screen.getByRole('button', { name: pl.core!['ruleBuilder.add.condition']! })).toBeTruthy();
      expect(screen.getByRole('button', { name: pl.core!['ruleBuilder.add.group']! })).toBeTruthy();
      expect(screen.queryByText(/add condition|add group|matches all carts/i)).toBeNull();
    });

    it('renders a group in Polish, with no English left in it', () => {
      const pl = shippedCoreBundle('pl');
      const { container } = renderWithI18n(<RuleBuilder value={group} onChange={vi.fn()} />, pl, {
        language: 'pl',
      });
      const english = /\b(ALL of|ANY of|the following conditions|Condition|Group|Cart & relationship|comma-separated)\b/;
      expect(container.textContent).not.toMatch(english);
      const optgroup = container.querySelector('optgroup')?.getAttribute('label');
      expect(optgroup).toBe(pl.core!['ruleBuilder.group.builtin']);
      const placeholders = [...container.querySelectorAll('input')].map((i) => i.placeholder);
      expect(placeholders).not.toContain('value(s), comma-separated');
    });

    it.each(['en', 'pl'] as const)('names every field and operator in %s, and keeps the stored keys', (language) => {
      const core = shippedCoreBundle(language).core!;
      const ops = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between', 'in', 'notIn', 'contains', 'startsWith', 'isSet', 'isNotSet'];
      const condition = (key: string, op: string): StructuralRule => ({
        kind: 'condition',
        field: { kind: 'builtin', key },
        op,
        values: [],
      });
      const { container } = renderWithI18n(
        <>
          <RuleBuilder<StructuralRule> value={condition('cartTotal', 'gte')} onChange={vi.fn()} />
          <RuleBuilder<StructuralRule>
            value={condition('brand', 'eq')}
            onChange={vi.fn()}
            builtinFields={[{ key: 'brand', kind: 'string', ops: [...ops, 'matches'], label: 'Brand' }]}
          />
        </>,
        { core },
        { language },
      );
      const selects = [...container.querySelectorAll('select')];
      for (const option of selects[0]!.options) {
        expect(option.text).toBe(core[`ruleBuilder.field.${option.value.replace('builtin:', '')}`]);
      }
      const operators = [...selects[3]!.options];
      expect(operators.map((option) => option.value)).toEqual([...ops, 'matches']);
      // An operator the builder does not know is shown as it is stored.
      expect(operators.map((option) => option.text)).toEqual([...ops.map((op) => core[`ruleBuilder.operator.${op}`]), 'matches']);
    });

    it('names every icon-only remove button', () => {
      render(<RuleBuilder value={group} onChange={vi.fn()} />);
      const removeFromGroup = screen.getAllByRole('button', { name: 'Remove from group' });
      expect(removeFromGroup).toHaveLength(2);
      expect(screen.getAllByRole('button', { name: 'Remove condition' })).toHaveLength(2);
      for (const button of screen.getAllByRole('button')) {
        expect(button.getAttribute('aria-label') ?? button.textContent?.trim()).toBeTruthy();
      }
    });

    it('names the field, operator and group selects', () => {
      render(<RuleBuilder value={group} onChange={vi.fn()} />);
      expect(screen.getByRole('combobox', { name: 'How conditions combine' })).toBeTruthy();
      expect(screen.getAllByRole('combobox', { name: 'Field' })).toHaveLength(2);
      expect(screen.getAllByRole('combobox', { name: 'Operator' })).toHaveLength(2);
    });

    it('still lets a caller override any of it', () => {
      render(
        <RuleBuilder
          value={group}
          onChange={vi.fn()}
          labels={{ removeCondition: 'Drop rule', groupAll: 'Every one of' }}
        />,
      );
      expect(screen.getAllByRole('button', { name: 'Drop rule' })).toHaveLength(2);
      const op = screen.getByRole('combobox', { name: 'How conditions combine' });
      expect(within(op).getByRole('option', { name: 'Every one of' })).toBeTruthy();
    });
  });
});

/**
 * Issue #1503 (UX audit SHELL-22, K3; the DS-03 rule, #1437) — the builder is a section of the
 * card it sits in, not a bordered box inside it. Its controls keep their own borders (they are
 * fields); a group's children are rows divided by a rule, not a fenced or ruled-off column.
 */
describe('RuleBuilder — a section of its host by default (issue #1503, SHELL-22)', () => {
  const GROUP: PromotionRule = {
    kind: 'group',
    op: 'AND',
    children: [
      { kind: 'condition', field: { kind: 'builtin', key: 'cartTotal' }, op: 'gte', values: [100] },
      { kind: 'condition', field: { kind: 'builtin', key: 'cartTotal' }, op: 'lte', values: [900] },
    ],
  };

  it('draws no outer border and no card, and has no heading of its own', () => {
    const { container } = render(<RuleBuilder value={GROUP} onChange={vi.fn()} />);
    const root = container.firstElementChild as HTMLElement;
    expect(root.className.split(/\s+/)).not.toContain('border');
    expect(container.querySelector('[data-slot="card"]')).toBeNull();
    expect(container.querySelector('h2, h3')).toBeNull();
  });

  it('wraps its add buttons, so that a phone keeps them inside the card (issue #3882)', () => {
    const wraps = (button: HTMLElement): boolean => button.parentElement!.classList.contains('flex-wrap');
    const empty = render(<RuleBuilder value={{ kind: 'all' }} onChange={vi.fn()} />);
    expect(empty.getAllByRole('button').every(wraps)).toBe(true);
    empty.unmount();
    render(<RuleBuilder value={GROUP} onChange={vi.fn()} />);
    expect(wraps(screen.getByRole('button', { name: 'Group' }))).toBe(true);
  });

  it('lists a group’s children as rows divided by a rule, with no left rule or box around them', () => {
    const { container } = render(<RuleBuilder value={GROUP} onChange={vi.fn()} />);
    const rows = container.querySelector('[data-slot="rule-group-children"]') as HTMLElement;
    expect(rows).not.toBeNull();
    const classes = rows.className.split(/\s+/);
    expect(classes).toContain('divide-y');
    expect(classes).not.toContain('border-l-2');
    expect(classes).not.toContain('border');
    // The controls inside keep their borders: they are fields.
    expect(within(rows).getAllByDisplayValue(/100|900/)).toHaveLength(2);
  });

  it('takes `chrome="card"` where it stands alone, titled by the kit or by the caller', () => {
    const kit = render(<RuleBuilder value={{ kind: 'all' }} onChange={vi.fn()} chrome="card" />);
    const card = kit.container.querySelector('[data-slot="card"]');
    expect(card).not.toBeNull();
    expect(within(card as HTMLElement).getByRole('heading', { level: 2, name: 'Conditions' })).toBeTruthy();
    kit.unmount();

    const own = render(
      <RuleBuilder value={{ kind: 'all' }} onChange={vi.fn()} chrome="card" title="Who qualifies" titleAs="h3" />,
    );
    expect(screen.getByRole('heading', { level: 3, name: 'Who qualifies' })).toBeTruthy();
    own.unmount();
  });

  it('names its card heading in Polish too', () => {
    renderWithI18n(<RuleBuilder value={{ kind: 'all' }} onChange={vi.fn()} chrome="card" />, shippedCoreBundle('pl'));
    expect(screen.getByRole('heading', { level: 2, name: 'Warunki' })).toBeTruthy();
  });

  it('is mounted without a frame by every host, each of which already places it in a card', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    for (const host of [
      'promotions/src/admin/pages/PromotionEditPage.tsx',
      'promotions/src/admin/pages/PromotionRulesPage.tsx',
      'product_feeds/src/admin/components/FeedCriteriaPanel.tsx',
    ]) {
      const source = readFileSync(resolve(process.cwd(), '../packages/modules', host), 'utf8');
      expect(source, host).toMatch(/<RuleBuilder[\s<]/);
      expect(source, host).not.toMatch(/<RuleBuilder[^>]*chrome="card"/);
    }
  });
});
