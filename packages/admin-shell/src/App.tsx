import { Suspense, lazy, useEffect, useMemo, useState, type ComponentType, type ReactNode } from 'react';
import { supportedLanguageOf, type AdminModulePresenceResponse } from '@endora-commerce/contracts';
import { Navigate, Route, Routes, useSearchParams } from 'react-router-dom';
import { AppShell } from './components/AppShell.js';
import { LoginPage } from './components/LoginPage.js';
import { IdleLogout } from './components/IdleLogout.js';
import {
  readReturnTo,
  useAuth,
  ModulePresenceProvider,
  EffectiveFormsProvider,
  useModulePresence,
  useSurfaceVisibility,
  type GatedSurface,
  type PermissionRequirement,
} from '@endora-commerce/admin-kit/lib';
import {
  TranslationProvider,
  useTranslation,
  useTranslationContext,
  AppLanguageContext,
} from '@endora-commerce/admin-kit/i18n';
import { PREAUTH_LANGUAGE, appBootstrapCopy } from './i18n/preauth-login-copy.js';
import { adminBootLabel } from './i18n/admin-boot-copy.js';
import { AdminBootSkeleton } from './components/AdminBootSkeleton.js';
import { AdminActionsProvider } from './lib/admin-actions/AdminActionsProvider.js';
import { AdminContributionsProvider } from '@endora-commerce/admin-kit/zones';
import {
  AdminRegistryProvider,
  registryRoutes,
  type AdminRegistryEntry,
} from './lib/module-registry/index.js';
import type { Bundle, TranslationLanguage } from '@endora-commerce/admin-kit/i18n';
import { useDocumentLanguage } from './lib/use-document-language.js';
import { useReportNotFound } from './lib/not-found-context.js';
import { permissionLabel } from './lib/permission-label.js';
import { HomePage } from './modules/home/HomePage.js';
import { ModulesPage as PlatformModulesPage } from './modules/platform/ModulesPage.js';
import { ApiDescriptionPage } from './modules/platform/ApiDescriptionPage.js';
import { CommandHooksPage } from './modules/platform/CommandHooksPage.js';
import { PolicyPointsPage } from './modules/platform/PolicyPointsPage.js';
import { FormExtensionsPage } from './modules/platform/FormExtensionsPage.js';
import { ProfilePage } from './modules/profile/ProfilePage.js';

function NotFoundPage(): ReactNode {
  const t = useTranslation('core');
  useReportNotFound();
  return (
    <div className="rounded-md border border-amber-500/40 bg-amber-50 p-4 text-amber-900">
      {t('app.notFound')}
    </div>
  );
}

/**
 * A screen that exists and whose module is on, but which the operator's role may not open
 * (issue #3555). It names the permission the screen's route enforces, by the label the role
 * editor shows, so the operator knows what to ask for instead of looking for a typo in the
 * address; where any one of several codes opens it, it names each. Telling "hidden" from
 * "unknown" is fine for a signed-in operator: the names of screens are not secret from them.
 *
 * Like "not found", the screen is not shown, so the breadcrumb must not name it (issue #3214).
 */
function NoAccessPage({ requirement }: { requirement: PermissionRequirement }): ReactNode {
  const t = useTranslation('core');
  const { language, bundle, fallbackBundle } = useTranslationContext();
  useReportNotFound();
  const codes = typeof requirement === 'string' ? [requirement] : [...requirement];
  const labels = codes.map((code) => permissionLabel({ code, language, bundle, fallbackBundle }));
  return (
    <div role="alert" className="rounded-md border border-amber-500/40 bg-amber-50 p-4 text-amber-900">
      <p>
        {labels.length === 1
          ? t('app.noAccess.one', { permission: labels[0]! })
          : t('app.noAccess.anyOf', { permissions: labels.join(', ') })}
      </p>
      <p className="mt-1">{t('app.noAccess.ask')}</p>
    </div>
  );
}

/** A screen of the host itself, for a role that holds the code its sidebar row asks for. */
function HostScreen({ requiredPermission, children }: { requiredPermission: string; children: ReactNode }): ReactNode {
  const isVisible = useSurfaceVisibility();
  return isVisible({ module: null, requiredPermission }) ? children : <NoAccessPage requirement={requiredPermission} />;
}

