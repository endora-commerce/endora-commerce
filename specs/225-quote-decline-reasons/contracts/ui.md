# Screens and texts

Existing kit components only. Exact wording is settled in review; the table gives the meaning and the PL proposal.

## Storefront

**List (PR 3).** Two links above the table, *Current (n)* and *Closed (n)*, at `/quote-requests` and `/quote-requests/closed`,
`aria-current` on the open one. No pager, as today. Each section has its own empty sentence. PL: *Aktualne*, *Zamknięte*.

**Being changed (PR 4).** Badge *Being changed* (PL *W trakcie zmian*) in list and detail, instead of the status, as *awaiting* does today.
The detail says that the seller is preparing an answer, shows the comment, and has *Reject* but no *Accept*.

**Decline window (PR 4).** *Reject* opens `ModalDialog`: a radio list of reasons when there are any, an optional comment, one confirm button.
No reason chosen: an error beside the list, the window stays open. The server's refusals *required* and *unavailable* reload the list and keep
the comment. With no reasons: the comment only. It works on an awaiting quote and on one being changed.

**Ask for a change (PR 4).** A secondary button beside *Accept*, only while awaiting; also when the offer's date has passed. Window with one
required text field. PL: *Poproś o zmianę*.

**Closed quote (PR 4).** *Closed by you or your colleague* or *Closed by the seller*, the reason, the comment. Closer not recorded: *Canceled*, without
saying by whom. Old quotes keep their text.
History entries show the change request's comment and the reason.

## Admin

**Reasons screen (PR 5, released last)**, `/quote-requests/decline-reasons`: the projects dictionary screen's layout (`ListPage`, `ResponsiveTable`,
`RowActionMenu`, `ModalDialog`), EN and PL name fields. It always says that customers read these names, and whether a reason is required now.
Activating the first one (add or restore) and archiving the last active one ask for confirmation and say what changes, for
customers, operators and API clients alike.

**Report (PR 6)**, `/quote-requests/decline-report`: period fields (default: the last 30 days), one table, counts as links. No chart. States:
loading, error with retry, empty. The time zone is named beside the period. *Closer not recorded* shows only when above 0, as plain text, not a link. Which totals are links then:
admin-api §5.

**List (PR 6)**: badge *Being changed* in the status column (from PR 2), four controls in *More filters*, chips for each, read from the address.

**Quote screen (PR 8)**: the badge *Being changed* beside the status; a panel before the lines, *The customer asked for a change*, with comment, author and time; in the header of a cancelled quote
who closed it (or, when not recorded, only that it was canceled), the reason and the comment; the cancel window with the reasons, for a shared quote required and with the note that the
customer will see both.

**History (PR 1, 2)**: the reason above the comment; the entry *Change requested* with its comment.

**Palette**: *Quote decline reasons* (Manage), *Declines by reason* (Read).
