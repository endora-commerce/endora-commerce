---
title: Join requests
description: How a person who registers with an existing company's tax ID asks to join it, and how the company's administrators or an operator approve the request, place the person and decide their role.
---

# Join requests

A person sometimes registers with the tax ID of a company that already has an account in the
store, for example a new employee of an existing customer. By default, registration does not
create a second account for that tax ID: the person is told by e-mail that the business already
has an account and to ask its administrator for an invitation. When the store allows it, the
person can instead **ask to join** the company. The company's administrators or an operator then
decide. An approval moves the person into the
company, or into one of its branches, with the role the decider chooses.

## Switching it on {#switching-it-on}

On the **Settings** screen, group *Organizations*:

| Setting | Default | Meaning |
| --- | --- | --- |
| `organizations.registration.conflict_policy` | `refuse` | `refuse`: no account is created for an existing tax ID, and the registrant is told so by e-mail. `join_request`: the registrant can ask to join the company that holds it. |
| `organizations.join_requests.decided_by` | `organization_administrators` | Who decides: the company's administrators, or always an operator (`operator`). |
| `organizations.join_requests.expiry_days` | `14` | A request nobody decides expires after this many days (1 – 90). |
| `organizations.join_requests.daily_limit_per_organization` | `20` | The most requests one company receives per store day (1 – 1000). Beyond it, no request is created that day, and the registrant is told by e-mail, as under `refuse`. |
| `organizations.join_requests.time_zone` | `Europe/Warsaw` | When the store day starts for the daily limit. Use an IANA time zone. |

While the policy is `join_request`, the storefront's registration form offers an optional
**message to the company**.

## The registrant's side {#the-registrants-side}

1. The person registers with the company's tax ID. They get their own account in a personal
   organization, the request is recorded, and they receive an e-mail to confirm their address.
   The storefront says *Check your e-mail*, as it does after every registration, and does not name
   the company. Nothing in the reply shows whether the tax ID has an account, which company holds
   it or what it is called.
2. Confirming the address sends the request. It is now **pending**.
3. On their account page, the person sees *Waiting to join …* with the company name and tax ID
   as they typed them. They can **withdraw** the request while it is open. A decision is shown
   there for 30 days.

The person can sign in while they wait, but shopping depends on the sales channel. If the
channel does not allow buyers without a company (`customers.allow_registration_without_organization`
is off), their personal organization waits for verification and cannot place orders. If the
channel allows them, they can shop for themselves until the request is decided.

A person has at most one open request.

## Who decides {#who-decides}

When the request is sent, it is **routed** once:

- to the **company's administrators**, when `decided_by` is `organization_administrators`, the
  company is active, and it has at least one active Administrator. Each Administrator receives
  an e-mail in their own language when the sales channel offers it, else in the channel's
  default one, with a link to the storefront's members screen;
- otherwise, to an **operator**: because of the setting, because the company has no active
  Administrator, or because the company is not active. Operators get an in-app notification
  that opens the request in the queue.

An operator can decide any request, whatever its routing.

## Deciding on the storefront {#deciding-on-the-storefront}

A company Administrator opens **Organization → Members**, tab **Join requests**. The tab
appears while a request is pending or one was decided in the last 90 days. Each pending
request shows the person, their e-mail and message, with **Approve** and **Reject**:

- **Approve** opens a dialog. The role select is filled with the company's roles and **Member**
  is preselected.
- **Reject** asks for an optional reason (up to 500 characters). The person receives the reason
  by e-mail.

Only the *Administrator* role can decide, whatever the permissions of a custom role. An
Administrator sees and decides only requests addressed to their own company.

## Approving into a branch {#approving-into-a-branch}

The approval can place the person in the company or in one of its **branches** (an
organization below it in the hierarchy). Where they can be placed depends on who decides:

- a **company Administrator without roll-up** can place them only in the company itself, so
  the dialog shows no place choice;
- a **company Administrator with roll-up** can choose the company or any of its active
  branches;
- an **operator** can choose the company or any active branch they can see. An operator who
  sees every organization can choose any branch.

When more than one place is possible, the dialog shows **Place in**. The company is listed
first and labelled *(this company)*, then the branches indented by level. The role select
then shows the roles of the chosen place, with its *Member* preselected. A blocked, pending or
deleted branch is never offered. If a branch is blocked or removed while the dialog is open,
the approval is refused with *The selected branch is no longer available*. The dialog stays
open and reloads the places.

After the approval, the person's next request is already in the company or branch. They do not
have to sign in again. The products in their basket come along, with the company's prices and
availability; one that the company cannot buy is left out and named on the cart page.

## The operator's queue {#the-operators-queue}

**Organizations → Join requests** in the sidebar, or ⌘K / CTRL+K → **Join requests**.

- You need **View organization join requests** (`organizations:read-join-requests`) to see the
  queue, and **Approve and reject organization join requests**
  (`organizations:decide-join-requests`) to decide. Neither is part of a predefined role.
- The queue shows the pending requests of every organization you can see, oldest first. You can
  filter by state and by who decides. A request whose company you cannot see does not appear.