/**
 * `/login` for an admin who is already signed in (issue #859) — a bookmark, or
 * a link in an e-mail. The sign-in screen is rendered only while
 * unauthenticated, so this address had no route here and showed
 * "Page not found". It leads to `?next=` when that is a path of this
 * application, read by `readReturnTo`'s rule, and to the dashboard otherwise.
 * Nothing else in the query is carried over, so `?error=` is never shown.
 */
function SignedInLoginRedirect(): ReactNode {
  const [params] = useSearchParams();
  return <Navigate to={readReturnTo(params, 'next') ?? '/'} replace />;
}

/**
 * One module-contributed route, gated and lazily loaded (feature 091, FR-011).
 *
 * **The gate is here and not in the module**, which is the whole reason a
 * contribution is a declaration rather than a component. `useSurfaceVisibility`
 * is the one predicate the sidebar, the palette and the dashboard already share
 * (issue #230 — three surfaces answering the visibility question three ways),
 * and it reads the server's effective enabled-set, so an operator switching a
 * module off withdraws its screens without a rebuild. A module that gated its
 * own screen would be a fourth answer, in a package, where nothing could see it
 * drift.
 *
 * A route of a module that is switched off or not installed renders the
 * admin's own not-found treatment, the same answer as any other unknown path:
 * a module that is off behaves as if never installed (principle XVII). A route
 * whose module is on but whose permission the role lacks says so instead, and
 * names the permission (issue #3555) — before, it read as "not found" too, and
 * the operator looked for a typo rather than asking for the permission.
 */
function ModuleRoute({
  module,
  requiredPermission,
  load,
}: {
  module: string;
  requiredPermission: PermissionRequirement | undefined;
  load: () => Promise<{ readonly default: unknown }>;
}): ReactNode {
  const isVisible = useSurfaceVisibility();
  // `lazy` is memoised per mounted route: calling it on every render would
  // build a new component type each time and remount the screen underneath the
  // operator, losing their form state.
  const Screen = useMemo(
    () => lazy(async () => ({ default: (await load()).default as ComponentType })),
    [load],
  );
  // `exactOptionalPropertyTypes` is on, so an absent requirement is an absent
  // property rather than an explicit `undefined` — the distinction the flag
  // exists for, and the reason this is a spread and not a field.
  const surface: GatedSurface = {
    module,
    ...(requiredPermission === undefined ? {} : { requiredPermission }),
  };
  if (!isVisible(surface)) {
    // Whether the screen would open with the permission: the module is on. Only then is the
    // permission the reason, and only then may the answer differ from an unknown address.
    const presentWithoutPermission = requiredPermission !== undefined && isVisible({ module });
    return presentWithoutPermission ? <NoAccessPage requirement={requiredPermission} /> : <NotFoundPage />;
  }
  return (
    <Suspense fallback={<ModuleScreenFallback />}>
      <Screen />
    </Suspense>
  );
}

/** The frame shown while a module's chunk is in flight. */
function ModuleScreenFallback(): ReactNode {
  const t = useTranslation('core');
  return <p className="text-sm text-muted-foreground">{t('app.moduleScreenLoading')}</p>;
}

/**
 * Holds the routes behind {@link AdminBootSkeleton} until the shell has what it
 * needs to render honestly (issues #1431, #1485): the operator's i18n bundle,
 * without which every label is a raw `scope.key`, and the first module-presence
 * projection, without which the fail-closed gate in {@link ModuleRoute} answers
 * every module route — and the sidebar every module entry — with "absent".
 *
 * Both conditions settle on failure as well as on success. A bundle endpoint
 * that errors opens the shell on raw keys and a presence request that errors
 * degrades open (see `ModulePresenceProvider`); either is diagnosable, and a
 * skeleton that never ends is not.
 *
 * It wraps `<Routes>` only, not the providers above it, so the bundle and presence
 * requests start on the same render rather than one after another; the palette's
 * actions follow the presence answer (issue #3787). It closes once and stays closed: a later language flip keeps the
 * previous bundle on screen (`TranslationProvider`'s `ready` never returns to
 * `false`), and a presence `refresh()` keeps the projection it already has.
 */
