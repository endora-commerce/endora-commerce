# Quickstart: manual walk for the three acceptance criteria

Run on a dev stack seeded with `pnpm run setup`, as `pnpm run dev`. Log in as an administrator
holding `projects:read`, `projects:write` and `rfqs:handle` (a platform admin does). Every module
is on.

Prepare:
- Organization **A**, with an active sales channel and at least one customer account;
- Organization **B**, the same;
- Project **P1** with Organization A only;
- Project **P2** with Organizations A and B;
- Project **P0** with no Organization (internal).

## 1 — "A draft saved from the Project screen belongs to that Project" (US1)

1. Open P1 → *Linked records*. The Quote Requests group shows the picker and **New quote
   request**.
2. Choose it. The create form opens with A as the branch and the payer preset; pick the
   contact. A Back link leads to P1.
3. Add one line and choose **Save**. You land on P1 → *Linked records*. The notice says
   "Quote request <number> was created and linked to this project." (it may first say
   "Linking the new quote request to this project…" for an instant), and the Quote Request is
   listed in the group.
4. Open P1 → *History*. One "linked" entry, by you. In *Audit logs* the
   `projects.project.link_add` entry has `source: quote_request_origin` in its after-state.
5. Open P2 → **New quote request**. No branch is preselected. Pick **B** and save. It is linked
   to P2.
6. Open P1 → **New quote request**, pick **B** (not one of P1's Organizations), and save. The
   notice says "The quote request was created but is not linked to this project. It may belong
   to an organization outside the project." with **Open**, which opens the new
   Quote Request. P1 does not list it.
7. Open P0. No **New quote request** action.
8. Log in as an administrator with `projects:read` only, or without `rfqs:handle`. Open P1. No
   **New quote request** action.

## 2 — "The form opened from the Organization screen has that Organization as its buyer" (US2)

1. Open Organization A → *Sales*. A *Quote requests* panel shows **New quote request**.
2. Choose it. The form opens with A as the branch and the payer preset by the rules of
   spec 199; pick the contact. A Back link leads to A.
3. Save. You land on A → *Sales*. The panel says "Quote request <number> created." with
   **Open**.
4. Switch `crm` and `projects` off on `/platform/modules`. Reload A. The *Sales* tab is still
   offered and holds the panel. Switch both back on.
5. Switch `quote_requests` off. The panel is gone everywhere, as is the Project action. Switch it
   back on.

## 3 — "A Task linked to the Quote Request shows on the Quote Request screen" (US3)

1. Open the Quote Request created in § 1.3 → sidebar *Tasks* → **Add task**, and save a Task.
2. Reload the Quote Request. The Task is listed with its status, assignees and due date.
3. Switch `tasks` off. The Quote Request screen opens with no Tasks panel and no error. Switch
   it back on.

`organizations` cannot be switched off (it is the tenancy root), so FR-018 has no manual step.
