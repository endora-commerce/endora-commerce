import type { ReactNode } from 'react';
import { ERROR_CODES, type CheckoutExtensions } from '@endora-commerce/contracts';
import { CheckoutSectionBoundary } from '../../../components/checkout/CheckoutSectionBoundary';
import { StorefrontApiError } from '../../api/client';
import type { ModulePresenceSet } from '../../api/module-presence';
import { checkoutErrorsWith } from '../../commerce-errors';
import type { MessageKey, Translator } from '../../i18n/messages';
import { settledWithin } from '../../reviews/product-reviews-read';
import { sectionLocalName, sectionModule } from './compose';
import type { CheckoutSection, CheckoutSectionForm, CheckoutSectionScope } from './contract';

/**
 * The checkout's host of its sections (issue #2681): what `app/(commerce)/checkout/page.tsx` calls,
 * the same way for every section, so the page names none of them. The rules are the contract's
 * (`./contract.ts`).
 */

/** How long the page waits for one section's read, in the page's one `Promise.all`. */
export const SECTION_READ_WAIT_MS = 500;
/** How long the buyer waits for every section's `afterPlaced` together. */
export const SECTIONS_AFTER_PLACED_WAIT_MS = 3_000;

/** A section whose read answered, with what it answered. */
export interface LoadedCheckoutSection {
  readonly section: CheckoutSection;
  readonly loaded: unknown;
}

/** The sections whose module is present: a section of an absent module is not there at all. */
export function presentSections(sections: readonly CheckoutSection[], modules: ModulePresenceSet): readonly CheckoutSection[] {
  return sections.filter((section) => modules.isPresent(sectionModule(section)));
}

/**
 * Starts every present section's read at once and answers those that came back with something. One
 * that fails, or takes longer than {@link SECTION_READ_WAIT_MS}, is left out. Never rejects.
 */
export async function readCheckoutSections(
  sections: readonly CheckoutSection[],
  scope: CheckoutSectionScope,
): Promise<readonly LoadedCheckoutSection[]> {
  const present = presentSections(sections, scope.modules);
  const answers = await Promise.all(
    present.map((section) => settledWithin<unknown>(SECTION_READ_WAIT_MS, startRead(section, scope), null)),
  );
  return present.flatMap((section, index) => {
    const loaded = answers[index];
    return loaded === null || loaded === undefined ? [] : [{ section, loaded }];
  });
}

function startRead(section: CheckoutSection, scope: CheckoutSectionScope): Promise<unknown> {
  try {
    return section.load(scope);
  } catch {
    return Promise.resolve(null);
  }
}

/**
 * The mount point: every loaded section in order, each behind its own boundary. A buyer-only section
 * is left out unless the page knows the customer is acting for themselves.
 */
export function CheckoutSectionsMount({
  sections,
  buyer,
  t,
  locale,
}: {
  sections: readonly LoadedCheckoutSection[];
  /** The signed-in customer acting for themselves: the account was read, and nobody impersonates. */
  buyer: boolean;
  t: Translator;
  locale: string;
}): ReactNode {
  return sections.map(({ section, loaded }) => {
    if (section.buyerOnly === true && !buyer) return null;
    let node: ReactNode;
    try {
      node = section.render(loaded, { t, locale });
    } catch (error) {
      console.warn('[checkout] a checkout section did not render', { section: section.id, code: codeOf(error) });
      return null;
    }
    return <CheckoutSectionBoundary key={section.id}>{node}</CheckoutSectionBoundary>;
  });
}

/** The submitted form as one section sees it: its own declared fields only. */
function sectionForm(section: CheckoutSection, formData: FormData): CheckoutSectionForm {
  const own = new Set(section.fields);
  return {
    get: (name) => {
      if (!own.has(name)) return null;
      const value = formData.get(name);
      return typeof value === 'string' ? value : null;
    },
    getAll: (name) =>
      own.has(name) ? formData.getAll(name).filter((value): value is string => typeof value === 'string') : [],
  };
}

/**
 * What the sections hand `order.place`: `extensions[<moduleId>][<localName>]` for each section that
 * answers a value. `undefined` when none does, so the body is the one a checkout without sections
 * sends. Pass the present sections only.
 */
export function sectionExtensions(sections: readonly CheckoutSection[], formData: FormData): CheckoutExtensions | undefined {
  const extensions: Record<string, Record<string, unknown>> = {};
  for (const section of sections) {
    if (section.extension === undefined) continue;
    let value: unknown;
    try {
      value = section.extension(sectionForm(section, formData));
    } catch (error) {
      console.warn('[checkout] a checkout section did not hand its input', { section: section.id, code: codeOf(error) });
      continue;
    }
    if (value === undefined) continue;
    const slice = (extensions[sectionModule(section)] ??= {});
    slice[sectionLocalName(section)] = value;
  }
  return Object.keys(extensions).length > 0 ? extensions : undefined;
}