function BootGate({
  language,
  children,
}: {
  language: TranslationLanguage;
  children: ReactNode;
}): ReactNode {
  const { ready: translationsReady, shownLanguage } = useTranslationContext();
  const { isLoading, modules, error } = useModulePresence();
  // "Still on the first request": a refresh keeps the rows it already has, so
  // an empty projection that is loading without an error can only be the boot.
  const presenceBooting = isLoading && modules.length === 0 && error === null;
  const booting = !translationsReady || presenceBooting;
  // The language of what is on screen: the skeleton's one line exists in the
  // shipped languages only, and the panel's texts are those of the bundle that
  // landed — not yet the new language while a flip is still fetching.
  useDocumentLanguage(booting ? supportedLanguageOf(language) : (shownLanguage ?? language));
  if (booting) {
    return <AdminBootSkeleton label={adminBootLabel(language)} />;
  }
  return children;
}

export interface AppProps {
  /**
   * The generated contribution registry — every installed module's admin layer.
   *
   * It is a **prop** because the artefact is the admin project's and this file
   * is the shell package's (feature 110, T120): `admin/src/modules.generated.ts`
   * in this repository, `src/modules.generated.ts` in a client's instance, and
   * a package cannot name either. That is R3.2's consequence carried one layer
   * up — Vite is a static build, so the module set has to enter the bundle from
   * the project being built — and it is the same seam D-207 gives the backend,
   * where which modules compose is the instance's `dependencies` and how they
   * compose is the platform's.
   *
   * Required rather than defaulted: an `App` with no registry renders the
   * host's four routes and none of the modules', which is a blank product that
   * looks like a working one.
   */
  readonly contributions: readonly AdminRegistryEntry[];
  /**
   * The effective enabled-set, when the caller already has it.
   *
   * Forwarded verbatim to `ModulePresenceProvider`'s own `initial`, which has
   * carried the same prop since feature 073. It exists here because this
   * provider is mounted **inside** the auth gate below and deliberately so —
   * an anonymous visitor on the login page must not fetch
   * `/api/v1/admin/module-presence` — which leaves a caller rendering `<App/>`
   * with no way to reach it.
   *
   * The caller that needs it is a test asserting a route gate: feature 091's
   * P3 put `useSurfaceVisibility` and `useModulePresence` in one package, so
   * replacing either module leaves the predicate reading a provider nobody
   * mounted. Seeding the real provider is the repair, and it is the better
   * test — the gate under assertion is then the real one rather than a stub of
   * it.
   */
  readonly modulePresence?: AdminModulePresenceResponse;
  /**
   * The translation bundle, when the caller already has it.
   *
   * Forwarded to `TranslationProvider`'s `initialBundle` — and as the English
   * fallback, so a non-English session does not fetch one either — which skips
   * the boot fetch and opens {@link BootGate} on the first render. The seam
   * exists for the same reason as `modulePresence` above: the provider is
   * mounted inside the auth gate, so a caller rendering `<App/>` has no other
   * way to reach it. Since issues #1431 and #1485 that matters: without it the
   * first render is the boot skeleton, and a test asserting synchronously
   * against the shell — an off-state case above all, whose subject is an
   * absence — would assert against the skeleton and pass for the wrong reason.
   * `{}` is the bundle that resolves every key to its `scope.key` placeholder.
   */
  readonly translations?: Bundle;
}