- Click a person to open the request's detail. An approved request shows **Placed in** and the
  role. A branch you cannot see is shown as *a branch outside your reach*.
- On an organization's screen, the members section shows **Join requests (n)** while requests
  wait. The link opens the queue filtered to that organization.

## Notifications {#notifications}

| E-mail template | Sent to | When |
| --- | --- | --- |
| `organization_join_request_email_confirmation` | the registrant | after registration. It cannot be switched off. |
| `organization_join_request_received` | each active Administrator of the company | when a request routed to them is sent |
| `organization_join_request_approved` | the registrant | on approval. It names the branch and the company when the person was placed in a branch. |
| `organization_join_request_rejected` | the registrant | on rejection, with the reason when one was given |
| `organization_join_request_expired` | the registrant | when nobody decided in time |

When the customer notification centre is installed, the registrant also sees the decision there.
A withdrawal notifies nobody.

## When the registrant's account is anonymised {#when-the-account-is-anonymised}

The request stays, with its state and decision, and loses what the person typed: the note, the
company name they entered and the rejection reason. A deployment rule that refuses every write for
a while — a maintenance switch, a read-only weekend, written as a `'*'` or prefix `admit` command
middleware — does not stop this. Only a rule that names `organization.join_request.erase_texts`
exactly can hold it, for example under a legal hold; the texts then stay until the rule lets the
erasure through.

A daily pass catches up on what the erasure missed: a run such a hold refused, one that failed, or
an account anonymised while `organizations` was switched off. It erases the texts of every request
whose account is anonymised. An account a hold still refuses, or whose erasure fails, is skipped
and retried the next day, and the pass goes on with the others; it ends with one warning that gives
how many accounts were left and names the first five. It runs with the join-request expiry sweep, in
the processes that consume queues.

## For developers {#for-developers}

**The registration reply is the same for every tax ID.** `POST /api/v1/organizations/register`
answers `202 { outcome: 'registration_received' }` whether it registered a company, created a join
request or did neither; the registrant learns which by e-mail (*One reply for every tax ID* on the
Organizations page). A company at its daily limit, or one that changed while the registration ran,
is told the same way rather than with `429 ORGANIZATION_JOIN_REQUEST_LIMIT` or
`409 REGISTRATION_CONFLICT_CHANGED`. The limit's code remains the answer of the port's
`requestToJoin`, which a server-side caller runs for an existing account.

**The policy point.** The decision between `refuse` and `join_request` is the policy point
`organizations.registrationConflict` (`REGISTRATION_CONFLICT_POLICY_POINT` in
`@endora-commerce/contracts`). The setting is its default. A deployment can contribute a
participant with `ctx.policyParticipants`, for example to refuse join requests on one sales
channel. A participant that throws, times out or answers outside the schema counts as
`refuse`. The input carries neither the company's name nor the tax ID.

**Hooks.** A registration that becomes a join request does **not** run the
`organization.register` Command, so a hook on `organization.register` does not see it. Hook
`organization.join_request.create` instead. Its six actions are in
`ORGANIZATION_HOOKABLE_ACTIONS`: `joinRequestCreate` and `joinRequestApprove` take
`beforeCommit` and `afterCommit` hooks, and `joinRequestSubmit`, `joinRequestReject`,
`joinRequestWithdraw` and `joinRequestExpire` take `afterCommit` hooks only. An approval runs the
membership move `customer_account.organization.change` as a child Command with
`source: 'join_request'`. A veto of either leaves nothing written.

**The port.** `organizationJoinRequestPort` (`OrganizationJoinRequestPort`) creates, approves,
rejects and withdraws requests server-side, as an import or an integration would. It checks no
permission, so the caller is the gate.

**Events.** `organization.join_request.created.v1` and `organization.join_request.decided.v1`.
The decided event carries `placementOrganizationId` for an approval.

**Storefront API.**

| Method and path | Who |
| --- | --- |
| `GET /api/v1/me/join-request` | the signed-in registrant: their latest request, open or decided in the last 30 days |
| `POST /api/v1/me/join-request/:id/withdraw` | the registrant (`{ expectedVersion }`) |
| `GET /api/v1/organizations/mine/join-requests?state=pending\|decided` | a company Administrator |
| `GET /api/v1/organizations/mine/join-requests/:id/placements` | a company Administrator |
| `POST /api/v1/organizations/mine/join-requests/:id/approve` | a company Administrator (`{ placementOrganizationId?, organizationRoleId?, expectedVersion }`) |
| `POST /api/v1/organizations/mine/join-requests/:id/reject` | a company Administrator (`{ reason?, expectedVersion }`) |

`GET /api/v1/organizations/mine/members` also answers `pendingJoinRequestCount`.

**Admin API.** `GET /api/v1/admin/organization-join-requests` (`state`, `routing`,
`organizationId`, `sort`, `page`, `pageSize`) and `GET …/:id` need the read code.
`GET …/:id/placements`, `POST …/:id/approve` and `POST …/:id/reject` need the decide code. A
request whose company the operator does not reach answers `404`.
