# Feature Specification: Opt-in Instance Usage Reports

**Feature Branch**: `feat/211-install-telemetry`
**Created**: 2026-12-13
**Status**: Draft. Owner decisions of 2026-12-13 recorded (*Clarifications*). Open questions in
*Open questions*.
**Input**: The maintainers want to know whether and where Endora Commerce instances are installed
and kept running: the platform version, an instance identifier, the country and the public shop
address, and the installed modules. An instance sends this only when the person installing it
has said yes in the install wizard. It sends every 2 weeks for the first 3 months, then monthly.

## Context

Measured on `origin/master` (2026-12-13).

- **Today the platform sends nothing out.** It has no telemetry, no update check and no instance
  identifier. The storefront sets `NEXT_TELEMETRY_DISABLED=1`. This feature is the first outbound
  call the platform makes on its maintainers' behalf, so it must be off unless someone turns it
  on, visible, and easy to switch off.
- **The install wizard** (`packages/cli/src/install/wizard.ts`, `specs/125-first-mile-install/`
  §6, D-269) asks only when a human can answer: both descriptors are TTYs, there is no
  `--non-interactive` or `--dry-run`, and no CI marker is set. Every question has a flag. An
  answer taken with Enter is a *recommendation* and is reported with what reverses it.
- **The shop address** is the deployment's `STOREFRONT_BASE_URL` (`platform/src/env/index.ts`).
  Sales channels have no domain of their own (`platform/src/kernel/sales-channels/sales-channel.entity.ts`).
  They differ by language prefix and code, so one storefront origin covers every channel.
- **There is no "shop country".** The nearest signal is the default country in the `dictionaries`
  country list (`dictionaries/src/backend/entities/country.entity.ts`, `isDefault`). The seed sets
  it to PL, and many instances never change it. Treat it as a hint, not as a fact.
- **Repeatable work** follows the BullMQ worker pattern (constitution X) and runs in the worker
  process.

## Clarifications

### Session 2026-12-13 (owner)

- **Q: Opt-in or opt-out?** → **Opt-in.** The install wizard asks. Enter means **No**. Without a
  human (`--non-interactive`, CI, `--dry-run`), the answer is No unless `--telemetry on` is
  passed.
- **Q: What is sent?** → A random instance UUID, the platform version, the country, the public shop
  address, and the installed modules.
- **Q: How often?** → Every 2 weeks for the first 3 months after the first report, then every
  month.
- **Q: The admin panel address?** → **Not sent.** Admin addresses are often not public. A list of
  "admin address + version" would be a ready list of targets if it leaked or a version turned out
  to be vulnerable. The public shop address is enough to know who uses the platform. (Legal and
  security reasoning: Endora Hub EC-53, comment of 2026-12-13.)
- **Q: Paid and overlay module names?** → **Not sent.** Only public core module ids are sent by
  name. Every other installed module is sent as a count. Overlay and paid module names often
  identify the client or what it bought.

## User Scenarios & Testing *(mandatory)*

### User Story 1 — Asked once, at install (Priority: P1)

A developer runs `endora install` at a terminal. The wizard asks one question. It says what would be
sent and links to the documentation page that lists every field. The default answer is No. The
answer is written to the instance's `.env` as `ENDORA_TELEMETRY=on|off`.

**Independent test**: feed the wizard `\n` → `.env` has `ENDORA_TELEMETRY=off`, and the closing
block names `endora telemetry on` as what reverses it. Feed `y\n` → `on`. Run with
`--non-interactive` and no flag → `off`, and no question is asked. Pass `--telemetry on` → `on`,
and no question is asked.

**Acceptance scenarios**:
1. **Given** a TTY install, **When** the developer presses Enter at the question, **Then** the
   wizard writes `ENDORA_TELEMETRY=off` and reports it as a recommendation, with the command that
   reverses it.
2. **Given** CI or `--non-interactive` without `--telemetry`, **When** the install runs, **Then**
   nothing is asked and the wizard writes `off`.
3. **Given** `--telemetry on|off`, **When** the install runs, **Then** the question is not asked and
   the flag's value is written (wizard bound iii).

### User Story 2 — See and change it later (Priority: P1)

An operator can see what the instance would send, and can switch sending on or off, without
reading the code.

- `endora telemetry status` prints whether sending is on and, when on, the last report's time and
  outcome.