export function App({ contributions, modulePresence, translations }: AppProps): ReactNode {
  const { status, me } = useAuth();
  // Feature 019 — admin-side language state. Seeded from the session
  // payload's `preferredLanguage`; falls back to English (FR-003).
  // Lives at App scope so changes to it (driven by ProfilePage's
  // language selector) re-render the whole authenticated tree.
  const initialLanguage: TranslationLanguage = me?.adminUser.preferredLanguage ?? 'en';
  const [language, setLanguage] = useState<TranslationLanguage>(initialLanguage);

  // `useState` reads `initialLanguage` only on first mount, when `me` is
  // still null (auth is loading) — so without this sync the language is
  // locked to 'en' even when the session payload that arrives next carries
  // `preferredLanguage: 'pl'`. Re-sync whenever `me.preferredLanguage`
  // flips, but only when the user hasn't already chosen a different one
  // via ProfilePage in this same session.
  const sessionLanguage = me?.adminUser.preferredLanguage ?? null;
  useEffect(() => {
    if (sessionLanguage && sessionLanguage !== language) {
      setLanguage(sessionLanguage);
    }
    // We intentionally depend only on sessionLanguage — re-running on every
    // `language` change would clobber the user's in-session override.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionLanguage]);

  // The screens before a session say their own language; the signed-in tree
  // answers for itself in `BootGate`.
  useDocumentLanguage(status === 'authenticated' ? null : PREAUTH_LANGUAGE);

  if (status === 'loading') {
    // The same frame the boot gate below holds, so the page does not change
    // shape between "checking the session" and "loading the bundle". The
    // operator's language is not known yet, hence the pre-auth English copy.
    return <AdminBootSkeleton label={appBootstrapCopy.loading} />;
  }
  if (status === 'unauthenticated') return <LoginPage />;
  return (
    <TranslationProvider
      language={language}
      {...(translations === undefined
        ? {}
        : { initialBundle: translations, initialFallbackBundle: translations })}
    >
      <AppLanguageContext.Provider value={{ language, setLanguage }}>
        <ModulePresenceProvider {...(modulePresence === undefined ? {} : { initial: modulePresence })}>
        {/* The zone renderer is the kit's (Z6) — a host screen becomes a
            package and `admin/src/lib/` is then unreachable to it — while the
            registry stays the application's, because it is module knowledge and
            `admin-kit-surface.md` R6 refuses that in the kit. This provider is
            the seam that carries the one into the other, and it is mounted
            **inside** the presence provider: `useAdminZone` filters on the
            effective enabled-set at enumeration, so the two are ordered. */}
        <AdminRegistryProvider entries={contributions}>
        <AdminContributionsProvider entries={contributions}>
        {/* Feature 193 — the effective forms every declared form lays out from, fetched once per
            session refresh beside presence (and only once a declared form mounts), so it sits
            inside the presence provider it follows (`specs/193-admin-form-extensions/` FR-024). */}
        <EffectiveFormsProvider>
        <AdminActionsProvider language={language}>
        {/* Auto sign-out after the configured inactivity window (default 60 min). */}
        <IdleLogout />
        {/* The session's language, not the state's: on the first signed-in
            render the state still holds the 'en' it was seeded with while the
            session was loading, and the effect above has not run yet. */}
        <BootGate language={sessionLanguage ?? language}>
        <Routes>
          <Route path="/login" element={<SignedInLoginRedirect />} />
          <Route element={<AppShell />}>
        <Route index element={<HomePage />} />
        {/* The eight `/catalog*` routes were declared here until feature 091's
            Phase 4 batch 15. `catalog` is a zone **host** six members over —
            `ProductEditor` mounts five of them, `ProductAttributesTab` a sixth
            `product.editor.field.after` and `CategoriesTree`
            `category.editor.after` — and a host moves on the same terms a
            contributor does, because a zone is neither a route nor a nav entry.
            Their declarations are in
            `packages/modules/catalog/src/admin/index.ts`. That batch declared
            no static `/catalog/products/new` beside `:id`; D-221 does, on
            `catalog:write`, so the URL `new-product` advertises is answered by
            a declaration carrying the code it names. `ModuleRoute`'s gate is
            what made that necessary — see the ruling. */}
        {/* The three `/customers*` and two `/organizations*` routes were
            declared here until feature 091's Phase 4 batch 14. Both modules are
            zone **hosts** — `CustomerDetail` renders `customer.detail.after`
            and `OrganizationDetail` renders `organization.detail.after`, the
            two members P7b published — and a host moves on the same terms a
            contributor does, because a zone is neither a route nor a nav entry.
            Their declarations are in
            `packages/modules/{customers,organizations}/src/admin/index.ts`. */}
        {/* The four `/orders*` routes were declared here until feature 091's
            Phase 4 batch 15, and `orders` hosts four zone members across three
            of them. Their declarations are in
            `packages/modules/orders/src/admin/index.ts`. One tightening
            travelled with the move and is recorded there: `/orders/new` was
            ungated here while the sidebar row advertising it carried
            `orders:write`, so a read-only operator followed a row to a form
            whose save would refuse. */}
        {/* `/transactional-emails*` and `/newsletter/*` were declared here —
            six and eleven routes — until feature 091's Phase 4 batch 11. Both
            modules own their screens now and their route declarations are in
            `packages/modules/{transactional_emails,newsletter}/src/admin/index.ts`.
            The two `kind` props the fragment-editor routes carried live in
            `EmailBlockEditorPage` and `EmailTemplateEditorPage`, because a
            contribution declaration has nowhere to put an argument. */}
        {/* `/invoices*` — four routes — and `/ksef` were declared here until
            feature 091's Phase 4 batch 12. Both modules own their screens now
            and the declarations are in
            `packages/modules/{invoices,ksef}/src/admin/index.ts`. The invoice
            detail publishes the `invoice.detail.after` zone that replaced its
            import of `ksef`'s panel, which is what retires the one key in
            `backend/scripts/ledgers/cross-module-imports/invoices.ts`. */}
        {/* A `/settings/dhl-parcel` → `/delivery-methods/dhl-parcel` redirect stood
            here for deep links predating that screen's move into `dhl_parcel`'s own
            package (feature 091's Phase 4 batch five). It was deleted by feature
            134's wave 1, and the reason generalises rather than being about DHL:
            **the destination route is declared only by `dhl_parcel`**, so this file
            was naming a path no host file declares — W1's refusal, *a host file may
            not name a route only a module declares*. It was reached by no screen in
            this package and was therefore invisible to `check:module-boundary`,
            whose subject is imports.

            Re-pointing it at a host-declared destination was considered and refused:
            sending an operator who asked for DHL settings to `/delivery-methods`,
            which in an instance without that module lists no DHL, is **harder to
            diagnose than a route that is simply absent** — it lands somewhere
            plausible and wrong. If the legacy path is worth keeping, the module
            owning the destination declares the redirect too, so that both ends
            travel together and an instance without the module correctly has
            neither. That is the declarant-owns-its-users inversion this feature
            applies throughout.

            `admin/test/modules/host-admin-registrations.test.tsx`'s `HOST_ROUTES`
            claimed this path as the host's own and lost its entry in the same
            commit — the two halves are one change, and splitting them reds the test
            for the correct edit. */}
        {/* `/quote-requests*` — three routes — were declared here until feature
            091's Phase 4 batch 12; `quote_requests` owns them now, in
            `packages/modules/quote_requests/src/admin/index.ts`. */}
        {/* Sixteen more routes stood here until feature 091's Phase 4 batch 13
            — `/orders/quick-order`, the five `/pim-ergonode*`, the three
            `/price-lists*`, the four `/inventory*` and the three
            `/warehouses*`. Their four modules own them now, in
            `packages/modules/{quick_order,pim_ergonode,price_lists,inventory}/src/admin/index.ts`.
            The warehouse screens go to `inventory` because that is the module
            the sidebar attributes `/warehouses` to; a directory name is not a
            module id, and `inventory` had two surface directories. Ordering
            notes the declarations kept: `/price-lists/display-modes` before
            `/price-lists/:id`, `/warehouses/new` before `/warehouses/:id`, and
            Ergonode's literal segments before its parametric run route. */}
        {/*
          `/comparisons`, `/comparisons/:id`, `/api-keys` and `/webhooks` are
          declared by the modules that own them since feature 091's Phase 4 (the
          plan's batch 6), and arrive through `MODULE_ADMIN_CONTRIBUTIONS` in
          `modules.generated.ts`. Leaving a `<Route>` standing here beside the
          declaration would declare each screen twice, with `react-router`
          silently taking the first match. Their declarations are in
          `packages/modules/{comparisons,api_keys,webhooks}/src/admin/index.ts`.

          `/credentials`, `/credentials/new`, `/dictionary` and the two audit
          spellings left the same way in batch 10, into
          `packages/modules/{credentials,dictionaries}/src/admin/index.ts`.
        */}
        {/* The eleven `/cms…` and seven `/blog/…` routes were declared here
            until feature 091's Phase 4 batch 16 — the batch that takes the last
            module-owned registration out of this file. Both modules own their
            screens now and their declarations are in
            `packages/modules/{cms,blog}/src/admin/index.ts`. `/cms` stays a
            second declaration of the page list rather than becoming a redirect:
            a redirect's element comes from `react-router-dom` rather than from a
            surface directory, which is how `/settings/dhl-parcel` came to count
            as the admin application's own — and feature 134's wave 1 deleted
            that one precisely because the reasoning is wrong when the
            destination belongs to a module that leaves. Moving a `cms` deep link
            into the host's registry is the direction this feature exists to
            reverse, and the redirect case is not an exception to it.

            `blog`'s two editors render `cms`' `PageBuilderEditor` through
            `@endora-commerce/mod-cms/admin-ui` — D-191's published-component
            subpath, decided from the component's own signature (Z1: `data` in,
            `onChange` back, so the consumer decides that it appears). */}
        <Route path="/platform/modules" element={<HostScreen requiredPermission="platform.modules.read"><PlatformModulesPage /></HostScreen>} />
        <Route path="/api-description" element={<HostScreen requiredPermission="platform.api_description.read"><ApiDescriptionPage /></HostScreen>} />
        {/* `specs/176-command-hooks-outbox/` FR-041 — the execution plan and the
            outbox, two tabs of one kernel-served screen: hooks span every module
            that declares or registers one, so no module's presence decides it. */}
        <Route path="/platform/command-hooks" element={<CommandHooksPage tab="plan" />} />
        <Route path="/platform/command-hooks/outbox" element={<CommandHooksPage tab="outbox" />} />
        {/* `specs/188-policy-points/` FR-015 — the policy-point plan, kernel-served
            for the same reason: a point spans its owner and every contributor. */}
        <Route path="/platform/policy-points" element={<PolicyPointsPage />} />
        {/* `specs/193-admin-form-extensions/` FR-072 — what every module and the
            deployment declare about each admin form, switched-off modules
            included: a form spans its owner and every module that overrides it,
            so no module's presence decides it. */}
        <Route path="/platform/form-extensions" element={<FormExtensionsPage />} />
        {/*
          `/settings`, `/settings/groups`, `/settings/cache` and `/settings/pwa`
          are declared by the modules that own them since feature 091's Phase 4
          batch 10, and arrive through `MODULE_ADMIN_CONTRIBUTIONS` in
          `modules.generated.ts`. The first three are `settings`'; the fourth is
          **`pwa`**'s, which is batch six's split closing — the screen lived
          under `modules/settings/pages/` and moved with that directory, so the
          route is declared beside the sidebar entry that advertises it and is
          gated on `pwa`'s presence rather than on `settings`'. Their
          declarations are in
          `packages/modules/{settings,pwa}/src/admin/index.ts`.
        */}
        {/* The three `/sales-channels*` routes were declared here until feature
            091's Phase 4 batch 14. `SalesChannelEditPage` renders
            `sales_channel.editor.after`, the member P7c published, so this
            module is a zone host as well as the contributor P7a and P7b made
            it. Its declaration is in
            `packages/modules/sales_channels/src/admin/index.ts`. */}
        <Route path="/profile" element={<ProfilePage tab="profile" />} />
        {/* Issue #1519 — the admin's own two-step verification, a tab of the
            profile whose body is the `profile.security` zone. */}
        <Route path="/profile/security" element={<ProfilePage tab="security" />} />
        {/* Every module-owned screen, from the generated registry. `App.tsx`
            declares the host's own routes and nothing else; a module adds one
            by shipping `src/admin/` and regenerating (feature 091, FR-010). */}
        {registryRoutes(contributions).map((route) => (
          <Route
            key={route.path}
            path={route.path}
            element={
              <ModuleRoute
                module={route.module}
                requiredPermission={route.requiredPermission}
                load={route.component}
              />
            }
          />
        ))}
        <Route
          path="*"
          element={<NotFoundPage />}
        />
          </Route>
        </Routes>
        </BootGate>
        </AdminActionsProvider>
        </EffectiveFormsProvider>
        </AdminContributionsProvider>
        </AdminRegistryProvider>
        </ModulePresenceProvider>
      </AppLanguageContext.Provider>
    </TranslationProvider>
  );
}
