/**
 * An order status as a reader names it: the stable `code` and the operator's
 * per-language names (`order_statuses.name`, e.g. `{ en: 'New', pl: 'Nowy' }`),
 * plus the language-independent `defaultName` where the answer carries it.
 */
export interface OrderStatusNames {
  code: string;
  name: Record<string, string>;
  defaultName?: string | null;
}

/**
 * An order status's name in the reader's language (issue #1809).
 *
 * The names are operator content stored per language, so an answer carries all
 * of them and the reader picks one (`specs/conventions/module-i18n.md`, the
 * *operator content* kind). The ladder: the language, a regional entry of it
 * (`pl-PL`), the status's default name, English, any entry, and the code last —
 * so an empty, blank or missing entry never renders a blank badge. `status` absent
 * (a code no configured status has) answers `code`.
 *
 * Published here since issue #3976: `orders`' admin, the payment-method and
 * delivery-method forms and `projects` all name the same statuses, and each
 * had its own ladder.
 */
export function orderStatusName(status: OrderStatusNames | null | undefined, language: string, code?: string): string {
  if (!status) return code ?? '';
  const names = status.name ?? {};
  const shown = (value: string | null | undefined): string => (value && value.trim() !== '' ? value : '');
  const regional = Object.keys(names).find((key) => key.startsWith(`${language}-`));
  return (
    shown(names[language]) ||
    (regional ? shown(names[regional]) : '') ||
    shown(status.defaultName) ||
    shown(names['en']) ||
    shown(names['en-US']) ||
    Object.values(names).find((value) => shown(value) !== '') ||
    status.code
  );
}
