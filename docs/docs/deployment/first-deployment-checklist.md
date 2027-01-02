---
title: First production deployment checklist
---

# First production deployment checklist

**Status: open. No item on this list has been executed.** Endora Commerce has no production
deployment yet.

## Why this page exists

Dozens of engineering decisions in this repository were ruled safe on one ground: *there is no
production deployment, so nothing can break*. That ruling let the platform drop
compatibility shims, rebuild its migration history, and change permission gates without a
migration path. It was the right call, and it was never free — it borrowed against a first
deployment that has not happened yet.

Everything that ruling licensed that the code cannot carry by itself lands here: a grant somebody has
to make, a setting somebody has to choose, a seed that must not run, a value that is silently
wrong until an operator sets it. This page is that ledger. It is written to be executed by
somebody who was not in the conversations that produced the items.

**This page is not the deployment procedure.** Provisioning the VPS, the container registry,
TLS, DNS and the compose stack are in `deploy/README.md`, and it should be followed first. This
page starts where that one stops: the stack is up, the schema is applied (`backend-migrate`),
every module's install hooks have run (`backend-install`), and nobody has yet decided anything
about the business running on it.

**Scope discipline.** An item belongs here only if all three hold: it must happen before real
customers transact, no code change can decide it for the operator, and getting it wrong is
expensive or invisible. Items that failed one of those tests are listed at the bottom, with the
reason — a checklist that silently omits something is worse than no checklist.

## How to use it

Copy this page per deployment and tick items in the copy, not here. Each item names an
**owner**: *operator* (a business decision, made in the Admin UI) or *engineer* (a value in the
environment, or a command on the host). Every item states what to do and how to prove it took —
"we set it" is not evidence, "we read it back" is.

---

## A. Decisions that are baked into the build

These are frozen when CI builds the images. Changing them later means a rebuild and redeploy,
so decide them before the release build runs — not after.

### A1. The sales-channel code, in all three places it is written

**Why.** The channel code appears in three differently-named variables, and nothing checks that
they agree. The backend reconciles the row named by `DEFAULT_SALES_CHANNEL_CODE` as the
system-default channel at boot; the storefront bundle carries
`NEXT_PUBLIC_SALES_CHANNEL_CODE`, baked at image build time from the CI variable
`SALES_CHANNEL_CODE`. If the storefront's code names a channel that does not exist, storefront
requests fall back to the system default and per-channel content silently resolves against the
wrong channel.

**Do (engineer).** Agree one code with the client. Set it in:

- the build pipeline's variables: `SALES_CHANNEL_CODE`, which the build passes to the storefront
  image as `NEXT_PUBLIC_SALES_CHANNEL_CODE`. The mapping is declared once, in
  `packages/cli/src/lib/instance-build-inputs.ts`; this repository's own build,
  `.github/workflows/demo.yml`, reads it from a GitHub repository variable;
- `deploy/.env` on the VPS: `DEFAULT_SALES_CHANNEL_CODE` (see `deploy/.env.prod.example`);
- if the deployment serves more than one domain, `SALES_CHANNEL_HOST_MAP` as
  `host=channelCode` pairs.

**Verify.** After the deploy, `GET /api/v1/admin/sales-channels` lists a channel whose `code`
equals the value baked into the storefront, and it is the one flagged as system default. Exactly
one system-default channel always exists — if none matches, the storefront is talking to a
channel nobody configured.

### A2. The default locale

**Why.** `NEXT_PUBLIC_DEFAULT_LOCALE` is baked from the CI variable `DEFAULT_LOCALE` (declared in
`packages/cli/src/lib/instance-build-inputs.ts`; `.github/workflows/demo.yml` falls back to `en-US`
when it is unset). It must name a row in the `languages` table. The migration
`packages/modules/languages/src/migrations/20260425T161557_languages_currencies_init.ts` seeds
exactly two languages — `en-US` (default) and `pl-PL` — because those were the demo's choice,
not this client's.

**Do (engineer + operator).** Set `DEFAULT_LOCALE` to the client's language. If the client's
default is not `en-US`, an operator must also flip the default flag on the language row, and
add any language the seed does not ship.

**Verify.** The storefront's first page render is in the expected language with no locale
switch, and the Languages screen shows that language as default.

### A3. The platform marker on the storefront

**Why.** Every storefront page carries `<meta name="generator" content="Endora Commerce">` and every
storefront response the header `X-Powered-By: Endora Commerce`, so technology-detection tools
(Wappalyzer, BuiltWith and the like) recognise the shop. Neither carries a version number, and
neither sends anything anywhere: the marker is only read from the public page by whoever visits it.
Next.js's own `X-Powered-By: Next.js` header stays off.

**Do (engineer).** The marker is on by default. If the client does not want the shop to name its
platform, set `STOREFRONT_GENERATOR_MARKER=off` for the storefront build. `false`, `0` and `no`
work too; any other value leaves it on. The build reads it, so changing it later means rebuilding
the storefront.

**Verify.** `curl -sI https://<storefront>/` shows `X-Powered-By: Endora Commerce`, and the home
page's `<head>` has the generator tag, or neither if the marker was switched off.

---

## B. Environment and secrets

### B1. Generate every secret freshly for this deployment

**Why.** Two example files carry the backend's secrets: `deploy/.env.prod.example`, for this
repository's reference deployment, and `deploy/.env.example`, which `endora new instance`
renders into a scaffolded instance (`packages/cli/src/new-instance/deploy.ts`). Neither holds a
usable secret, and they fail in two different ways:

- **Signing secrets carry a placeholder** (`change-me-hex-32` and `change-me-base64-32` in the
  first file, `change-me-generate-one` in the second). With `NODE_ENV=production` the backend
  refuses to boot while a key it signs or encrypts with still carries one, or is shorter than 32
  bytes, and names every such variable in one message (`packages/platform/src/kernel/production-secrets.ts`).
