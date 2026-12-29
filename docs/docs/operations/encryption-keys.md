---
title: Encryption keys and re-encryption
description: How encrypted values name the key they were written under, how the two encryption keys and their previous-key lists are configured, how to rotate a key with the reencrypt-secrets commands, and what to back up.
sidebar_label: Encryption keys
---

# Encryption keys and re-encryption

The platform stores some values encrypted with AES-256-GCM: secret settings, the secret fields of
credential configurations, the stored copy of each product feed's link token, the e-mail address
kept with the proof of an anonymised customer's consent, and every enrolled second-factor (TOTP)
secret. They sit under two keys, each set in the backend's environment. This
page explains how a stored value names its key, how the keys are configured, how to change a key
and re-encrypt what is stored, and what to back up.

For the release that introduced key ids and the current storage formats, see
[Rotating the encryption keys](../upgrading-an-instance/0.115.0.md#after-0-115-0-rotating-encryption-keys)
in the 0.115.0 upgrade notes. This page is the standing reference; the upgrade notes describe that
one upgrade.

## What is stored under which key {#stores}

| Key | What it encrypts | Where it is stored | Re-encrypted by |
| --- | --- | --- | --- |
| `SETTINGS_SECRET_ENCRYPTION_KEY` | Secret settings, platform-wide and per sales channel | `settings.global_value`, `setting_values.value` | `settings reencrypt-secrets` |
| `SETTINGS_SECRET_ENCRYPTION_KEY` | Secret fields of credential configurations | `credential_configurations` | `settings reencrypt-secrets` |
| `SETTINGS_SECRET_ENCRYPTION_KEY` | The stored copy of each product feed's link token | `product_feeds` | `settings reencrypt-secrets` |
| `SETTINGS_SECRET_ENCRYPTION_KEY` | The e-mail address kept with the proof of an [anonymised customer's consent](../modules/customer_accounts.md#consent-proofs) | `customer_communication_consent_proofs.address_envelope` | `settings reencrypt-secrets` |
| `MFA_SECRET_ENCRYPTION_KEY` | Every enrolled TOTP secret, administrators' and customers' alike | `mfa_enrolments.secret_ciphertext`, `secret_iv`, `secret_auth_tag` | `mfa reencrypt-secrets` |

Secret settings are a kernel store (`packages/platform/src/kernel/settings/`); the `settings`
module declares their command because it owns settings administration. The second-factor secrets
belong to the `mfa` module. The administrator screens of the
`admin_users` module only report whether `MFA_SECRET_ENCRYPTION_KEY` is configured; they store no
ciphertext of their own.

Four modules store values under `SETTINGS_SECRET_ENCRYPTION_KEY`, and one command re-encrypts them all:
`settings reencrypt-secrets` covers the secret settings and the values that `credentials`,
`product_feeds` and `customer_accounts` register with it.

## How a stored value names its key {#key-id}

Every value written today records the **key id** of the key it was written under.

- **The id is derived, not configured.** It is the first 8 hex characters of the SHA-256 of the
  raw 32-byte key (`encryptionKeyId` in `packages/platform/src/kernel/crypto/encryption-key-ring.ts`).
  There is no variable to keep in step with the key, and two deployments holding the same key
  compute the same id. The id names a key without revealing it.
- **Where it is recorded:**
  - a secret setting, credential field or feed token is a JSON envelope whose `kid` field is the
    key id, for example `{"v":2,"alg":"aes-256-gcm","kid":"…","iv":"…","ct":"…","tag":"…"}`;
  - a second-factor secret starts its `secret_ciphertext` bytes with the 12-character prefix
    `v3:<key id>:`.
- **The format version** also says what the value is bound to. Each value written today opens
  only at the place it is stored:
  - a secret setting (`v: 2`) — the setting, and the platform-wide value or one sales channel's
    row;
  - a credential field (`v: 2`) — the credential configuration's row and the field's key;
  - a feed token (`v: 2`) — the feed's row;
  - a second-factor secret (`v3`) — its enrolment.

  A value copied anywhere else fails to decrypt exactly as a damaged value does. Older formats
  (`v: 1` envelopes, `v2:` prefixes, and values with no key id at all) are bound to nothing and
  still read.
- **Saving a value again re-encrypts it for its new place.** The admin's own flows never copy a
  stored ciphertext: a duplicated feed gets a token of its own, and a credential or secret setting
  entered again is encrypted for the row it is saved in.

To compute the id of a key you hold, for example to find which of your stored keys a message
names:

```bash
printf '%s' "<base64 key>" | base64 -d | sha256sum | cut -c1-8
```

### How a reader picks the key {#key-selection}

The reader holds a **key ring**: the current key and the previous keys (see
[Configuring the keys](#configuring)).

- A value **with** a key id is decrypted under exactly the key with that id, current or previous.
- A value **without** a key id (written before key ids existed) is tried under the current key,
  then under each previous key in the order listed; the GCM authentication tag decides which one
  opens it.
- A value whose key id matches **no** configured key is refused with `EncryptionKeyUnknown`
  (`ENCRYPTION_KEY_UNKNOWN`). Its message names the id and the variable to fix:

  ```text
  A stored value was encrypted under key id "<id>", which is neither SETTINGS_SECRET_ENCRYPTION_KEY nor any key in SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS. Add the key whose id is "<id>" to SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS and restart.
  ```

  No other key is tried. What the refusal means for each store:
  - **secret setting** — the read of that setting fails, so a module configured through it stops
    working;
  - **credential field** — resolving that credential configuration fails;
  - **feed token** — the admin shows the feed's link masked; the feed itself keeps serving at the
    link its consumers already have. Rotate the token to show a link again;
  - **second-factor secret** — the code cannot be checked, so that account cannot complete
    second-factor sign-in.

Every new value is written under the current key only.

## Configuring the keys {#configuring}

| Variable | Declared in | Value |
| --- | --- | --- |
| `SETTINGS_SECRET_ENCRYPTION_KEY` | `packages/platform/src/env/index.ts` | The current key: 32 random bytes, base64 |
| `SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS` | `packages/platform/src/env/index.ts` | Previous keys, comma-separated, each in the same form |
| `MFA_SECRET_ENCRYPTION_KEY` | The `mfa` module's manifest | The current key: 32 random bytes, base64 |
| `MFA_SECRET_ENCRYPTION_KEY_PREVIOUS` | The `mfa` module's manifest | Previous keys, comma-separated, each in the same form |

- Generate a key with `openssl rand -base64 32`.
- Leave both `_PREVIOUS` variables empty except during a rotation. Whitespace around each entry is
  trimmed and empty entries are ignored.
- The backend and every worker process read the variables at start, so a change takes effect on
  restart. `deploy/compose.prod.yml` passes all four to the backend, and
  `deploy/.env.prod.example` lists them.
- A key that does not decode to 32 bytes is refused. For the current key the message is
  `SETTINGS_SECRET_ENCRYPTION_KEY is misconfigured — it must decode to 32 bytes (got N)…` or
  `MFA_SECRET_ENCRYPTION_KEY must decode to 32 bytes (got N).`; for a previous key it names the
  `_PREVIOUS` variable.
- Listing the current key again in `_PREVIOUS`, or one key twice, is harmless. Two **different**
  keys with the same key id are refused with a message asking for a new key, because the reader
  could not tell them apart.

What happens when a current key is absent, and how production checks the keys at boot, is in
[B1. Generate every secret freshly for this deployment](../deployment/first-deployment-checklist.md#b1-generate-every-secret-freshly-for-this-deployment).

**Setting a new current key on its own re-encrypts nothing.** Without the old key in `_PREVIOUS`,
every value written under it is refused as described above.

## Rotating a key {#rotating}

The order is always: **back up, add the new key while keeping the old one readable, re-encrypt,
verify, then retire the old key.** The steps below rotate `SETTINGS_SECRET_ENCRYPTION_KEY`; for
`MFA_SECRET_ENCRYPTION_KEY`, take the same steps with the `MFA_` variables and the
`mfa reencrypt-secrets` command alone. The two keys are independent and can be rotated at
different times.

1. **Back up the current key and the database** (see [What to back up](#backups)).
2. **Generate the new key**: `openssl rand -base64 32`. Store it where you keep the current one
   before you set it anywhere.
3. **Make the new key current and move the old one to the previous list**, in the environment the
   backend and its workers read:

   ```bash
   SETTINGS_SECRET_ENCRYPTION_KEY=<new key>
   SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS=<old key>
   ```

   If an earlier rotation has not finished, keep its keys in the list as well, comma-separated.
4. **Restart every backend and worker process.** From then on every new value is written under the
   new key, and values under the old key still read.
5. **Count, then re-encrypt.** Run the command with `--dry-run` first, then without it (how to
   run a command where your instance lives: [Running the commands](#running)):

   ```bash
   pnpm run cli settings reencrypt-secrets --dry-run
   pnpm run cli settings reencrypt-secrets
   ```

6. **Verify.** Run the command a second time. In every report *re-encrypted* and *unreadable* must
   print `0`, and the command must exit `0`. If anything is *unreadable*, see
   [When a value is unreadable](#unreadable); do not go on until it is resolved.
7. **Retire the old key.** Empty `SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS` and restart every
   backend and worker process. Every stored value now reads under the new key alone. Keep the old
   key wherever you keep backups taken before step 5 (see [What to back up](#backups)).

`settings reencrypt-secrets` also drops the shared settings-cache entries of the setting codes it
re-encrypted. A running process may still hold a copy in memory until the restart in step 7, which
is one more reason not to skip that restart.

## The `reencrypt-secrets` commands {#commands}

There is one command for each key: `settings reencrypt-secrets` and `mfa reencrypt-secrets`. Both share
one implementation in `packages/platform/src/kernel/crypto/reencryption.ts` and accept the same
arguments:

```text
<module> reencrypt-secrets [--dry-run] [--batch-size=<n>]
```

| Argument | Effect |
| --- | --- |
| `--dry-run` | Counts what a run would do and writes nothing |
| `--batch-size=<n>` | Rows loaded and committed per batch; a positive integer, default `500` |
| `--help` | Prints the command's usage text and exits `0` |

Any other argument is refused: `Unknown argument: <arg>. Accepted: --dry-run, --batch-size=<n>.`

| Command | What it runs |
| --- | --- |
| `settings reencrypt-secrets` | `packages/platform/src/kernel/settings/secret-reencryption.ts` for the secret settings, then every store registered in `secretReencryptionRegistry` |
| `mfa reencrypt-secrets` | The second-factor secrets of the `mfa` module |
| `credentials reencrypt-secrets`, `product_feeds reencrypt-secrets` | The former names of `settings reencrypt-secrets`. Each runs that command with the same arguments and says so. They will be removed in the next release |

A module that keeps values of its own under `SETTINGS_SECRET_ENCRYPTION_KEY` registers a
`SecretReencryptionStore` in `secretReencryptionRegistry` from a boot hook; the command then covers
them.

### Running the commands {#running}

| Where | How to run it |
| --- | --- |
| An instance's root (built with `endora new` or the installer) | `pnpm run cli <module> reencrypt-secrets` |
| A checkout of this repository | `pnpm --filter backend run cli -- <module> reencrypt-secrets` |
| A host running `deploy/compose.prod.yml` | `docker compose --env-file .env -f compose.prod.yml run --rm backend node dist/cli.js <module> reencrypt-secrets` |

`pnpm run cli --list` lists every command the instance offers. The command reads the keys from the
same environment variables as the backend, so run it with the environment the backend runs with.

### What a command does {#what-it-does}

- It walks each table in id order, one batch at a time, and judges each stored value:
  - **already current** — left alone: a value in the current format under the current key;
  - **re-encrypted** — decrypted under the key its id names (or, without an id, under the first
    key that opens it) and encrypted under the current key;
  - **unreadable** — left exactly as stored.
- Every command writes the current format, bound to where the value is stored, and verifies each
  value by decrypting it again before storing it. It reports a value as *unreadable* when no
  configured key opens it, or when its new value does not decrypt back to the same plaintext.
- A value in an older format is re-encrypted even when it is already under the current key, so the
  first run after an upgrade can report *re-encrypted* with no key change.
- `settings reencrypt-secrets` also encrypts a secret setting that still stores plain text, as the
  boot backfill in `packages/platform/src/kernel/settings/plaintext-secret-backfill.ts` does. An
  empty value is skipped and not counted. For secret settings, the platform-wide values are handled
  in one batch; `--batch-size` applies to the per-channel rows.
- After the secret settings, `settings reencrypt-secrets` prints the same report for every other store it
  covers. A store whose module is switched off is named and left as it is, and the command exits `1`: keep
  the previous key until the module is on and the command has run again.
- A feed with no stored token, and a proof kept without an address, are skipped and not counted.
- Each batch is committed before the next one is loaded. There is no transaction around the whole
  run.

**Idempotent and resumable.** A value the command counts as *already current* is left
alone, so a second run re-encrypts nothing. If a run stops part-way, the batches it committed stay
committed; run the command again and it continues with what is left.

### What a command prints {#output}

Three counts, under a line naming the current key id:

```text
Stored secret setting values, current key id <id>:
  re-encrypted:    <n>
  already current: <n>
  unreadable:      <n>
```

The subject is `secret setting values`, `secret credential fields`, `feed tokens`,
`e-mail addresses of consent proofs` or `second-factor secrets`. A dry run prints one line above it:
`Dry run: the counts below are what a run would do; nothing was written.`

Each unreadable value adds an indented line naming where it is stored and why:

| Values | Location |
| --- | --- |
| Secret settings | `setting <code> (global value): …` or `setting <code> (value <row id>): …` |
| Credential fields | `configuration <code> (field <field>): …` |
| Feed tokens | `feed "<name>" (<id>): …` |
| Consent proofs | `consent proof <id>: …` |
| Second-factor secrets | `enrolment <id>: …` |

The reason after the colon is one of:

- `written under key id "<id>", which is not configured`
- `does not decrypt under the key with id "<id>"`
- `records no key id and no configured key decrypts it`
- `its re-encryption under the key with id "<id>" does not read back`
- `its location cannot be bound: …` (credentials and product feeds: a value stored where nothing
  can be bound to it, such as an empty field key; the run carries on)

### Exit codes {#exit-codes}

| Code | Meaning |
| --- | --- |
| `0` | Every value is current or was re-encrypted; nothing is unreadable |
| `1` | At least one value is unreadable — also on a dry run, so a dry run finds them before anything is written |
| `1` | The current key variable is not set (`<VARIABLE> is not set: there is no current key to re-encrypt under.`), an argument was refused, or the run failed |
| `1` | `settings reencrypt-secrets` only: a module that keeps values under the key is switched off, so they were left as they are |
| `3` | The module that declares the command is switched off in this instance, so its commands do not run |

A module that is switched off keeps its stored values under whatever key they were written with.
Switch it on for the run, or keep the previous key in `_PREVIOUS` until you do.

### When a value is unreadable {#unreadable}

- **`written under key id "<id>", which is not configured`** — the key with that id is in neither
  variable. Find it among your stored keys (compute each one's id as shown in
  [How a stored value names its key](#key-id)), add it to the `_PREVIOUS` variable, restart and run
  the command again.
- **`does not decrypt under the key with id "<id>"`** or **`records no key id and no configured key
  decrypts it`** — the value is damaged, was copied from somewhere else, or was written under a key
  you no longer hold. It cannot be recovered by re-encryption: enter the value again (a secret
  setting or credential field is saved again through the admin), rotate the feed's token, or reset
  the account's second factor so its holder enrols again.

## What to back up {#backups}

- **The keys themselves, before anything else.** Store `SETTINGS_SECRET_ENCRYPTION_KEY` and
  `MFA_SECRET_ENCRYPTION_KEY` outside the server, separately from the database backups. Store a new
  key there before you set it in the environment.
- **The database, before re-encrypting.** Take a backup before step 5 of a rotation, and before the
  first run of any `reencrypt-secrets` command after an upgrade. A release
  older than the one that wrote the current format cannot read it, so that backup is also what makes
  a rollback possible.
- **The old key, for as long as you keep backups taken before it was retired.** A backup holds
  values under the key that was current when it was taken. Restoring it needs that key, in the
  current variable or in `_PREVIOUS`.
- **What a lost key costs.** Nothing can decrypt a value without the key it was written under:
  - every secret setting and credential field under it must be entered again;
  - every feed link shows masked until its token is rotated;
  - every second-factor secret under it can no longer be checked, so each affected account needs
    its second factor reset. If `MFA_SECRET_ENCRYPTION_KEY` is removed altogether, the backend
    logs at every boot how many enrolments cannot be checked. Removing the key turns off
    second-factor sign-in for those accounts; re-enrol them after restoring a key.
- **Plain text in older backups.** When the boot backfill encrypts a secret setting that was stored
  as plain text, it logs the setting codes. Rotate or expire backups and Redis snapshots taken
  before that boot according to your retention policy, and consider replacing the logged values.