/**
 * Places the order with the sections' input. When the backend answers that no present module takes
 * a key (`422 COMMAND_EXTENSION_UNCLAIMED`, before anything was written) — presence can be stale, or
 * unread and taken as present — it places the same order **once** more without exactly the keys the
 * answer names, and logs the code only. The second attempt is the body of the first less those keys:
 * an idempotency key, where one is sent, goes unchanged. A refusal of the second attempt is the
 * buyer's, as any other. An optional section never blocks an order.
 *
 * `dropped` names the modules whose input was left out, so their `afterPlaced` does not run.
 */
export async function placeWithSectionInputs<TBody extends object, TOrder>(
  place: (body: TBody & { extensions?: CheckoutExtensions }) => Promise<TOrder>,
  payload: TBody,
  extensions: CheckoutExtensions | undefined,
): Promise<{ order: TOrder; dropped: ReadonlySet<string> }> {
  if (extensions === undefined) return { order: await place(payload), dropped: new Set() };
  try {
    return { order: await place({ ...payload, extensions }), dropped: new Set() };
  } catch (error) {
    const dropped = unclaimedKeys(error, extensions);
    if (dropped.size === 0) throw error;
    console.warn('[checkout] a module did not take its checkout section’s input; the order is placed without it', {
      code: ERROR_CODES.COMMAND_EXTENSION_UNCLAIMED,
    });
    const rest = Object.fromEntries(Object.entries(extensions).filter(([key]) => !dropped.has(key)));
    const order = await place(Object.keys(rest).length > 0 ? { ...payload, extensions: rest } : payload);
    return { order, dropped };
  }
}

/** The keys this placement sent that the refusal names as unclaimed (`details[].path` = `extensions.<key>`). */
function unclaimedKeys(error: unknown, extensions: CheckoutExtensions): ReadonlySet<string> {
  const keys = new Set<string>();
  if (!(error instanceof StorefrontApiError) || error.code !== ERROR_CODES.COMMAND_EXTENSION_UNCLAIMED) return keys;
  if (!Array.isArray(error.details)) return keys;
  for (const detail of error.details as unknown[]) {
    const path = (detail as { path?: unknown } | null)?.path;
    if (typeof path !== 'string' || !path.startsWith('extensions.')) continue;
    const key = path.slice('extensions.'.length);
    if (Object.prototype.hasOwnProperty.call(extensions, key)) keys.add(key);
  }
  return keys;
}

/**
 * Every section's `afterPlaced`, together, for {@link SECTIONS_AFTER_PLACED_WAIT_MS} at most — not
 * that long each. Never rejects: a failure, and a section still running when the time is up, are
 * logged by their code only. Pass the present sections whose input was not dropped.
 */
export async function runAfterPlaced(
  sections: readonly CheckoutSection[],
  formData: FormData,
  orderId: string,
  scope: CheckoutSectionScope,
): Promise<void> {
  const running = sections.filter((section) => section.afterPlaced !== undefined);
  if (running.length === 0) return;
  const settled = new Set<string>();
  const all = Promise.all(
    running.map(async (section) => {
      try {
        await section.afterPlaced!(sectionForm(section, formData), orderId, scope);
      } catch (error) {
        console.warn('[checkout] a checkout section’s work after the order failed', { section: section.id, orderId, code: codeOf(error) });
      } finally {
        settled.add(section.id);
      }
    }),
  );
  await settledWithin(SECTIONS_AFTER_PLACED_WAIT_MS, all.then(() => undefined), undefined);
  for (const section of running) {
    if (!settled.has(section.id)) {
      console.warn('[checkout] a checkout section’s work after the order did not finish in time', {
        section: section.id,
        orderId,
        code: 'TIMEOUT',
      });
    }
  }
}

/**
 * The placement's refusal vocabulary with the given sections' own codes: a code no section of
 * `sections` names reads as the generic placement failure. The core's own wording wins.
 */
export function placementErrors(sections: readonly CheckoutSection[]): ReturnType<typeof checkoutErrorsWith> {
  const refusals: Record<string, MessageKey> = {};
  for (const section of sections) Object.assign(refusals, section.refusals ?? {});
  return checkoutErrorsWith(refusals);
}

/** A failure's code, never its message: a message can carry what the buyer entered. */
function codeOf(error: unknown): string {
  return error instanceof StorefrontApiError ? error.code : 'FAILED';
}