- **The database and Redis passwords are left empty**: `POSTGRES_PASSWORD` and `REDIS_PASSWORD`,
  in both files. The compose files have no default for either, so `docker compose` refuses to
  start the stack until both are set.
- **Four lines are left empty on purpose**: `NEWSLETTER_TOKEN_SECRET`,
  `SETTINGS_SECRET_ENCRYPTION_KEY`, `MFA_SECRET_ENCRYPTION_KEY` and `ASSETS_LIBRARY_HMAC_KEY`. The two encryption keys
  are AES-256 keys and must base64-decode to exactly 32 bytes, which no placeholder does. Empty
  is a state the backend handles and reports for the last three; it is still not a finished
  configuration. `NEWSLETTER_TOKEN_SECRET` left empty stops a production boot.

What stops a production backend at boot whatever the rest says: an empty
`SESSION_COOKIE_SECRET` or `NEWSLETTER_TOKEN_SECRET`; a placeholder or a value under 32 bytes in
`SESSION_COOKIE_SECRET`, `NEWSLETTER_TOKEN_SECRET`, `REVALIDATE_SECRET`,
`SETTINGS_SECRET_ENCRYPTION_KEY`, `MFA_SECRET_ENCRYPTION_KEY` or `ASSETS_LIBRARY_HMAC_KEY`, for
each of the last four only when it is set; a missing public API origin (B2); and no mail
transport — an empty `SMTP_URL` with `MAIL_DRIVER` not set to `console` (B3). A malformed
`MFA_SECRET_ENCRYPTION_KEY` also crashes the boot when the `mfa` module is installed.

**Do (engineer).** Generate each secret with the form in the table, put it in the deployment
`.env`, and `chmod 600` the file. Use `-hex` or `-base64` as the table says: the two
encryption keys are base64-decoded, so a hex string fails there (64 hex characters decode to
48 bytes, not 32).

| Variable | Generate with | Left empty | Wrong or placeholder |
| --- | --- | --- | --- |
| `SESSION_COOKIE_SECRET` | `openssl rand -hex 32` | The backend and the worker exit at boot with `SESSION_COOKIE_SECRET must be set in production`. | A placeholder or a value under 32 bytes stops a production boot: `Refusing to start with NODE_ENV=production: SESSION_COOKIE_SECRET is still a placeholder …`. |
| `NEWSLETTER_TOKEN_SECRET` | `openssl rand -base64 32` | A production backend does not boot: `NEWSLETTER_TOKEN_SECRET is not set.` Newsletter links are signed with this key and with nothing else, so rotating the session key never invalidates a link still waiting in an inbox. A development run without it signs them with `SESSION_COOKIE_SECRET` (`packages/platform/src/composition/newsletter-token-secret.ts`). | A placeholder or a value under 32 bytes stops a production boot. |
| `SETTINGS_SECRET_ENCRYPTION_KEY` | `openssl rand -base64 32` (must decode to 32 bytes) | The backend boots and logs `[settings] SETTINGS_SECRET_ENCRYPTION_KEY is not set`. Secret settings and secret credential fields (for example an API token a module stores) cannot be saved or read until the key is set and the backend restarted. A secret setting that still stores a plaintext value (one saved before its type became secret) also gets a warning on every boot, naming its code and saying the key is absent; the value is encrypted at the first boot with a valid key. | With `NODE_ENV=production`, a placeholder or a value under 32 bytes stops the boot. Not checked at boot when no secret setting stores plaintext: the backend then starts **without a warning**. When one does, every boot logs a warning naming each such code and saying the key is malformed. Either way, every save of a secret setting fails with `SETTINGS_SECRET_ENCRYPTION_KEY is misconfigured — it must decode to 32 bytes (got N)`; a save of a secret credential field fails with the same message. |
| `MFA_SECRET_ENCRYPTION_KEY` | `openssl rand -base64 32` (must decode to 32 bytes) | The `mfa` module serves its screens and refuses every enrolment, so no administrator can turn on a second factor (D4). Turning on `mfa.admin.totp_enforced` is refused with `409 MFA_ENFORCEMENT_UNAVAILABLE`; if it is already on, it is not applied: **Settings** shows *Not in force: no encryption key* under it, and every boot logs an error saying so. The same holds for the customer requirements: turning on `mfa.storefront.totp_enforced`, or an organization's policy, is refused with the same code, and either one already on is not applied. No second factor is asked for at all: a role that requires one is not applied either (the Roles screen says so), and accounts that enrolled while a key was set sign in without a code. | With `NODE_ENV=production`, a placeholder or a value under 32 bytes stops the boot. With `mfa` installed, the backend does not boot: `MFA_SECRET_ENCRYPTION_KEY must decode to 32 bytes (got N)`. |
| `ASSETS_LIBRARY_HMAC_KEY` | `openssl rand -hex 32` | The backend boots. Every request that signs or checks a private asset link fails with `ASSETS_LIBRARY_HMAC_KEY is unset`. | With `NODE_ENV=production`, a placeholder or a value under 32 bytes stops the boot. A value starting with `change-me` — the placeholder older env examples carried — is refused at the first private asset link, as an unset key is: `ASSETS_LIBRARY_HMAC_KEY is still the placeholder an env example carried`. Any other value that is not hex is used as raw bytes and accepted. |
| `MEILI_MASTER_KEY` | `openssl rand -base64 32` | `deploy/compose.prod.yml` runs Meilisearch with `MEILI_ENV: production`, which refuses to start without a master key. The backend reads the same value as `MEILISEARCH_API_KEY`. | Meilisearch accepts any key of at least 16 bytes, so a placeholder gives a publicly known key to the search engine. |
| `POSTGRES_PASSWORD` | `openssl rand -hex 32` (hex, not base64: the value goes unescaped into `DATABASE_URL`, where a `/` or `+` breaks the URL) | `docker compose` refuses to start the stack: `required variable POSTGRES_PASSWORD is missing a value`. There is no default. | Any value starts the stack, so a value copied from an example or from another deployment is a password somebody else knows. |
| `REDIS_PASSWORD` | `openssl rand -hex 32` (hex, for the same reason: the value goes unescaped into `REDIS_URL`) | `docker compose` refuses to start the stack: `required variable REDIS_PASSWORD is missing a value`. `deploy/compose.prod.yml` starts Redis with `--requirepass` set to it, hands the backend `redis://:<password>@redis:6379`, and its healthcheck authenticates with it. | As for `POSTGRES_PASSWORD`. Changing it later takes effect at the next `up -d`, for Redis and the backend together: Redis keeps no copy of it in its volume. |
| `REVALIDATE_SECRET` | `openssl rand -hex 32` | See B2. | A placeholder or a value under 32 bytes stops a production boot. See B2. |
| `STOREFRONT_COOKIE_SECRET` | `openssl rand -hex 32` | The storefront serves pages and warns at start (`Warning: STOREFRONT_COOKIE_SECRET is not set. …`), but a production storefront refuses to write a second-factor enrolment cookie, so no buyer can switch two-step verification on, and a sign-in that must set it up cannot finish. The buyer reads that two-step verification is not available and to contact the store; the storefront's log says `Refusing to start with NODE_ENV=production: STOREFRONT_COOKIE_SECRET is not set.` The storefront's own key; the backend never reads it. | A placeholder or a value under 32 bytes is refused the same way. |

