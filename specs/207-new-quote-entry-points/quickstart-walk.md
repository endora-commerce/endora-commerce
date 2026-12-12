# Manual walk record: new quote entry points

- Date: 2026-12-10
- Revision walked: `805bf4e63b` (branch `feat/207-new-quote-entry-points`)
- Stack: `pnpm run dev` (backend 3001, admin 3002, storefront 3000) on Docker Postgres/Redis/Meilisearch/Mailpit
  (compose project `wt207-walk`, non-default host ports), fresh `pnpm run setup` + `demo seed`; the demo seed's
  platform administrator was the walking user.
- Browser: headless Chromium driven by Playwright, viewport 1440x900; screenshots kept outside the repository
  (see "Evidence").
- Fixtures: P1 = demo project PRJ-000001 (one Organization, Acme B2B); P2 = a project created through the admin
  API with two Organizations (Acme B2B, Beta Builders); P3 = demo internal project PRJ-000004 (no Organization);
  Organization "Gamma Outside" is not on P2. Beta and Gamma each got one customer account through the admin API
  (the demo seed holds a customer for Acme only). A Task was created on a quote from the quote screen.
- Operator method: fixtures through the admin API; every walked action (button, create form, save, notices, Open
  link, Add task, language switch) through the admin screens.

| # | Step | Result | Evidence |
| --- | --- | --- | --- |
| 1a | P1 Linked records: "New quote request" beside the picker | PASS | 01 |
| 1b | Create form opens with P1's Organization as buyer, payer preset, Back link; contact is NOT preset (see Findings) | PASS with note | 02 |
| 1c | Contact, one line, "Save without sharing" returns to P1 Linked records with "Quote request N was created and linked to this project." and the quote is listed | PASS | 03, 04 |
| 1d | Open the quote: sidebar Project panel shows PRJ-000001 | PASS | 05 |
| 1e | Audit: one `projects.project.link_add` per link, `source: quote_request_origin`, actor set (read from `audit_log_entries`); no link for the unlinked quotes | PASS | SQL query, no screenshot |
| 2 | P2: create form has no buyer preselected | PASS | 06, 07 |
| 2a | Buyer = Beta (on P2): returns to P2 with the "linked" notice, quote listed | PASS | 08, 09 |
| 2b | Buyer = Gamma (not on P2): "created but is not linked to this project... Open the quote request"; quote not listed on P2; Open reaches the quote | PASS | 10, 11, 12 |
| 3 | P3 internal project: no "New quote request" button (the tab says an internal project has no Organization) | PASS | 13 |
| 4a | Organization Sales tab shows the "New quote request" panel | PASS | 14 |
| 4b | Form opens with the Organization as buyer, payer preset, Back link; contact not preset (see Findings) | PASS with note | 15, 16 |
| 4c | Save returns to the Sales tab with "Quote request N created." and an Open link | PASS | 17 |
| 5 | Task created from the quote's Tasks panel; after reload the sidebar lists it with status, assignee and due date | PASS | 18, 19, 20, 21 |
| 6a | Polish: P1 button "Nowe zapytanie ofertowe" and "...zostało utworzone i podpięte do tego projektu." | PASS | 22, 23, 24 |
| 6b | Polish: P2 transient "Podpinamy..." then "...utworzone, ale nie jest podpięte do tego projektu..." with "Otwórz zapytanie ofertowe" | PASS | 25, 26 |
| 6c | Polish: Sales tab panel "Nowe zapytanie ofertowe" and "Utworzono zapytanie ofertowe N." | PASS | 27, 28 |
| 7 | Administrator holding `projects:read`, `projects:see_all`, `rfqs:handle`, `tasks:read` but not `projects:write`: P1 lists the quotes, no button | PASS | 29 |

## Findings

- Contact is not preset when the form is opened with only an Organization (steps 1b and 4b: the contact select
  reads "Choose the contact" although Acme has exactly one contact, and Save stays disabled until one is chosen).
  Spec FR-001 and the US2 scenario say "contact and payer preset"; `RfqCreatePage.tsx` sets the contact only when
  the screen is opened with `customerAccountId` (the `setContactId` call in the customer-row effect). The create
  screen is deliberately unchanged (FR-002), so this is the existing behaviour, but the spec wording does not
  match it.
- Unlinked case latency: the notice stays on "Linking the new quote request to this project..." for about 5.5 s
  (the sum of the retry pauses 300+700+1500+3000 ms) before it says "created but not linked", although the link
  is decided before the create replies. Correct, but a representative who picked an outside Organization waits.
- Copy: "It may belong to an organization outside the project." is hedged; the screen already knows the Organization
  of the new quote. Polish copy reads naturally; "Podpinamy..." (we are linking) is informal but consistent with
  "podpięte".
- The quickstart text says the notice reads "Linked as <number>" and "Created, but not linked to this project";
  the shipped English strings are "Quote request N was created and linked to this project." and "The quote request
  was created but is not linked to this project. ..." (the quickstart wording is stale).

## Evidence

Screenshots 01-29 (PNG) were kept on the walking host; they are not committed. Numbers in the table refer to the
file name prefix (`NN-short-name.png`). Shot 01 was taken after two P1 quotes already existed (a first take had
not scrolled the group into view), so it lists them.

## Not covered

- Quickstart 1.4 History tab view (the audit entries were read from the database instead) and 2.4-2.5, 3.3
  (switching `crm`, `projects`, `quote_requests`, `tasks` off on `/platform/modules`); covered by the off-state
  tests, not walked.
- "Create and share" (only "Save without sharing" was used) and a share refusal landing on the quote.
- Administrator lacking `rfqs:handle` (only the lacking `projects:write` case was walked).
- Narrow viewports and keyboard or screen-reader announcement of the notice regions.
