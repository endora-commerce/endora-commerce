---
title: Staff announcements
description: Announcements written in the admin panel to all staff or to chosen roles, delivered to the notification bell, with an optional read confirmation and a read report
---

# Staff announcements (`staff_announcements`)

The Staff announcements module lets an administrator write an announcement in
the admin panel and send it to all staff or to chosen roles. Every recipient
finds it in the notification bell and under *My announcements*; the author can
ask recipients to confirm they have read it and follows who has, and who has
not, on a read report. The module ships switched off.

## What it does

An **announcement** has a title (up to 200 characters), a body (up to 20 000
characters), its **recipients** and whether it **requires acknowledgement**. It
is first a **draft**, which can be changed and deleted freely and which nobody
but the people who manage announcements sees. **Publishing** it delivers it;
from then on it can no longer be changed or deleted. To correct a published
announcement, withdraw it and publish a new one.

**The body is plain text with links.** A blank line starts a paragraph and a
single line break is kept. An `http://` or `https://` address becomes a link
that opens in a new tab — except an address that carries a user name or a
password, which stays text. Nothing else is interpreted: markup and other kinds
of address are shown exactly as they were typed.

**Recipients.** An announcement goes either to **everyone** — every active staff
account — or to one or more **admin roles**, reaching every active member of any
of them. The editor shows how many active members each choice reaches. The
recipients are worked out once, at publication: someone who joins a role later
does not receive an announcement published before, and someone who leaves it
keeps the ones they had. A recipient needs no permission to read or acknowledge
an announcement addressed to them.

**Delivery and reading.** On publication every recipient gets an unread entry in
the notification bell, *Announcement:* followed by the title. The announcement counts as
**read** when the recipient opens it — from the bell or from *My
announcements* — and the moment they first did so is recorded; opening it again
changes nothing. *Mark all as read* in the bell does **not** count as reading
an announcement. *My announcements* lists every announcement addressed to the
person, newest first, with their own state, also after the bell has dropped the
entry.

**Acknowledgement.** When an announcement requires acknowledgement, the recipient
sees an **I have read it** button under the body. Using it records the
acknowledgement, once; it also records the read if it had not been recorded
yet. Each announcement has its own *Require acknowledgement* switch, which is
locked at publication. A new announcement's switch starts from the
**Require acknowledgement by default** setting (see *Settings*); changing that
setting affects only announcements created afterwards.

**The read report.** Every published or withdrawn announcement has a read report
listing each recipient with their name, the role they held at publication, the
date they read it and — when acknowledgement is required — the date they
acknowledged it. Above the list are its totals:

| Total | Counts |
| --- | --- |
| Recipients | Everyone the announcement was delivered to. |
| Read | Recipients who have opened it. |
| Acknowledged | Recipients who have acknowledged it — only when acknowledgement is required. |
| Outstanding | Active recipients who have not yet read it or, when acknowledgement is required, not yet acknowledged it. |
| No longer active | Recipients deactivated or deleted before they read it (or acknowledged it), and every row anonymised by an erasure. |

Without acknowledgement, read + outstanding + no longer active = recipients;
with it, acknowledged + outstanding + no longer active = recipients. A person
who read the announcement before being deactivated counts as read, and their
row is marked *No longer active*. *Outstanding* narrows the list to the people
still to act.

**Withdrawal.** A published announcement can be withdrawn. It disappears from its
recipients' bells and lists without a notice to them, it can no longer be read
or acknowledged, and opening it shows that it is not available. Its report
stays available and is marked *Withdrawn — frozen*: totals and each row's state
stay as they were at withdrawal. Names are shown as they are now.

## In the Admin UI

- **Staff announcements** (`/staff-announcements`) — every announcement with its
  title, author, status, publication date, recipients and read progress,
  filtered by status. *New announcement* opens the editor; a draft opens in the
  editor, a published or withdrawn announcement opens read-only, with *View
  report* and, while it is published, *Withdraw*.
- **My announcements** (`/my-announcements`) — the announcements addressed to
  the signed-in person, filtered to *Unread* or to those needing
  acknowledgement. Any staff member sees it; it needs no permission.
- The command palette (⌘K / CTRL+K) offers *Staff announcements* and *New staff
  announcement* to people who manage announcements, and *My announcements* to
  everyone.

## Who can see what

| Who | Sees |
| --- | --- |
| A recipient | The announcements addressed to them, in the bell and under *My announcements*, while they are published. |
| A holder of `staff_announcements:manage` | Every announcement, drafts included, in the management screens — without becoming a recipient — and every read report. |
| The author | Nothing more than anyone else: the report of their own announcement only while they still hold `staff_announcements:manage`. |

Anyone else cannot see, open or acknowledge an announcement. Reading an
announcement in the management screens never records a read.

## Settings

| Code | Default | Meaning |
| --- | --- | --- |
| `staff_announcements.enabled` | off | Whether the module is switched on — change it on the **Modules** screen. |
| `staff_announcements.acknowledgement_required_default` | off | Whether a new announcement starts with *Require acknowledgement* on. Change it in **Settings → Staff announcements**; it is read-only while the module is off. |

## Switching it on and off

Staff announcements is an optional module that ships **switched off**, also on
an instance that upgrades to a version containing it. An operator switches it
on, and off again, on the **Modules** screen of the Admin UI
(`/platform/modules`).

It needs the **Admin notifications** module, which provides the bell:

- switching announcements on is refused while Admin notifications is off;
- while announcements are on, switching Admin notifications off is refused with
  a message naming announcements — switch announcements off first;
- switching Admin notifications back on does not switch announcements on by
  itself.

While it is off:

- *Staff announcements*, *My announcements*, every announcement screen and the
  command-palette actions are gone from the Admin UI;
- announcement entries are gone from every bell;
- every `/api/v1/admin/staff-announcements…` and `/api/v1/admin/my-announcements…`
  endpoint answers `503` with the code `MODULE_DISABLED`, and its settings cannot
  be changed;
- its permission can no longer be granted to a role.

Nothing is deleted. When the module is switched on again, announcements, bell
entries and every recorded read and acknowledgement are back as they were.

## Permissions

| Code | What it allows |
| --- | --- |
| `staff_announcements:manage` | Write, publish, withdraw and delete draft announcements, see every announcement and view every read report. |

Reading and acknowledging one's own announcements needs no permission.

## Erasing a person's records

Reads and acknowledgements cannot be changed or deleted by anyone in the Admin
UI — not by the recipient, the author or an administrator — and a published or
withdrawn announcement cannot be deleted. They are kept as long as their
announcement exists.

The one removal is an audited **erasure** of one person's records, which
removes, for every announcement that person received:

- their read and acknowledgement dates;
- the role recorded for them at publication;
- their link to the announcement — the person no longer sees it in their list
  or bell, and opening it shows that it is not available.

Their row stays in each report, anonymised as *Former staff member*, without
dates, counted in *Recipients* and in *No longer active*. An erasure does not
remove who authored, published or withdrew an announcement, nor the platform
audit log's entries of reads and acknowledgements, which stay under the audit
log's own retention.

**No way to start an erasure ships in this version** — neither an Admin UI
action nor a command. The erasure exists so that one can be added later without
a redesign.

## Auditing

Creating, changing a draft, publishing, withdrawing and deleting an
announcement, every first read and every acknowledgement, and an erasure are
recorded in the audit log.
