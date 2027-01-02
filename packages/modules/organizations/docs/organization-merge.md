---
title: Merging duplicate organizations
description: How an operator merges a duplicate organization into the one that stays, follows the merge and resumes one that needs attention.
---

# Merging duplicate organizations

When the same company exists twice — an ERP import created a second organization, or a buyer
registered again — merge the duplicate into the organization that stays. The duplicate's
members, addresses, orders, quote requests, invoices and every other record follow the
organization that stays, and the duplicate is archived with a pointer to it.

**A merge cannot be undone.** There is no unmerge. Check the preview before you start.

## Who can merge {#who-can-merge}

- You need the **Merge duplicate organizations** permission (`organizations:merge`). It is not
  part of the predefined sales-representative role; an administrator grants it on the role
  screen.
- You must be able to see **both** organizations. An organization assigned to another sales
  representative cannot be picked.
- A personal (B2C) organization is never merged. To move a person into a company, change their
  membership instead.

## Starting a merge {#starting-a-merge}

Open the organization that **stays** and choose **More → Merge a duplicate into this
organization…**. You can also press ⌘K / CTRL+K and choose **Merge organizations**, which first
asks for the organization that stays.

The flow has three steps:

1. **Choose the duplicate.** Search by name or tax ID. Only company organizations you can see
   are listed.
2. **Review and choose values.** The preview shows, per area, how many records will move, any
   conflict and how it will be resolved, and any warning (for example credit exposure above the
   limit after the merge). Where the two organizations hold different values — name, legal
   name, tax ID, VAT status, registered address, customer group, credit inheritance mode,
   fulfilment strategy and custom fields — choose the value to keep. The organization that
   stays keeps its own value unless you choose otherwise, and a value it left empty takes the
   duplicate's. Order confirmation e-mails are always combined. A field you do not have
   permission to change is locked to the value of the organization that stays, and the row
   says so: *You do not have permission to change this field.* When combining the e-mails adds
   recipients you do not have permission to change, a read-only **Order confirmation e-mails
   (combined)** row says so before you start, and names the permission an administrator needs
   to start the merge. You can still go on, but the start will be refused.
3. **Confirm.** Tick *I understand that a merge cannot be undone* and choose **Start the
   merge**. The merge's progress opens.

### When the merge is refused {#when-the-merge-is-refused}

The preview says in words why two organizations cannot be merged, before anything is written:

| You see | What to do |
| --- | --- |
| A record cannot be merged into itself | Pick the duplicate, not the organization that stays. |
| One of the records is deleted, already merged or rejected | Nothing; that organization can no longer be merged. |
| A personal organization cannot be merged | Change the person's membership instead. |
| The duplicate is above the organization to keep in the tree | Merge them the other way round, or move one of them first. |
| The organizations belong to different trees | Move one into the other's tree first, then merge. |
| Another merge already involves one of these records | Wait for it, or resume it if it needs attention. |
| The two credit limits are in different currencies | Wait until the orders owed on the duplicate's limit are paid or cancelled. |
| **This merge cannot start** | See below. |

### When a value is refused {#when-a-value-is-refused}

Your deployment may hold an organization's fields to rules of its own: a maximum length for the
name, the VAT statuses it trades with, who may change a field. The merge is held to them on the
organization that stays. If a value you chose from the duplicate breaks one, the start is
refused, nothing changes, and you are back on the values step with the value marked:

- the row says what the rule requires, or that you do not have permission to change the field,
  and offers **Keep the survivor's value**; choose it, or another value, and start again;
- the order-confirmation e-mails are never a choice: the organization that stays takes both
  lists. A refusal of the combined list shows on a read-only **Order confirmation e-mails
  (combined)** row. Correct the recipient list on the organization's own page, or — when the
  merge adds recipients you may not change — ask an administrator who holds the permission it
  names to start the merge.

**This merge cannot start** lists the areas of the shop that hold records of an organization
and do not say what a merge does with them. Those records would be left on the archived
organization, so the preview works and the start is refused. You cannot set this in the
administration panel. The notice ends with a text naming each table to declare: copy it and
pass it on to whoever maintains the shop. Nothing is lost by previewing; start the merge once
the notice is gone.

