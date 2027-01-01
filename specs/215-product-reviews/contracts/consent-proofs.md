# Contract: the proof archive of e-mail consents (`customer_accounts`, issue #3020)

Extends `communication-consents.md` (the register). The issue's design stands; this contract settles what it
left open. Rulings given before it: the key is the platform's `EncryptionKeyRing` over
`SETTINGS_SECRET_ENCRYPTION_KEY` / `_PREVIOUS`, and no new variable is added; the **existing**
`settings reencrypt-secrets` covers the archive, so there is no second command; withdrawn consents of existing
accounts are unchanged; accounts anonymised before the upgrade have no proof; the code is `customer_accounts`'.

## 1. Storage: `customer_communication_consent_proofs` (`CustomerCommunicationConsentProof`, `@GlobalEntity()`)

A new migration owned by `customer_accounts` (`pnpm --filter backend run migration:new -- --module customer_accounts`,
then `composer:generate`). It adds no foreign key and moves no data, because the accounts anonymised before the upgrade have no consents left.

| Column | Type | Null | Rule |
| --- | --- | --- | --- |
| `id` | uuid | no | PK; **the consent's own id**, so the grant and withdrawal audit entries of the consent stay joinable to its proof |
| `purpose_code` | varchar(96) | no | as on the consent |
| `sales_channel_id` | uuid | no | by value; the channel the consent was given on |
| `granted_at` | timestamptz | no | |
| `source` | varchar(16) | no | `check (source in ('checkout','account'))` |
| `language` | varchar(35) | no | |
| `sender_name` | varchar(200) | no | empty on a pre-amendment row, as stored |
| `text`, `notice` | text | no | as shown, ≤ 2 000 each |
| `privacy_policy_url` | text | no | as linked (part of what was shown) |
| `provenance_kind`, `provenance_id` | varchar(32), uuid | yes | set together; e.g. `order` + the order's id |
| `ended_at` | timestamptz | no | withdrawal time, or the anonymisation time for a consent still active then |
| `ending` | varchar(16) | no | `check (… in ('email_link','account','sender_changed','anonymized'))` |
| `last_email_at` | timestamptz | yes | |
| `address_envelope` | jsonb | yes | §3; `null` = no key was configured when the proof was archived |
| `archived_at` | timestamptz | no | |
| `delete_after` | timestamptz | no | §6, computed once at archiving |

Indexes: `(delete_after)`; `(provenance_kind, provenance_id) where provenance_id is not null`. No account or
organization column; only `address_envelope` is ever updated (§7). `text_hash` is not kept: it derives from the texts.

**Tenancy.** `@GlobalEntity()` is the only classification a row with no account and no organization can carry
(`@CustomerScoped` requires `customerAccountId`). The precedents are `email_deliveries` and
`return_guest_verifications`. Because no filter limits the table, the reach rule is enforced in the service:
the lookup runs only when `orgConstraintFor().kind === 'all'` (`@endora-commerce/platform/tenancy`). An
administrator with a narrower scope, such as a sales representative, gets `403
COMMUNICATION_CONSENT_PROOF_SCOPE_REFUSED` even when holding the permission. That is the filter's own rule
(*"a row with no organization is in nobody's reach"*), applied by hand. Anonymisation and the job run under the
system scope, and re-encryption runs in the CLI's system scope. The table is not part of the organization merge.

**Only four places name the entity**: the anonymize Command (insert), `ConsentProofService` (lookup), the retention
Command (delete) and the re-encryption store. A unit test lists every file that imports the entity and fails if
any other file does. That is how "nothing can send from it" is enforced: `state`, `activeAmong`, `withdrawalToken`,
`emailSent`, `history`, `listOwn` and both link routes never read the table.

## 2. Archiving: inside `customer_account.anonymized`

The anonymize Command (`commands/customer-account-anonymize.command.ts`) does this **only on the transition
branch** and in the same transaction. The account row is locked, and a grant takes the same lock.