**Generate the encryption keys once and keep them.** Replacing a working
`SETTINGS_SECRET_ENCRYPTION_KEY` or `MFA_SECRET_ENCRYPTION_KEY` on its own does not re-encrypt
anything: secrets already stored under the old key can no longer be decrypted. To change a key,
move the old one to `SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS` or
`MFA_SECRET_ENCRYPTION_KEY_PREVIOUS` and re-encrypt the stored values, as
[Rotating the encryption keys](../upgrading-an-instance/0.115.0.md#after-0-115-0-rotating-encryption-keys)
describes; leave both `_PREVIOUS` variables empty otherwise. The same applies to
`POSTGRES_PASSWORD`: the database image reads it only when it first initialises its volume, so
changing it later means changing the role's password in PostgreSQL as well.

**Verify.** `grep change-me /opt/b2b/.env` returns nothing, and none of the lines left empty in
the example is still empty. `docker compose --env-file .env -f compose.prod.yml config --quiet`
exits `0`: it reports a missing `POSTGRES_PASSWORD` or `REDIS_PASSWORD` by name. Both encryption keys decode to 32 bytes:

```bash
grep -E '^(SETTINGS|MFA)_SECRET_ENCRYPTION_KEY=' /opt/b2b/.env | cut -d= -f2- | while read -r key; do printf '%s' "$key" | base64 -d | wc -c; done
```

That command prints `32` twice. After a restart, the backend log has no
`SETTINGS_SECRET_ENCRYPTION_KEY is not set` warning.

### B2. Set `REVALIDATE_SECRET`, and know why the backend refuses to boot without a public origin

**Why.** Neither `PUBLIC_API_BASE_URL` nor `REVALIDATE_SECRET` used to appear in
`deploy/.env.prod.example` or in the `x-backend-env` block of `deploy/compose.prod.yml`, and
both failed silently. Both have since been fixed, in different ways:

- `PUBLIC_API_BASE_URL` is the origin every payment-gateway callback (ITN/notification) URL,
  every public product-feed URL and every newsletter confirmation link is built on. It used to
  fall back to `http://localhost:3001`, so the platform handed the gateway a callback nothing
  on the internet can reach and no payment was ever confirmed. `compose.prod.yml` now derives
  it from `API_DOMAIN` alongside `BACKEND_PUBLIC_URL`, and the backend **refuses to boot** when
  `NODE_ENV=production` and neither is set (`packages/platform/src/kernel/public-api-base-url.ts`, called
  first thing in `composeApp()`). Nothing to fill in — but if the backend exits at boot naming
  this variable, `API_DOMAIN` is what is missing.
- `REVALIDATE_SECRET` is the shared secret the backend presents to the storefront's
  `/api/revalidate` endpoint after a content write (`packages/modules/catalog/src/backend/index.ts`,
  plus the analytics and marketing modules). Unset, the revalidator is a silent no-op and the
  storefront endpoint answers 401: content changes do not appear until the fetch cache expires
  on its own. It is now in `deploy/.env.prod.example` and handed to **both** the backend and the
  storefront container — the same value, or the seam does not close. Two different values are
  logged by the backend as `[storefront-revalidate] refused` with status `401`, at most once a
  minute.

**Do (engineer).** Generate `REVALIDATE_SECRET` (`openssl rand -hex 32`) into `deploy/.env`.
Confirm `API_DOMAIN` is the real public API domain.

**Verify.** `docker compose --env-file .env -f compose.prod.yml config | grep PUBLIC_API_BASE_URL`
shows the public API origin, not `localhost`. In the Admin UI, a gateway's configuration screen
shows a callback URL on that domain, and that URL is what is registered in the provider's own
portal. Publish a category change and confirm it appears on the storefront without waiting.

**The admin panel's address, `ADMIN_BASE_URL`.** It is the absolute `http`/`https` address the
admin panel is served at, with its path when it has one (`https://shop.example.com/admin`), and
every e-mail the platform sends an administrator links into the panel from it.
`compose.prod.yml` derives it from `ADMIN_DOMAIN`; a scaffolded instance's `.env` asks for it.
It is optional: unset, those e-mails carry no link to the panel, and a sign-in redirect to the
panel carries no absolute address (outside production it falls back to `http://localhost:3002`).
A value that is set but is not an absolute `http`/`https` address with a host, or that has a query
or a fragment (`admin.example.com`, `/admin`), **refuses the boot** in every environment, with
an error naming the variable and that rule (`packages/platform/src/kernel/admin-base-url.ts`,
called first thing in `composeApp()`).
Confirm `ADMIN_DOMAIN` is the real admin domain, or set `ADMIN_BASE_URL` to the panel's address
when the panel is served somewhere else.

### B3. Point `SMTP_URL` at a real relay

**Why.** `SMTP_URL` is empty in `deploy/.env.prod.example`. With `NODE_ENV=production` the
backend refuses to boot while it is empty: `Refusing to start with NODE_ENV=production: no mail
transport is configured`. The only way past that without a relay is `MAIL_DRIVER=console`, which
writes account verification e-mails, invitations, order confirmations and invoice deliveries to the
container log and nowhere else. The console driver fits a local or demo shop that holds no real
customer data, because it writes whole messages, links included, to the log; every other shop needs a
real mail server.

**Do (engineer).** Set `SMTP_URL` and `SMTP_FROM` to the client's relay and sender identity, on
a domain with SPF/DKIM aligned to that sender. Leave `MAIL_DRIVER` empty.

**Verify.** Register a test customer against the production storefront and receive the
verification e-mail in a real inbox. Do this before the client's first customer does.

---

## C. Database and first boot

### C1. Rehearse the migration chain on a throwaway database first

**Why.** The migration history was rebuilt and the frozen-name map retired on the same
no-production-deployment grounds — the ordering of the pre-`20260801T000000` block is
uncorrected by design
(`packages/platform/src/db/migration-order.ts`), and the chain has only ever been applied to databases
that were free to be thrown away. The first production database is the first one that has to
keep its rows.

**Do (engineer).** On the exact commit that will be deployed, apply the whole chain to an empty
throwaway database and then run every module's install hooks over it — the same two steps, in
the same order, that `deploy/compose.prod.yml` runs as `backend-migrate` and `backend-install`
before the API starts:

```bash
# In the root of the instance:
DATABASE_URL=…/b2b_rehearsal pnpm run setup

# In a checkout of the Endora Commerce repository:
DATABASE_URL=…/b2b_rehearsal pnpm --filter backend run setup
```

An instance's `setup` is `generate` (when the instance has one), `build`, `migrate` and
`module:install --all`; the repository's (in `backend/package.json`) is `db:fresh` followed by
`module:install --all`. On an empty database both are the whole chain followed by every install
hook. Running the migrations alone (`migrate`, `db:fresh`) is not a rehearsal of the deployment:
a database whose first act after the migrations is a boot never runs its install hooks. Never run
`setup`, `db:fresh` or `db:reset` without an explicit `DATABASE_URL`: unprefixed they work on the
developer's own database — in a checkout `db:fresh`, `setup` and `db:reset` rebuild it, and
`db:reset` also runs the demo seed.

**Verify.** Both steps complete with no ordering failure and no failed install hook, and the
resulting schema matches what the release's `backend-migrate` and `backend-install` containers
produce on the VPS — each of which exits `0` (`docker compose --env-file .env -f compose.prod.yml
ps -a` shows them `Exited (0)`).

### C2. Do not run the demo seed

**Why.** The demo seed (`endora demo seed`) writes a whole shop — a catalogue, an
organisation, an administrator and a buyer — into the database it is pointed at. It no longer
truncates on the way in (that truncation moved into `endora demo reset`, which does), so what
it costs a production database is rows that are not the client's rather than the loss of ones
that are. It has a production guard —
`ALLOW_DEV_SEED_IN_PRODUCTION` — which `deploy/compose.prod.yml` used to defeat permanently in
a pre-armed `seed` service that `deploy/README.md` listed as a deployment step. That service
has since been removed and the seed taken out of the deployment procedure: there is now no way to
run it that does not involve an operator typing **both** overrides themselves —
`-e ALLOW_DEV_SEED_IN_PRODUCTION=true` and `-e ALLOW_DEV_SEED_ON_NON_LOCAL_DATABASE=true`.
The guard (`packages/platform/src/demo/guard.ts`) asks two separate questions: the first
override answers *"this is `NODE_ENV=production`"*, the second *"the database is neither on
loopback nor named as a test database"* — and in the production stack it is neither, since
its host is the `postgres` service. With only the first, the command refuses on the second.

That closes the accident, not the decision. The seed is still reachable, and this step is
still the place where an operator says no to it.

**Do (operator + engineer).** Run no seed. Load the client's real catalog through the
Import/Export module instead — or, where the client keeps its catalogue in a PIM, through the
PIM connector the deployment installs for it. A deployment starts with an empty catalogue on
purpose.

**Verify.** No demo products, no demo organizations, no `platform_admin` account you did not
create yourself. `select count(*) from products` returns what the client's own import produced.

### C3. Confirm what the platform seeded for itself

**Why.** Some reference data arrives without anybody asking: the country/currency/language
reconciler runs as a boot hook (`packages/modules/dictionaries/src/backend/index.ts:201`), and the
system-default sales channel is reconciled at boot rather than by a migration. If a boot hook
fails, the process exits — so a running backend is already evidence they ran. What is *not*
evidence is that the seeded values are the right ones for this client.

**Do (operator).** Open the Dictionary screen and confirm the countries the client trades with
are present and active, and that the default country's default currency is right.

**Verify.** The address form on the storefront offers the client's country, and prices render in
the client's currency.

---

## D. Identity, roles and permissions

### D1. Create the bootstrap administrator, then narrow it

**Why.** The only role the platform ever creates for you is `platform_admin`, holding the
wildcard `*` permission. Everything else is the client's own design.

**Do (engineer, then operator).**

```bash
cd /opt/b2b
export IMAGE_TAG=<deployed-sha>
docker compose --env-file .env -f compose.prod.yml run --rm backend \
  node dist/cli.js admin_users create \
  --email=… --password=… --first-name=… --last-name=…
```

This is the same command `deploy/README.md` step 3 gives, with the four flags the
`admin_users` module's `create` command requires (the password must be at least 12
characters). The production image runs the built tree, so the host CLI is
`node dist/cli.js` — the `admin:create` package script is its development spelling
(`tsx src/cli.ts`), not something to run on the VPS. Run it after the stack is up, so that
`backend-install` has already run every module's install hooks.