## Following a merge {#following-a-merge}

The merge runs in the background, in phases: structure, configuration, addresses, members,
records and finalize. The progress page (**Organization merges**, or the link on either
organization's screen) shows every step, what it moved and how many steps are finished. While
it runs:

- the duplicate cannot be changed — by you, by its buyers or by an integration;
- the organization that stays works as usual;
- both organizations' screens say that a merge is running and link to it.

You can **cancel** a merge from the progress page (**More → Cancel the merge**) only before any
record has moved. Afterwards it can only finish.

An area that is switched off when the merge reaches it is skipped and shows as *Deferred*; its
records follow automatically once it is switched on again.

## When a merge needs attention {#when-a-merge-needs-attention}

A step that keeps failing is retried, and then the merge stops in **Needs attention**. A rule
your deployment added while the merge was running can stop it there too, when the value it
refuses is written at the end; resume once the rule admits it. Every
administrator who may merge and sees both organizations gets a notification linking to the
merge. Open **Organization merges** (⌘K → *Organization merges*), which lists the merges that
need attention first, and choose **Resume**. Finished steps are not repeated.

When a merge completes, the administrator who started it is notified.

## After the merge {#after-the-merge}

- The duplicate is **archived**: it appears in no list, picker or search. Opening its address
  shows *Merged into … on … by …*, links to the organization that stays and is read-only.
- The organization that stays lists it under **Merged organizations** on its Overview tab,
  with a link to the merge.
- The audit log holds entries for the start and the finalize, and every change the merge made
  carries the merge's id. Field values are never written to the audit log, only
  the names of the fields chosen.
- Integrations receive one `organization.merged.v1` event and webhook. A request that still
  names the duplicate's id is refused with the id of the organization that stays.

## What happens to each area's records {#what-happens-to-each-area}

Each area moves its own records, in its own phase. An area's documentation page says more in
its *When organizations are merged* section.

| Area | Records of the duplicate |
| --- | --- |
| Organizations | Child organizations move under the organization that stays; pending invitations, sales representatives and sales channels follow; roles are matched by name or copied. Open requests to join the company follow too, and a pending one is sent again to whoever decides for the merged company. A decided request stays with the organization it was addressed to. Payment, delivery and warehouse settings of the organization that stays are kept. |
| Customer accounts | Every member moves, with the role matched by name, and stays signed in. |
| Addresses | Move; the defaults of the organization that stays are kept. |
| Orders | Move, as buyer and as payer, with external references. An order placement or gateway payment in progress blocks the start. |
| Quote requests | Move; the quote policy of the organization that stays wins. |
| Invoices | Move; the issued documents do not change. |
| Invoice ledger | Client mappings of the organization that stays win, missing ones are adopted; document mappings move; delivery history is kept. |
| Credit limits | The limit of the organization that stays wins; reservations and top-ups move and may exceed it. An order owed on a limit of the duplicate in another currency blocks the start. |
| Related payers | Links and requests move; a link between the two is revoked. |
| Price lists | Audiences are combined; the price display setting of the organization that stays wins. |
| Promotions | Move; per-organization usage counts are added together. |
| Catalog | Product visibility lists name the organization that stays instead. |
| Carts | Move and are repriced on their next read. |
| Returns | Returns, complaints, attachments and withdrawal statements move. |
| CRM | Opportunities move. |
| Projects | Participations are combined; links move. |
| Shopping lists, comparisons, forms, newsletter, notifications, back-in-stock requests, push | Move. |
| Quick order | The defaults of the organization that stays win. |
| Two-factor authentication | The stricter policy wins. |
| API keys, webhooks | Keys and webhooks bound to the duplicate are bound to the organization that stays. |
| Analytics | Events are re-pointed, possibly shortly after the merge completes. |
| Administrators, audit log | Impersonation reasons and audit entries stay as recorded. |