1. It reads `row.email` **before** the scrub overwrites it and applies `normalizeEmailAddress`.
2. It loads every consent of the account. For each one it inserts a proof row with the same id and the columns
   copied over. A consent nobody withdrew gets `ended_at = anonymizedAt` and
   `ending = 'anonymized'`; for one that was withdrawn they are its `withdrawn_at` and `withdrawal_source`. Then `address_envelope = seal(address, id)` (§3) and `delete_after` (§6).
3. It runs `nativeDelete` on the consents, as today.

A rollback leaves no proof and no scrub. The audit state stays list-1 only. `before.communicationConsentCount`
keeps its meaning (how many consents left the register), and the Command adds `before.consentProofAddress:
'encrypted' | 'not_kept'`. **`consentProofAddress` must be added to `CUSTOMER_ACCOUNT_AUDIT_KEEP_KEYS`**
(`packages/contracts/src/customer-accounts.ts`), or a later history re-redaction (#3585) erases it. A configured
key that cannot be used (`EncryptionKeyInvalid`) **throws** when the account has consents; without any, no key is
asked for. The account stays due, and the sweep logs it and
retries it on the next tick (`customer-deletion-service.ts`, `sweep`). An unusable key is a misconfiguration,
not the documented "no key" state, so it must not silently lose the address. The residue branch archives
nothing, because those consents went with the first scrub.

## 3. The envelope (no new platform export)

The module owns `services/consent-proof-address-codec.ts`, built the way `product_feeds/…/token-secret-codec.ts` is.
It is AES-256-GCM through `EncryptionKeyRing`, and the stored shape is the same as `SecretEnvelopeV2` /
`FeedTokenEnvelopeV2`: `{ v: 2, alg: 'aes-256-gcm', kid, iv, ct, tag }`, with `kid` required. Nothing ever
writes a `v: 1` envelope and nothing ever reads one. The AAD is `customer_communication_consent_proofs:<id>:address`,
so an envelope copied to another row does not open and counts as unreadable. Every name the codec needs is
already on `@endora-commerce/platform/kernel`: `EncryptionKeyRing`, `ENCRYPTION_KEY_ID_RE`, `unreadableReason`,
`parseEncryptionKeyList`, `reencryptInBatches`. The keys are read from `process.env`
(`SETTINGS_SECRET_ENCRYPTION_KEY`, `_PREVIOUS`) in `backend/index.ts` at each use, so that an unusable key refuses
there and does not stop the boot. That is the `credentials` precedent (`credentials/src/backend/index.ts`). It is a platform-declared input, so
the manifest declares no `env` (`check:env-inputs`, `module-declares-a-platform-input`). The kernel's
`secret-value-codec.ts` is **not** reused: its `SecretValueLocation` is a closed union of settings tiers, and
adding a tier would put a module's row on the platform surface.

## 4. Lookup: Command, routes, permission

**Permission.** `communication_consent_proofs:read`, labelled "Look up proofs of e-mail consents" (`adminRoles.permission.…` in
`customer_accounts/i18n/{en,pl}.json`). It is not added to any seeded role. A role holding `*`, such as the locked
bootstrap `platform_admin`, holds it by definition (`admin-role-service.ts` normalises `*` to full access). Every
lookup is audited, so that is accepted rather than adding a platform-wide "excluded from the wildcard" concept.

| Method | Path | Answer |
| --- | --- | --- |
| `GET` | `/api/v1/admin/communication-consent-proofs/search-options` | `{ data: { byAddress: boolean, byOrder: boolean } }`. `byAddress` is whether a key is configured; `byOrder` is `effectiveState.isPresent('orders')`. `private, no-store` |
| `POST` | `/api/v1/admin/communication-consent-proofs/lookup` | body `{ by: 'address', address } \| { by: 'order', orderNumber }` plus `reason` (§4.1). `200 { data: { proofs: ConsentProof[] (≤ 100, newest closing first), truncated, unreadable, withoutAddress } }`, `private, no-store` |

Both routes are gated by `preHandler: requireAdmin('communication_consent_proofs:read')`, then by the scope rule
(§1). The Zod schemas live in `packages/contracts/src/communication-consents.ts`. `ConsentProof` returns every
column of §1 except `address_envelope`, plus `addressKept: boolean`. **The address never appears in any response**,
and it travels only in a POST body, never in a URL. Error codes, which go in the manifest `errorCodes` with
sentences in both bundles: `COMMUNICATION_CONSENT_PROOF_SCOPE_REFUSED` (403);
`COMMUNICATION_CONSENT_PROOF_ADDRESS_SEARCH_UNAVAILABLE` (422, no key); `…_ORDER_SEARCH_UNAVAILABLE` (422,
`orders` absent); a malformed body (400); `429` from a per-route limiter of 10 lookups a minute per administrator;
`COMMUNICATION_CONSENT_PROOF_SEARCH_BUSY` (429) while another search by address runs in the process.
Rows a configured key cannot open are **counted, never an error**: `unreadable: n`, and the screen warns that the
result may be incomplete. `withoutAddress` counts the proofs that only an order search can find.

**By address.** The service walks `address_envelope is not null` in id order, 1 000 rows a batch, in the process.
Each batch awaits the database, which yields the event loop. It opens each envelope and compares it with
`normalizeEmailAddress(input)`. The cost is measured at 100 000 rows
(§8). If the budget fails, the result goes back to the architect, and no blind index is added without a new ruling.
**By order.** `customer_accounts` cannot depend on `orders` (`orders` depends on it). It therefore declares a
`nonBindingDependencies` entry `{ moduleId: 'orders', name: 'orderReadPort', kind: 'degrades-without' }`
(the `mfa` precedent), probes presence first and then resolves `lazyPort<OrderReadPort>`.
`findIdsByBusinessId(n)` answers the orders with exactly that number, whatever its case. The proofs then come from
`provenance_kind = 'order'` and those orders' ids. An unknown number answers an empty list.

### 4.1 `communication_consent_proof.lookup` (Command, audit only)

The search runs first. The Command then records it, and **the answer is sent only after its entry commits**. A
failed audit write therefore discloses nothing.

| Object type | Object id | Actor | `after` (list 1 only; `before: null`) |
| --- | --- | --- | --- |
| `communication_consent_proof_lookup` | a fresh uuid | the administrator | `reason`, `searchedBy: 'address'\|'order'`, `orderIds` (order search only), `proofIds` (sorted, ≤ 100), `truncated`, `unreadable` |

**The reason is a closed code, not free text**: `customer_request`, `complaint`, `authority_request` or
`legal_claim`, labelled in both bundles. Free text is list 2 of `specs/conventions/audit-state.md`, and a free
reason field is exactly where an operator would type the address searched for, which `audit_log:read` holders would then read.
The searched address, the order number and any value from §1 are never in the entry. The entry has no
`auditReferenceRegistry` link target.

## 5. Screen (`customer_accounts/src/admin`)

- The route is `/communication-consent-proofs` (`requiredPermission: 'communication_consent_proofs:read'`).
  There is **no sidebar entry**. The palette action `open-communication-consent-proofs` (icon `ShieldCheck`,
  keywords `consent, proof, gdpr`, `entryApiRoute` pointing at the `search-options` GET) covers the route for
  `palette-coverage`.
- **Form**: *Search by* (address | order number), one input (`autocomplete="off"`, the value kept only in
  component state, never in the URL or in storage), *Reason* (select, required) and one primary *Search* button.
  No list and no export.
- **States**: loading (`aria-busy`, button disabled); *No proof found*; results as read-only cards in the
  `ConsentsPanel` layout, each with *Kept until* (`delete_after`) and *Address kept: encrypted / not kept*;
  `unreadable > 0` as a warning; `withoutAddress > 0` as information; `truncated`; and the error codes of §4
  with their sentences. `byAddress: false` disables that option and says the proof is kept without the address
  and can be found by its order only. `byOrder: false` says order search needs the Orders module.

## 6. Retention job: `customer_accounts`' own worker

`customers` can be switched off and `customer_accounts` cannot, so retention must not depend on `customers`'
anonymisation sweep. `workers/consent-proof-expiry-worker.ts` follows the pattern of
`customers/…/anonymization-sweep-worker.ts`: a BullMQ Job Scheduler `customer_accounts.consent-proof-expiry`
running once a day with no job data, started only when `processRunsWorkers && moduleQueueRedis`, attached with
`ctx.worker`. The idle tick asks `anyRowExists` (`services/scheduled-work-probe.ts`) about `"delete_after" <= now`
outside any scope. When there is work it calls `enterSystemScope('customer_accounts: delete consent proofs past their retention')`
and handles batches of 500 in id order until a short batch comes back. Each proof runs its own Command:

| Action | Object | Audit `before` | Declared erasure |
| --- | --- | --- | --- |
| `communication_consent_proof.expired` | `customer_communication_consent_proof` / proof id | `purposeCode`, `endedAt`, `lastEmailAt`, `deleteAfter` | yes: manifest `erasureActions`, grant from `ctx.erasureGrant`, so a catch-all `admit` freeze cannot hold retention (D-296.11) |

A proof that fails stays due and is retried on the next tick, and the tick throws once at the end, naming the ids.

**`delete_after`** comes from a pure function `consentProofDeleteAfter(endedAt, lastEmailAt)`. Let
`t = max(endedAt, lastEmailAt ?? endedAt)` and `Y = UTC year of (t + 14 h)`. Then
`delete_after = Y+7-01-01T12:00:00Z`, which is the end of year `Y+6` at UTC−12. The year is read on the
calendar furthest ahead (UTC+14) and the end on the one furthest behind (UTC−12), so **no time zone sees the
proof deleted early**. The cost is that a proof closed in the last 14 h (UTC) of a year is kept one year longer,
and deletion comes at most about 1.5 days late. No setting and no shop time zone is involved, and the platform
has none for this purpose (`analytics.reporting_time_zone` is for reports). Since issue
#3938 the six years are the default of the setting `customer_accounts.kept_data_retention_years`, read when the
proof is archived: with `n` years `delete_after = Y+n+1-01-01T12:00:00Z`.

## 7. Re-encryption: `settings reencrypt-secrets` covers contributed stores

- **`settings` owns a contribution registry**: container name `secretReencryptionRegistry`, an ordinary
  `ctx.di.register`. It is not a gated port, because a contribution is a push, the same as
  `settingWriteValidatorRegistry`. The interface goes in `packages/contracts/src/settings.ts`:

  ```ts
  export interface SecretReencryptionRegistryPort { register(store: SecretReencryptionStore): void }
  export interface SecretReencryptionStore {
    contributorModuleId: string;
    /** Plural noun for the report, e.g. 'e-mail addresses of consent proofs'. */
    subject: string;
    reencrypt(options: { dryRun: boolean; batchSize: number }): Promise<{
      keyId: string;
      counts: { reencrypted: number; alreadyCurrent: number; unreadable: number };
      unreadable: readonly string[]; // `consent proof <id>: <reason>` — never a value
    }>;
  }
  ```
- `customer_accounts` registers its store from `ctx.onBoot` (it already depends on `settings`). The store walks
  `address_envelope is not null` with `reencryptInBatches`, re-seals each value bound to its id and keeps the stored
  value when it cannot be read. The pass is `command-coverage-ignore`, like `reencryptSecretSettings`.
- `settings/src/backend/cli/reencrypt-secrets.ts` runs its own pass, then every store whose contributor is present
  (filtered by `settingsModulePresence`), printing one `formatReencryptionReport` block each. It exits 1 if any
  block counts an unreadable value, and names a store it skipped because its module is off, exiting 1 too, so that
  the previous key is not removed too early. **This works in the CLI**: `backend/src/cli.ts` composes with `composeApp`,
  which runs `runBootHooks()` (`compose-app.ts`) before `contextFor` is handed to the command. Its `help` gains
  one generic sentence ("…and the stores other modules register under the same key"), because help is printed
  before anything is composed.
- `credentials` and `product_feeds` keep their own commands; moving them into the registry is a follow-up issue.

## 8. Tests, traced to the issue's *Done when*

| Done when | Test |
| --- | --- |
| Anonymising keeps the proofs; no sender or link reaches them | `backend/test/contract/customer_accounts/consent-proofs.contract.test.ts`: an active and a withdrawn consent → soft-delete → `sweep()` → two proofs with every column of §1, the active one closed `anonymized` at `anonymizedAt`, register empty; `activeAmong` is empty and `withdrawalToken` is `null`; a token sealed before → `withdraw` and `withdraw/check` answer `204`, the proof is unchanged, no audit entry; the anonymize entry carries `consentProofAddress` and passes `expectNoAuditValues` with the address as sentinel; the no-key variant stores `address_envelope: null`; a forced failure after the insert rolls back both. Unit: the import list of the entity (§1); the codec (AAD binding, `kid`, a moved envelope does not open) |
| Lookup by address and by order, after a key change, audited without the address | the same file: `403` without the permission; `403 …SCOPE_REFUSED` for a sales-rep scope; `422` for each unavailable case; found by address (case folded) and by order number; `no-store`; `429`; one `communication_consent_proof.lookup` entry whose state keys ⊆ §4.1, sentinel address and order number absent from the whole entry. Integration: archived under key A → current B with A as previous → found; `settings reencrypt-secrets` prints the proof block (`re-encrypted: 1`) → found with B alone; with neither key, `unreadable: 1` and the CLI exits 1. Perf: `backend/test/perf/customer_accounts/consent-proof-lookup.bench.ts` at 100 000 rows, result recorded in the PR |
| The job deletes exactly the due proofs, on both sides of the year turn | Unit `consentProofDeleteAfter`: `2026-12-31T09:59:59Z` → `2033-01-01T12:00Z`; `2026-12-31T10:00:00Z` → `2034-01-01T12:00Z`; a later `lastEmailAt` decides. Integration: proofs due one second before and after `now` → only the due ones go, one `…expired` entry each; an idle tick writes no `tenant.escape_hatch` row |
| The 0.117.0 warning is replaced, in English and Polish | `customers/i18n/{en,pl}.json` (`detail.confirm.delete.message`, `settingLabels.customers.deletion_retention_days.description`), the setting's `description` in `customers/src/manifest.ts`; `registered-bundles-shape` and the docs-i18n check |

## 9. Text and documentation

- **Dialog** (static text, because the key state is a deployment fact and the dialog has no route for it): the proof
  of the customer's e-mail consents is kept for the shop's period (§6) after the end of the year of its withdrawal or last
  e-mail. The address is kept encrypted when an encryption key is configured, and otherwise not kept at all.
  Nothing is ever sent from it. The setting's description says the same in one line.
- **Docs, en with the pl cache under `docs/i18n/pl/`**: `customer_accounts/docs/customer_accounts.md`
  (§ consents, around lines 431–466 and 503: the archive, the lookup, the permission and the wildcard,
  **that a proof is still personal data, so an anonymised account is not fully anonymous until its proofs are
  deleted**, and that accounts anonymised before the upgrade have no proof); `customers/docs/customers.md` lines 199–200;
  `docs/docs/operations/encryption-keys.md` (a `#stores` row for `customer_communication_consent_proofs.address_envelope` under
  `settings reencrypt-secrets`, `#commands`). The upgrade note is posted on the pull request, for the release's own page. Changesets for
  `contracts`, `settings`, `customer_accounts` and `customers`.

## 10. Amendments to `communication-consents.md`

- Lines 14–15: add "Amended 2026-12-28 (issue #3020): §3's withdrawal row and §6; the archive is `consent-proofs.md`."
- Line 171 (§3, `withdraw`): "**row gone** — deleted with its account, or by anonymisation (§6)" becomes
  "**row gone** — moved to the proof archive by anonymisation (§6), which this route never reads".
- Lines 256–262 (§6) are replaced: anonymisation moves the account's consents to `consent-proofs.md` §2 in the same
  write, closing an active one with `anonymized`. The proof is deleted by §6 of that contract. The dialog,
  the setting and the documentation say so instead of warning.
