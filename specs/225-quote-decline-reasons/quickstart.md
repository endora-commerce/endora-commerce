# Quickstart: check the feature by hand

Needs a running stack with a customer account, an operator with `rfqs:handle`, and an administrator. The numbers follow the user stories.

1. **Empty list.** Decline a shared quote with a text, as today. No reason is asked.
2. **Reasons (US1).** As the administrator open *Quote decline reasons* from the palette and add *Price too high* and *Delivery time*, EN and PL. The first asks for confirmation. Decline a quote
   as the customer without a reason: refused. With one: closed. Cancel another shared quote as the operator with the other reason. Both sides see who closed it, why, and the comment.
3. **Archive.** Archive a reason while a decline window shows it, then confirm: refused, list refreshed, comment kept.
4. **Change request (US2).** Share a quote, choose *Ask for a change*. The customer sees *Being changed* and no *Accept*. The operator has a bell entry and the comment above the lines. Save a
   revision: the customer may accept again. Ask again, then share a quote based on it with *keep open*: the older one awaits an answer.
   Repeat as a representative who may not see the older quote: the share succeeds and the older one is still being changed. Do it with a request nobody has answered: it still cannot be accepted.
5. **Stale save.** Open the quote for editing as the operator, ask for a change as the customer, save: refused.
6. **Closed section (US3).** Closed quotes are under *Closed* with a count; the address can be opened directly.
7. **Filters and report (US4, US5).** Open *Declines by reason*, click each number, and compare the list's count. Repeat as a sales representative while the visibility setting is *own*.
8. **CRM (US6).** On a fresh installation switch quote-led mode on: *Being changed* exists and both triggers are mapped. Repeat step 4 twice and watch the card. Decline: the lost reason names the reason.
9. **Off.** Switch `quote_requests` off: no screen, palette entry or route of this feature. Switch it on: reasons and states are back.

Steps 2 and 3 need PR 5, so the whole list is walked once, on PR 5, the last one (T062).

Automated checks per pull request are in [tasks.md](./tasks.md).
