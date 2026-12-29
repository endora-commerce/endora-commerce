// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Issue #377 — with JavaScript a choice is sent at once, and what is bought waits for the answer. */

const replaced: string[] = [];
let answer: () => void;
const pending = new Set<(on: boolean) => void>();
vi.mock('next/navigation', () => ({
  usePathname: () => '/p/tee',
  useRouter: () => ({
    replace: (to: string, options: unknown) => {
      replaced.push(`${to} ${JSON.stringify(options)}`);
      for (const set of pending) set(true);
    },
  }),
}));
// The transition ends when the router has the new page; here, when `answer` is called.
vi.mock('react', async (original) => {
  const react = await original<typeof import('react')>();
  return {
    ...react,
    useTransition: () => {
      const [on, set] = react.useState(false);
      pending.add(set);
      answer = () => set(false);
      return [on, (run: () => void) => run()] as const;
    },
  };
});

const { VariantChoice } = await import('../../components/VariantChoice');

const options = (
  <>
    {['red', 'blue'].map((value) => (
      <input key={value} type="radio" name="opt.colour" value={value} />
    ))}
    <select name="opt.size" defaultValue="">
      <option value="">Choose</option>
      <option value="m">M</option>
    </select>
    <input type="hidden" name="was.colour" value="red" />
  </>
);
const variants = [{ sku: 'TEE/B M', fields: { 'opt.colour': 'blue', 'opt.size': 'm', 'opt.fit': 'slim' } }];
let root: Root;
let host: HTMLElement;
const render = async (chosen: Record<string, string>): Promise<void> => {
  await act(async () =>
    root.render(
      <VariantChoice productPath="/p/tee" options={options} chosen={chosen} variants={variants} submitLabel="Show selection">
        <button type="button">Add to cart</button>
      </VariantChoice>,
    ),
  );
};
const radio = (value: string): HTMLInputElement => host.querySelector(`input[value=${value}][type=radio]`)!;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  replaced.length = 0;
  pending.clear();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('VariantChoice', () => {
  it('sends a choice at once, without the empty fields, and stays where the page is scrolled to', async () => {
    await render({ 'opt.colour': 'red', 'opt.size': '' });
    expect(host.querySelector('button[type=submit]')).toBeNull();
    await act(async () => radio('blue').click());
    expect(replaced).toEqual(['/p/tee?opt.colour=blue&was.colour=red {"scroll":false}']);
  });

  it('goes to the address of the variant once the choice is complete, not through the redirect', async () => {
    await render({ 'opt.colour': 'red', 'opt.size': 'm', 'opt.fit': 'slim' });
    await act(async () => radio('blue').click());
    expect(replaced).toEqual(['/p/tee?variant=TEE%2FB%20M {"scroll":false}']);
  });

  it('lets nothing be bought until the page of the new choice is there', async () => {
    await render({ 'opt.colour': 'red', 'opt.size': '' });
    const buy = (): HTMLElement => host.querySelector('button[type=button]')!.parentElement!;
    expect(buy().hasAttribute('inert')).toBe(false);
    await act(async () => radio('blue').click());
    expect(buy().hasAttribute('inert')).toBe(true);
    await act(async () => answer());
    expect(buy().hasAttribute('inert')).toBe(false);
  });

  it('shows what the server holds as chosen: a choice taken back is not left checked', async () => {
    await render({ 'opt.colour': 'red', 'opt.size': '' });
    expect(radio('red').checked).toBe(true);
    await act(async () => radio('blue').click());
    await act(async () => answer());
    await render({ 'opt.colour': '', 'opt.size': 'm' });
    expect([radio('red').checked, radio('blue').checked]).toEqual([false, false]);
    expect(host.querySelector('select')!.value).toBe('m');
  });

  it('renders only what is bought for a product without options', async () => {
    await act(async () =>
      root.render(<VariantChoice productPath="/p/tee" options={null} chosen={{}} variants={[]} submitLabel="Show">x</VariantChoice>),
    );
    expect(host.innerHTML).toBe('x');
  });
});
