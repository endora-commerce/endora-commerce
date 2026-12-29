import type { ReactNode } from 'react';
import {
  createShoppingList,
  deleteShoppingList,
  listShoppingLists,
  setDefaultShoppingList,
} from '../../../lib/api/shopping-lists';
import { getSessionCookie } from '../../../lib/session';
import { getCommerceAbilitiesAction } from '../../../lib/actions/cart';
import { DeleteShoppingListButton } from '../../../components/shopping-lists/DeleteShoppingListButton';
import type { Metadata } from 'next';
import { localeRedirect } from '../../../lib/i18n/navigation';
import { SHOPPING_LIST_ERRORS } from '../../../lib/account/shopping-list-errors';
import { LocalizedLink } from '../../../lib/i18n/localized-link';
import { getServerContext } from '../../../lib/server-context';
import { tForLocale } from '../../../lib/i18n/messages';
import { shoppingListDisplayName } from '../../../lib/shopping-list-name';
import { TableScroll } from '../../../components/TableScroll';
import { formatDayAndTime } from '../../../lib/i18n/moment';
import { pageTitle } from '../../../lib/seo/page-title';

/**
 * Not indexed (`specs/098-storefront-ssr-seo-a11y-suite/`, FR-010): an
 * authenticated or transactional surface, of no use to a crawler and not a
 * page a search result should ever land a buyer on.
 */
export async function generateMetadata(): Promise<Metadata> {
  return { title: await pageTitle('account.shoppingLists.heading'), robots: { index: false, follow: false } };
}

/**
 * Shopping lists list (T205). Shows every list owned by the current
 * customer with item counts; lets the buyer create new lists and
 * delete old ones.
 *
 * `specs/170-organization-roles/` (FR-047): creating, deleting and choosing the
 * default list need `shopping_lists.create`; reading does not. A member
 * without it reads the lists and is told why the controls are not there.
 */

export default async function ShoppingListsPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}): Promise<ReactNode> {
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login?next=/account/shopping-lists');
  const lists = await listShoppingLists(session);
  const params = await searchParams;
  const { editShoppingLists: canEdit } = await getCommerceAbilitiesAction();
  const { locale, timeZone } = await getServerContext();
  const t = tForLocale(locale);

  return (
    <>
      <h1>{t('account.shoppingLists.heading')}</h1>
      <p className="b2b-auth__hint">{t('account.shoppingLists.intro')}</p>
      {/* Issue #745 — `?error=` is a code; one this page does not know reads as its generic failure. */}
      {params.error ? <p className="b2b-auth__error">{t(SHOPPING_LIST_ERRORS.errorKey(params.error)!)}</p> : null}
      {!canEdit ? (
        <p className="b2b-auth__hint" role="note">
          {t('commerce.shoppingLists.readOnlyNote')}
        </p>
      ) : null}

      {canEdit ? (
        <form action={createAction} className="flex items-end gap-2">
          <div className="flex flex-1 flex-col gap-1">
            <label htmlFor="new-name" className="text-sm text-fg-soft">
              {t('account.shoppingLists.create.label')}
            </label>
            <input
              id="new-name"
              name="name"
              required
              maxLength={160}
              placeholder={t('account.shoppingLists.create.placeholder')}
              className="w-full rounded-md border border-line px-3 py-2 text-sm"
            />
          </div>
          <button type="submit" className="btn btn--primary">
            {t('account.shoppingLists.create.submit')}
          </button>
        </form>
      ) : null}

      {lists.length === 0 ? (
        <p className="muted">{t('account.shoppingLists.empty')}</p>
      ) : (
        <TableScroll label={t('account.shoppingLists.heading')}>
          <table className="b2b-account__table">
            <thead>
              <tr>
                {/* Issue #751 — the list's name; `account.common.name` is a person's. */}
                <th>{t('account.shoppingLists.col.name')}</th>
                <th>{t('account.common.items')}</th>
                <th>{t('account.shoppingLists.col.updated')}</th>
                <th>{t('account.shoppingLists.col.default')}</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {lists.map((l) => (
                <tr key={l.id}>
                  <td>
                    <LocalizedLink href={`/shopping-lists/${l.id}`} className="b2b-account__link">{shoppingListDisplayName(l, t)}</LocalizedLink>
                  </td>
                  <td>{l.items.length}</td>
                  <td>{formatDayAndTime(l.updatedAt, locale, timeZone)}</td>
                  <td>
                    {l.isDefault ? (
                      <span className="industria-status industria-status--paid">{t('account.shoppingLists.isDefault')}</span>
                    ) : !canEdit ? (
                      <span className="text-subtle">—</span>
                    ) : (
                      <form action={setDefaultAction} style={{ display: 'inline' }}>
                        <input type="hidden" name="id" value={l.id} />
                        <button type="submit" className="btn btn--outline btn--sm">
                          {t('account.shoppingLists.setDefault')}
                        </button>
                      </form>
                    )}
                  </td>
                  <td>
                    {l.isDefault || !canEdit ? (
                      // The default list can't be deleted — only cleared (from the
                      // list detail page). Keep it as the customer's permanent anchor.
                      <span className="text-subtle">—</span>
                    ) : (
                      <DeleteShoppingListButton
                        listId={l.id}
                        listName={shoppingListDisplayName(l, t)}
                        locale={locale}
                        deleteAction={deleteAction}
                      />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      )}
    </>
  );
}

async function createAction(formData: FormData): Promise<void> {
  'use server';
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login');
  const name = ((formData.get('name') as string) ?? '').trim();
  if (!name) {
    return await localeRedirect('/shopping-lists?error=NAME_REQUIRED');
  }
  let id: string;
  try {
    const created = await createShoppingList(session, name);
    id = created.id;
  } catch (err) {
    return await localeRedirect(`/shopping-lists?error=${SHOPPING_LIST_ERRORS.failureCode(err, 'CREATE_FAILED')}`);
  }
  return await localeRedirect(`/shopping-lists/${id}`);
}

async function deleteAction(formData: FormData): Promise<void> {
  'use server';
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login');
  const id = (formData.get('id') as string) ?? '';
  try {
    await deleteShoppingList(session, id);
  } catch (err) {
    return await localeRedirect(`/shopping-lists?error=${SHOPPING_LIST_ERRORS.failureCode(err, 'DELETE_FAILED')}`);
  }
  return await localeRedirect(`/shopping-lists`);
}

async function setDefaultAction(formData: FormData): Promise<void> {
  'use server';
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login');
  const id = (formData.get('id') as string) ?? '';
  try {
    await setDefaultShoppingList(session, id);
  } catch (err) {
    return await localeRedirect(`/shopping-lists?error=${SHOPPING_LIST_ERRORS.failureCode(err, 'SET_DEFAULT_FAILED')}`);
  }
  return await localeRedirect('/shopping-lists');
}