- `endora telemetry preview` prints the exact JSON the next report would carry. It works whether
  sending is on or off.
- `endora telemetry on|off` sets `ENDORA_TELEMETRY` in `.env` and says that the backend and worker
  must restart to pick it up.

**Acceptance**: `preview` output is valid against the published contract schema (FR-006).
`off` followed by a restart sends nothing more.

### User Story 3 — Reports while running (Priority: P1)

A running instance with `ENDORA_TELEMETRY=on` sends a report soon after its worker first starts.
It sends again 14 days after the previous report until 90 days have passed since the first one,
then every 30 days.

**Acceptance scenarios**:
1. **Given** `on` and no report sent yet, **When** the worker starts, **Then** a report is sent
   within one scheduling tick (at most 24 h; immediately at first start).
2. **Given** a first report 20 days ago and a last report 14 days ago, **When** the tick runs,
   **Then** a report is sent.
3. **Given** a first report 100 days ago and a last report 20 days ago, **When** the tick runs,
   **Then** nothing is sent. 30 days after the last report, a report is sent.
4. **Given** the receiving endpoint is down, **When** a report is due, **Then** the attempt is
   recorded as failed, nothing is retried before the next tick, and nothing else in the instance
   is affected (no boot delay, no error surfaced to admins or buyers).
5. **Given** `off`, **When** any tick runs, **Then** nothing is sent and no outbound request is
   made.

### User Story 4 — Upgraded instances (Priority: P2)

An instance installed before this feature has no `ENDORA_TELEMETRY`. It behaves as `off`.
`endora upgrade` does not ask. The release's upgrade note says how to opt in.

## Requirements *(mandatory)*

### Functional requirements

- **FR-001 Off unless on.** Sending happens only when `ENDORA_TELEMETRY` is exactly `on`. An
  absent, empty or unknown value means off. `DO_NOT_TRACK=1` forces off whatever
  `ENDORA_TELEMETRY` says.
- **FR-002 The wizard question.** `endora install` gains a question with the flag
  `--telemetry on|off`. Under wizard bound iv the Enter answer is `off`. The question's text:
  - names the fields that would be sent;
  - says that the person answering agrees on behalf of whoever operates the shop;
  - links to the documentation page (FR-010);
  - is translated like the wizard's other questions.
- **FR-003 The `endora telemetry` command** with `status`, `preview`, `on` and `off`, as in User
  Story 2.
- **FR-004 The report** carries exactly these fields and nothing else:
  - `schemaVersion`;
  - `instanceId`: a random UUID v4, generated once and stored in the instance's database;
  - `platformVersion`: the installed `@endora-commerce/platform` version;
  - `nodeMajor`;
  - `countryHint`: an ISO 3166-1 alpha-2 code or `null` (FR-007);
  - `storefrontOrigin`: the scheme and host of `STOREFRONT_BASE_URL`, or `null` (FR-008);
  - `coreModules`: the sorted ids of installed public core modules, each with `enabled: boolean`;
  - `otherModulesCount`: the number of installed modules that are not public core modules;
  - `firstReportAt` and `reportNumber`.
- **FR-005 What is never sent:**
  - the admin address or `BACKEND_PUBLIC_URL`;
  - IP addresses, e-mail addresses, names of people or organizations;
  - amounts, turnover, order or customer counts;
  - names of overlay or paid modules;
  - environment variables or secrets.
  A test asserts that the payload's keys equal FR-004's list.
- **FR-006 Public contract.** The report's Zod schema lives in `@endora-commerce/contracts`, so
  anyone can check what is sent. `preview` and the sender both validate against it.
- **FR-007 Country hint.** The default country of the `dictionaries` country list, when that module
  is present and a default is set; otherwise `null`. The documentation says it is a hint. The
  receiver may also derive a country from the connection's IP address, but must not store the
  address (FR-012).
- **FR-008 Shop origin.** The origin (scheme and host) of `STOREFRONT_BASE_URL`, with no path,
  query or credentials. The origin is `null` when the host:
  - is `localhost`, `*.localhost`, `*.local`, `*.test` or `*.internal`;
  - is an IP literal;
  - resolves to a private, loopback or link-local address, under the platform's outbound-address
    rule (`@endora-commerce/platform/http`, `classifyOutboundAddress`).