Then, in the Admin UI, define the roles the client actually needs on `/admin-roles`, and stop
using the wildcard account for day-to-day work.

**Verify.** `/admin-roles` lists the client's roles, and at least one non-wildcard account can
do its job end to end.

### D2. Grant `customer_groups:read` and `customer_groups:write`

**Why.** Customer-group management moved from `price_lists` to `customer_accounts` and gained
permission codes of its own. Before the move it was gated by `catalog:write`,
which was plainly wrong — a customer group is customer segmentation, not catalog data. The two
new codes are `customer_groups:read` and `customer_groups:write`
(`packages/modules/customer_accounts/src/manifest.ts:188-189`).

**Nothing grants them automatically.** A compatibility gate that would have accepted the old
`catalog:write` alongside the new codes was offered and deliberately refused: it would have kept
a wrong permission alive past the moment it stopped being right, for the benefit of nobody,
since there was no deployment to protect. The grant belongs here instead. The wildcard `*` role
is unaffected — it already passes every gate.

**Do (operator).** On `/admin-roles`, for every role that is not `*` and whose holder needs to
see or manage customer groups, tick both permissions (or one, if the role should only read).
Which roles need them:

| A role whose holder… | needs |
| --- | --- |
| manages the customer-group list itself (`/customer-groups`) | `customer_groups:read` + `customer_groups:write` |
| edits a customer and assigns their group — the picker in `packages/modules/customers/src/admin/panels/ManagementPanels.tsx`, which reads `GET /api/v1/admin/customer-groups` | `customer_groups:read` |

