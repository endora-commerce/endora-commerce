import type { ReactNode } from 'react';
import type { RequestContext } from '../../api/client';
import type { ModulePresenceSet } from '../../api/module-presence';
import type { MessageKey, Translator } from '../../i18n/messages';

/**
 * **The checkout section contract** (issue #2681) — what a module's part of the checkout page is,
 * written once per section and listed in `./index.ts` (this template's own) or in
 * `../local-sections.tsx` (the shop's own). It is template code: it runs on the server only, ships
 * in no package, and changes through the upgrade notes.
 *
 * One section belongs to one module, named by the first segment of its `id`. The host
 * (`./host.tsx`) does the rest, the same way for every section:
 *
 *  - **Off is absent.** While the module is not present the section gets no read, no markup, no
 *    `extensions` key and no `afterPlaced` (Principle XVII). When presence cannot be read the
 *    storefront's degrade-open rule applies, and the section's own read decides.
 *  - **A read is bounded.** Every `load` runs in the page's one `Promise.all`, and one that fails or
 *    takes longer than half a second is `null`: the section renders nothing.
 *  - **A failure costs the section only.** A `render` that throws renders nothing.
 *  - **One mount point**, between the customer note and the order review, ordered by `order` and
 *    then by `id`.
 *
 * **The storefront decides nothing.** A section shapes what the buyer entered into its module's
 * slice of `extensions` on `POST /api/v1/orders`; only the module's own `order.place` hook can refuse
 * the order, with a code of its own. A section the shop must not lose enforces itself through that
 * hook: a module that is absent enforces nothing. What a section's fields held is not kept after a
 * refused placement — the buyer enters it again.
 */

/** Everything a section's server code may use of the request. */
export interface CheckoutSectionScope {
  readonly session: string;
  readonly ctx: RequestContext;
  readonly modules: ModulePresenceSet;
  readonly locale: string;
}

/** What `render` is handed besides its loaded value. */
export interface CheckoutSectionEnvironment {
  readonly t: Translator;
  readonly locale: string;
}

/**
 * The submitted checkout form as a section sees it: **its own declared `fields` only**. Any other
 * name reads as absent. Files read as absent too.
 */
export interface CheckoutSectionForm {
  get(name: string): string | null;
  getAll(name: string): string[];
}

/**
 * One section. `T` is what `load` answers and `render` draws; `null` from `load` means nothing to
 * show.
 */
export interface CheckoutSection<T = unknown> {
  /**
   * `<moduleId>.<localName>`: the module that owns it — whose presence gates it and whose
   * `order.place` hook receives its input — and its name within that module, which is also the key
   * of its value in the module's slice of `extensions`. Unique across every section.
   */
  readonly id: string;
  /** Its place at the mount point: lower first, then by `id`. Shared by template and shop sections. */
  readonly order: number;
  /**
   * The form field names it renders and reads, every one of them its own: no core checkout field
   * and no other section's. The only names `extension` and `afterPlaced` can read.
   */
  readonly fields: readonly string[];
  /**
   * Shown to the signed-in customer acting for themselves only: not when the account cannot be read,
   * nor to an administrator acting for the customer. It decides what is shown; what the backend
   * takes is still its own to decide.
   */
  readonly buyerOnly?: boolean;
  /** What the section needs to render, or `null` for nothing. Bounded and gated by the host. */
  load(scope: CheckoutSectionScope): Promise<T | null>;
  /** The section's markup: server-rendered, inside the checkout form. */
  render(loaded: T, env: CheckoutSectionEnvironment): ReactNode;
  /**
   * The value handed to `order.place` as `extensions[<moduleId>][<localName>]`, or `undefined` to
   * hand nothing. Every section's values together are at most 16 KiB as JSON
   * (`CHECKOUT_EXTENSIONS_MAX_BYTES`). The module's hook parses it and trusts nothing in it.
   */
  extension?(form: CheckoutSectionForm): unknown;
  /**
   * Work after the order exists, before the buyer is sent on (the confirmation, or a payment
   * gateway). It cannot refuse: every section's `afterPlaced` together is waited for three seconds
   * at most, and a failure is logged by its code only. The order stands either way.
   */
  afterPlaced?(form: CheckoutSectionForm, orderId: string, scope: CheckoutSectionScope): Promise<void>;
  /**
   * The wording of the refusal codes the module's hook answers a placement with, as storefront
   * message keys. A code no present section names reads as the generic placement failure.
   */
  readonly refusals?: Readonly<Record<string, MessageKey>>;
}

/**
 * Declares a section with its own `T` checked between `load` and `render`, and answers it as a
 * member of the lists the host composes.
 */
export function defineCheckoutSection<T>(section: CheckoutSection<T>): CheckoutSection {
  return {
    ...section,
    load: (scope) => section.load(scope),
    render: (loaded, env) => section.render(loaded as T, env),
  };
}