- **FR-009 Schedule.**
  - A repeatable worker job runs once a day, and once at the worker's first start.
  - A report is due when no report has been sent, or when the days since the last successful report
    are at least 14 while fewer than 90 days have passed since `firstReportAt`.
  - After those 90 days, a report is due when at least 30 days have passed since the last
    successful report.
  - One attempt per tick, with a 5 s timeout. A failed attempt is recorded and tried at the next
    tick.
  - Only the worker process sends. With several worker processes, at most one report goes per tick:
    the BullMQ job id, or a row lock on the state row, holds that.
- **FR-010 Documentation.** A page in English and Polish, "Usage reports — what we collect". It
  covers:
  - every field and an example payload;
  - the purpose, how long the data is kept, and who the controller is, with a contact;
  - how to switch reporting off, and how to ask for an instance's data to be deleted by its
    `instanceId`;
  - the legal basis: consent, GDPR art. 6(1)(a). Asking first also meets the Polish Electronic
    Communications Law, art. 399.

  The wizard question and `endora telemetry` link to it. The next release's upgrade note says that
  the feature exists, that it is off by default, and how to turn it on.
- **FR-011 Module and presence.** The scheduler and the sender are a core module, `usage_reports`.
  It is operator-toggleable (constitution XVII). Switched off on `/platform/modules`, it sends
  nothing, whatever `ENDORA_TELEMETRY` says. Its state is one global row: `instanceId`,
  `firstReportAt`, `lastAttemptAt`, `lastSuccessAt`, `lastOutcome` and `reportCount`. It has no
  admin screen beyond the module toggle in this feature. A read-only status card is deferred.
- **FR-012 Receiver contract.** This is the maintainers' side and does not live in this
  repository. It is stated here so that the documentation page is true:
  - an HTTPS `POST` of the report as JSON, answered `204` or `4xx`;
  - IP addresses are not stored in the database or in access logs;
  - reports are kept for 24 months after an instance's last report, then deleted;
  - deletion by `instanceId` is available on request;
  - the receiver is hosted in the EU.

  The endpoint is fixed in code. `ENDORA_TELEMETRY_ENDPOINT` overrides it, for tests and
  self-hosted collectors only.
- **FR-013 Never in the way.**
  - The send never delays boot, never throws into a request path, and never runs in the API
    process.
  - The response body is ignored: nothing is read back, no configuration and no code.
  - With no network, every tick fails quietly and logs once at `info`.

### Key entities

- **UsageReportState**: global, one row. Its fields are listed in FR-011.
- **UsageReport**: the contract schema (FR-004/FR-006). It is never stored by the instance.

## Success criteria

- **SC-001** A default install (Enter at every question, or non-interactive) makes no outbound
  call to the endpoint. Proved by a test with the sender's fetch stubbed and asserted unused.
- **SC-002** `preview` output and the sent body are identical for the same state, and both match
  FR-004's key list exactly.
- **SC-003** The schedule matches User Story 3's table under a fake clock.
- **SC-004** With the module off, or `DO_NOT_TRACK=1`, nothing is sent even with
  `ENDORA_TELEMETRY=on`.

## Work packages

- **WP-1, contracts and the `usage_reports` module:** schema, state entity and migration, payload
  builder (FR-004/005/007/008), schedule (FR-009), sender (FR-013), off-state tests, module
  documentation.
- **WP-2, CLI:** the wizard question and the `--telemetry` flag (FR-002), `endora telemetry`
  (FR-003), the `.env` rendering, and `endora upgrade` leaving the value alone (User Story 4).
- **WP-3, documentation:** the "Usage reports" page in EN and PL (FR-010), the upgrade note and the
  first-deployment checklist row.
- **Receiver** (outside this repository): a small EU-hosted service under FR-012, tracked in Endora
  Hub EC-53.

WP-2 and WP-3 depend on WP-1's contract schema only, so they can start once it is merged.

## Open questions

- **OQ-1 Receiver host and endpoint name.** Recommendation: `https://telemetry.endora.software/v1/report`,
  served by a small service on the maintainers' EU server, with access logs off for that host. The
  endpoint constant is set in WP-1. The service itself is built outside this repository.
- **OQ-2 Retention.** Recommendation: 24 months after an instance's last report (FR-012). Change
  this before the documentation page is published, if the owner prefers another period.
- **OQ-3 Legal review.** Before the first release with this feature, a short review by counsel of
  the wizard text and the documentation page (EC-53).