Those two, and no others. The promotion rule builder and the PWA push-audience builder also
show a group list, but each reads it through **its own** module's endpoint
(`/api/v1/admin/promotions/rule-targets/customer-groups`,
`/api/v1/admin/pwa/rule-targets/customer-groups`) behind that module's own read permission, so
they are unaffected by this grant. The price-book editor's customer-group picker is the same
kind of case: it reads `GET /api/v1/admin/price-books/targets/customer-groups` behind
`price_lists:read`, which is the subject of D3.

The same grant can be made over the API:
`PUT /api/v1/admin/admin-roles/<code>` with the role's full permission list including the new
codes.

**Verify.** Sign in as a holder of each edited role and confirm three things: the **Customer
groups** entry appears in the sidebar; `⌘K` → "customer groups" offers the action (the palette
hides actions whose `requiredPermission` the operator lacks); and `GET
/api/v1/admin/customer-groups` returns `200` rather than `403`. A role you deliberately did not
grant must still get `403` — that is the other half of the proof.

### D3. Grant `price_lists:read` and `price_lists:write`

**Why.** Pricing has permissions of its own, separate from the catalogue: a role granted
`catalog:write` so somebody can edit product descriptions must not thereby be able to change what
customers pay. The `price_lists` module declares `price_lists:read` and `price_lists:write`
(the `price_lists` module's manifest, `src/manifest.ts`), split by what each route does: seeing price
books, their prices, base prices, the price explainer and *Pricing settings*, and the pickers
behind them, is `:read`; anything that persists — books, rows, base prices, display modes, the
list-price setting — is `:write`. The admin API is `/api/v1/admin/price-books/…`, with the
display-mode overrides under `/api/v1/admin/pricing/display-mode-overrides`.

**Nothing grants the codes automatically**, and a compatibility gate accepting `catalog:write`
alongside them was offered and refused, because it keeps a wrong permission alive past the moment
it stopped being right. A role holding only `catalog:write` therefore has **no** pricing access at
all: the **Price books** sidebar entry and the ⌘K actions disappear, `/price-lists` answers as
forbidden, and the product editor's **Pricing** tab shows no base prices (the panel reads
`GET /api/v1/admin/price-books/base-prices`, a `price_lists:read` route). The wildcard `*` role is
unaffected.

**Do (operator).** On `/admin-roles`, for every role that is not `*`, decide pricing explicitly:

| A role whose holder… | needs |
| --- | --- |
| manages price books, base prices or display modes (`/price-lists`, `/price-lists/new`, `/price-lists/:id`, `/price-lists/display-modes`, the product's *Base prices* panel) | `price_lists:read` + `price_lists:write`, and `catalog:read` to add product lines through the product browser (the role editor shows the shortfall) |
| only needs to see a quoted price explained — reads price books, opens the price explainer or the product's *Pricing* tab | `price_lists:read` |
| prefills agreed prices on the admin quote-request screens, which call `POST /api/v1/admin/price-books/resolve` | `price_lists:read`, on top of that module's own permissions (`rfqs:handle` declares it as required) |
| edits catalogue content and must **not** change prices | neither — leave `catalog:write` as it is |

The last row is the point of the split: `catalog:write` means catalogue content and nothing else.
Review every existing role that holds it and decide which of the first rows, if any, it also
belongs in.

The same grant can be made over the API:
`PUT /api/v1/admin/admin-roles/<code>` with the role's full permission list including the new
codes.

**Verify.** Sign in as a holder of each edited role and confirm four things: the **Price books**
entry appears in the sidebar and `⌘K` → "price books" offers the action; `GET
/api/v1/admin/price-books` returns `200` rather than `403`; a role granted only `price_lists:read`
gets `403` from `POST /api/v1/admin/price-books`, so the read/write split is real; and a role
holding `catalog:write` and neither pricing code gets `403` from `GET /api/v1/admin/price-books`
and from `GET /api/v1/admin/price-books/targets/customer-groups` — that negative case is the half
that proves the boundary holds.

### D4. Turn on two-step verification for the Admin UI

**Why.** The MFA module is active by default, but every capability inside it ships **off**:
`mfa.admin.totp_enabled` and `mfa.admin.totp_enforced` both default to `false`
(`packages/modules/mfa/src/manifest.ts:37-51`). A deployment that changes nothing has
password-only admin access on a public domain.

**Do (operator + engineer).** Set `MFA_SECRET_ENCRYPTION_KEY` (B1), then allow admin two-step verification,
enrol every administrator, and only then enforce it — enforcing before enrolment locks
everybody out.

**Verify.** A second sign-in attempt asks for the code, and an account with no enrolment is
refused once enforcement is on. While enforcement is on, `/platform/modules` also refuses to
switch `mfa` off (`409 MFA_DEACTIVATION_BLOCKED`): turn enforcement off first if the module
really has to go. Without `MFA_SECRET_ENCRYPTION_KEY`, enforcement cannot be turned on
(`409 MFA_ENFORCEMENT_UNAVAILABLE`).

### D5. Register the federated sign-in redirect URIs, if you offer Google or Microsoft sign-in

**Why.** The provider sends the browser back to the **backend**, at an address it must already
know: a redirect URI that was not registered, or that differs from `BACKEND_PUBLIC_URL` in scheme,
host or port, makes the provider refuse every sign-in. A storefront sign-in then returns the buyer
to the storefront of the sales channel it started on — the channel's **Storefront URL** setting
(`sales_channels.storefront_url`), else `STOREFRONT_BASE_URL` — and finishes there, so that
address must be the host the channel's buyers actually use.

**Do (engineer).** Create an OAuth client with each provider you offer, set
`MFA_OAUTH_GOOGLE_CLIENT_ID` / `MFA_OAUTH_GOOGLE_CLIENT_SECRET` and
`MFA_OAUTH_MICROSOFT_CLIENT_ID` / `MFA_OAUTH_MICROSOFT_CLIENT_SECRET` (and
`MFA_OAUTH_MICROSOFT_TENANT`, `common` by default) in the backend's environment, and register
the redirect URIs of the surfaces you enable:

```text
${BACKEND_PUBLIC_URL}/api/v1/auth/customer/oauth/google/callback
${BACKEND_PUBLIC_URL}/api/v1/auth/customer/oauth/microsoft/callback
${BACKEND_PUBLIC_URL}/api/v1/auth/admin/oauth/google/callback
${BACKEND_PUBLIC_URL}/api/v1/auth/admin/oauth/microsoft/callback
```

**Do (operator).** Switch the providers on per surface (`mfa.storefront.google_enabled`,
`mfa.storefront.microsoft_enabled` per sales channel, `mfa.admin.google_enabled`,
`mfa.admin.microsoft_enabled`), and set **Storefront URL** on every sales channel served on a
host of its own.

**Verify.** On every storefront host, a buyer who signs in with each provider lands signed in on
that same host, with the basket filled before signing in still there; in the Admin UI, an
administrator does too. The `mfa` module page has the details.

---

## E. Module activation

### E1. Walk `/platform/modules` and decide each one

**Why.** A module's presence is the conjunction of platform availability and
the operator's activation choice — and the second axis has a default. Of the core modules, 23
declare themselves non-deactivatable and the rest ship an operator activation control; **every
one of those controls defaults to on.** Nothing about a fresh install expresses what this client
bought.
A module left on contributes its sidebar entry, palette actions, settings group, API surface and
storefront elements whether or not anyone asked for it.

**Do (operator).** Go through `/platform/modules` once, with the client, and switch off what
they are not using. Switching off is non-destructive and reversible: it drops no data,
configuration, permissions or schema. **Do not rely on the confirmation prompt to tell you what
a deactivation costs** — today it only names the module
(`packages/admin-shell/src/modules/platform/ModuleActivationControl.tsx:112`). What breaks when a module goes
off is recorded in the
[deactivation-consequence ledger](../architecture/kernel.md#the-deactivation-consequence-ledger);
ask an engineer to read it for any module the client is not obviously done with. An instance has
no command that builds it: it is a static check over the platform's module tree, run in a checkout
of the Endora Commerce repository as `pnpm --filter backend run check:port-dependencies`.

**Verify.** For each module switched off: its sidebar entry is gone, its palette actions are
gone, and its API answers `503 MODULE_DISABLED`. For each left on, somebody can name why.

### E2. Decide the marketing and analytics modules explicitly

**Why.** `google_analytics`, `google_tag_manager`, `meta_ads` and `linkedin_ads` are all active
by default. Each has a second, capability-level toggle that is off until configured, so nothing
is transmitted yet — but activation is what puts the screens and the consent-mode settings in
front of the operator, and whether the client wants third-party tracking at all is a decision
with legal weight in the EU.

**Do (operator).** Confirm per module: wanted or not. Where wanted, configure the measurement
ID and the `require_consent` toggle before the first visitor.

**Verify.** With the modules the client declined switched off, no third-party tag appears in the
storefront's page source.

### E3. Decide the AI assistant separately

**Why.** `prompt_actions` is active by default, though the assistant itself
(`prompt_actions.enabled`) is off and needs an LLM credential before it can do anything. Turning
it on means admin instructions and the data needed to resolve them leave the platform for a
third-party model provider. That is a data-processing decision, not a configuration one.

**Do (operator).** Decide with the client. If yes, register the LLM credential on
`/credentials`, set the `prompt_actions.bulk_limit`, and grant `prompt_actions:use` deliberately
rather than by inheritance.

**Verify.** If declined, the palette's prompt mode is absent. If accepted, the client has agreed
in writing to the provider.

---

## F. Business configuration before the first transaction

### F1. Invoice seller identity and numbering

**Why.** The Invoices module is active by default and its seller identity is empty:
`invoices.seller.tax_id` defaults to `''` and `invoices.seller.company_data` to `{}`
(`packages/modules/invoices/src/manifest.ts:40-55`). The numbering patterns default to
`FV {seq}/{channel}/{YYYY}`, `PRO …`, `KOR …` — a reasonable shape, and still a choice the
client's accountant has to confirm, because it is not comfortably changed once documents exist
under it. A valid tax id is also a precondition for KSeF serialization if the client uses it.

**Do (operator).** Fill the seller settings and confirm the three numbering patterns in
Settings → Invoices before the first invoice is issued.

**Verify.** Issue one invoice against a test order and read the PDF: the seller block is the
client's real legal identity and the number matches the agreed pattern.

### F2. Order numbering, minimum order value and confirmation recipients

**Why.** `orders.business_id.prefix` and `orders.business_id.suffix` default to `''`,
`orders.min_order_value` to `0`, and `orders.confirmation_recipients` to `[]`
(`packages/modules/orders/src/manifest.ts`). The last one is the quiet one: with an empty list,
nobody at the client is notified when an order is placed.

**Do (operator).** Set the order-number affixes before the first order, the minimum order value
to the client's commercial rule, and at least one internal confirmation recipient.

**Verify.** Place a test order: its number carries the agreed affixes and the confirmation
lands in the client's internal inbox.

### F3. Taxes, delivery and payment methods

**Why.** No tax rate is seeded, and no delivery or payment method is configured for this client:
the delivery and payment modules only reconcile a row per gateway adapter that happens to be
installed (their `installHook`s), which is a placeholder, not a commercial decision. An order can
be placed with all three wrong long before anybody notices.

**Do (operator).** Configure the VAT rates the client charges, the delivery methods with their
per-channel availability, and the payment methods.

**Verify.** A test checkout shows the expected tax line, offers exactly the delivery and payment
options the client expects, and totals to the number the client's own system would produce.

### F4. Switch each payment gateway from sandbox to production

**Why.** A payment gateway module is installed separately from the platform, and a gateway
module normally ships with its environment setting at `sandbox` and holds separate credentials
per environment. A deployment that goes live in sandbox takes no money; one that forgets to
register the production callback URL takes money and never confirms the order. A client that
takes no online payment — bank transfer, or a credit limit with deferred terms — has no gateway
and skips this item.

**Do (operator + engineer).** For each gateway the client uses: enter the production
credentials, flip the environment setting to production, and register the callback URL —
built on `PUBLIC_API_BASE_URL` (B2) — in the provider's own portal. The gateway module's own
documentation names the callback path and any endpoint the provider has to enable on request.

**Verify.** One real low-value transaction per gateway, end to end, and confirm the order
reaches the paid state from the provider's callback — not from a manual status change.

### F5. KSeF, if the client invoices in Poland

**Why.** Endora submits invoices to KSeF through a KSeF submission module, which is available
separately. Its integration ships switched off and pointed at KSeF's `test` environment, which is
the right default — a misconfigured production submission is legally binding. Going live is
therefore a deliberate act. A client whose accounting vendor submits to KSeF instead sets the
invoice ledger's KSeF routing to `vendor`.

**Do (operator).** For native submission, configure the KSeF module as its own documentation
describes: credentials, a connection check in `test`, then the switch to `prod` with the
integration enabled. For vendor submission, set the routing on the invoice ledger's Routing tab.

**Verify.** One invoice submitted in `test` and accepted, before the environment is switched —
or, for vendor submission, one invoice carrying the KSeF number the vendor recorded.

---

## G. Operations that must exist on day one

### G1. Backups, including the assets volume

**Why.** `deploy/README.md` describes a `pg_dump` cron as *recommended* and covers Postgres
only. The Assets Library's local-filesystem adapter writes uploaded files into the
`backend-assets` volume (`deploy/compose.prod.yml`), and nothing backs that up. A restored
database with no files is a catalog of broken images and unreachable invoice PDFs.

**Do (engineer).** Install the off-box `pg_dump` cron, add the assets volume to it, and — the
part that is usually skipped — restore both into a scratch environment once, before go-live.

**Verify.** A restore rehearsal produces a working storefront with images.

### G2. Build the search index after the first catalog load

**Why.** The search index is maintained incrementally on write. Data loaded before the index
existed, or loaded by a path that bypassed the events, is simply not there — the storefront
search returns nothing and no error.

**Do (engineer).** After the client's catalog import completes, run the re-index. On the VPS:

```bash
docker compose --env-file .env -f compose.prod.yml run --rm backend \
  node dist/cli.js search reindex
```

(the built form of what the `search:reindex` package script runs in development —
`dist/cli.js` is the host binary that runs the commands modules declare in their `manifest.ts`; `--list` prints every
one this instance offers). See `docs/docs/modules/search.md`.

**Verify.** Search for a product you know exists and find it; compare the indexed document count
against the product count.

### G3. Tell the backend which proxy may name the client's IP address

**Why.** The client's address reaches the application only through
`X-Forwarded-For`, and the backend believes that header only from a hop it has been
told to trust — otherwise `request.ip` is the host nginx for every request. Three
consequences: the per-IP request limit (G4) becomes one shared bucket for the whole
internet; the IP recorded on security-relevant audit rows — MFA events, admin
impersonation, prompt-action runs — is the proxy, not the actor; and the public
product-feed rate-limit key collapses for unauthenticated callers. This used to be an
open question with no answer in the code; the answer is now a variable.

**Do (engineer).** Confirm the host nginx sets `X-Forwarded-For` and `X-Forwarded-Proto`
(the template in `deploy/nginx.example.conf` already does, with
`$proxy_add_x_forwarded_for`), then set in `deploy/.env` on the VPS:

```bash
TRUSTED_PROXY_HOPS=1
```

One hop, because exactly one proxy sits between the internet and the backend
container. Add one per additional proxy — a CDN in front of the host nginx makes it 2 —
and count it wrong in the *high* direction only at your peril: each extra hop is one
more `X-Forwarded-For` entry the client itself could have written. Where the proxy's
address is fixed and known, `TRUSTED_PROXY_ADDRESSES` takes IPs, CIDR ranges or the
named ranges `loopback` / `linklocal` / `uniquelocal` instead; set one variable or the
other, never both. There is deliberately no value meaning "trust any hop", and the
backend refuses to boot on a value it cannot parse rather than falling back to trusting
nothing — a silent fallback is exactly the state this item exists to end.

**Verify.** After the stack restarts, sign in from a known external address and read back
the MFA or impersonation audit row: the address recorded must be yours, not the proxy's.
A quick negative check is `curl -H 'X-Forwarded-For: 1.2.3.4' https://<API_DOMAIN>/...`
from outside — with one trusted hop, the forged entry is ignored and the address logged is
still yours, because nginx appends its own view of the peer after it.

### G4. Set the request limit to the traffic the storefront carries

**Why.** The backend answers a limited number of requests a minute from one client address,
1000 unless you say otherwise. The storefront's server reads every page it renders from the
backend, so all its visitors and all search engine crawlers count as **one** client. Past the
limit the backend answers `429`, and the pages that need a read fail until the minute is over.

**Do (engineer).** Set the limit in `deploy/.env` on the VPS, as a positive whole number:

```bash
BACKEND_RATE_LIMIT_MAX=12000
```

A starting value is **10 requests per page view × page views a second to carry × 60**. The
12000 above carries 20 page views a second. Pages in the storefront's cache need fewer
requests, so this leaves a margin; raise it for a large catalog that crawlers read all day.
The limit protects the backend from one busy address, so prefer a value that fits to a very
large one, and do not switch it off: `BACKEND_RATE_LIMIT_DISABLED` is for load testing.

`compose.prod.yml` has to pass the variable to the backend container. A file made before
0.117.0 does not: add `BACKEND_RATE_LIMIT_MAX: ${BACKEND_RATE_LIMIT_MAX:-}` beside
`TRUSTED_PROXY_HOPS`.

**Verify.** After the stack restarts,
`curl -sI https://<API_DOMAIN>/api/v1/storefront/sales-channel | grep -i x-ratelimit-limit`
states your value. If it still states 1000, look for a warning about `BACKEND_RATE_LIMIT_MAX`
in the backend's log: a value that is not a positive whole number is not used.

### G5. Size the database connection pool

**Why.** Each backend process opens at most 10 PostgreSQL connections unless you say otherwise.
Orders and quote requests made from carts may use at most 60 % of them at the same time, so the
rest of the shop always has some. An order that waits longer than 10 seconds is refused with
"try again in a moment", and any request that waits longer than 20 seconds for a connection is
answered `503 DATABASE_BUSY`.

**Do (engineer).** Count the backend processes: every web and every worker container, on every
host. Multiply by the pool size. The result has to stay below `max_connections` of PostgreSQL,
100 by default, with about 10 left for migrations, backups and administration. Four processes
with 20 connections each need 80:

```bash
DATABASE_POOL_MAX=20
```

The default is right for a first deployment. Raise it when buyers read that the shop is very busy
or the log shows `DATABASE_BUSY`, and look first for slow queries: a larger pool does not make
them faster. Do not go below 3; the backend warns about it on every start.

`compose.prod.yml` has to pass the variable to the backend container. A file made before 0.118.0
does not: add `DATABASE_POOL_MAX: ${DATABASE_POOL_MAX:-}` beside `BACKEND_RATE_LIMIT_MAX`.

**Verify.** `select count(*) from pg_stat_activity where datname = current_database()` stays below
your total while the shop is in use.

---

## Deliberately not on this list

Each of these was considered and left off, with the reason. If a reason stops holding, the item
moves up.

- **Provisioning the VPS, DNS, TLS, the registry and the compose stack.** Covered by
  `deploy/README.md`, which is the procedure this page assumes has been followed. Duplicating it
  is how the two drift.
- **The coordinated developer-database reset.** It is a developer-workstation procedure. The first production database starts empty and applies
  the chain once; C1 is what covers it.
- **The price-list migration report** — the report that flags rows needing a real
  per-currency value before go-live. It describes migrating a *pre-existing* deployment's
  legacy unit prices. A first deployment has no legacy prices to migrate. It becomes a real item
  the first time a client is migrated onto the platform from something else.
- **Customer deletion retention** (`customers.deletion_retention_days`, default 365) and
  **presence freshness**. The default is safe and does not bite for a year, and the setting is
  editable at any time with no data consequence. It belongs on a GDPR review, not a go-live gate.
- **Per-module integration credentials for modules the client is not using** — PIM and ERP
  connectors, product feeds, newsletter providers, the marketing pixels. There are dozens of settings whose default
  is an empty string; every one of them is inert until its module's capability is switched on.
  E1 is the item that decides which of those exist at all; listing each credential here would be
  a settings dump, not a checklist.
- **Meilisearch, Redis and Postgres tuning.** Capacity work, not correctness work, and the
  single-VPS sizing note in `deploy/README.md` covers the floor.
- **A module rename or a stuck lifecycle lock.** Incident procedures, not go-live steps; the
  runbook is `docs/docs/operations/runbooks/module-lifecycle-stuck-lock.md`.
- **Client-specific integrations** — the ERP or WMS connection, API keys, webhook subscriptions.
  Real work, and it is project scoping rather than a platform go-live gate: nothing in the
  platform is wrong until the client asks for one.
- **Anything a static check already refuses.** If CI can fail on it, it is not an item here — that
  is the whole design of the repository's check inventory.

---

## When the no-deployment licence closes

On the day the first deployment carries a client's data, the "nothing can break yet" licence
stops applying. From then on: renaming an applied migration class needs a rename map again, a
permission gate cannot change without a grant path, and a contract change needs the usual
versioning discipline. This page is where the consequences were paid.
