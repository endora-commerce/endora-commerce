---
"@endora-commerce/mod-projects": minor
---

An order placed from a quote request linked to a project now **joins that project by itself**, normally within about 20 seconds of placement, whatever the project's state. It joins when the platform itself placed it from the quote (the customer converted the quote and checked out, directly or after purchase approval — one order per quote), the order's Organization is one of the project's, and the order is in no other project. A second order from the same quote, orders entered by an administrator, sent through the API, reordered or placed with one click, and orders placed while Projects was off do not join by themselves.

- The `order.created.v1` subscriber writes one row to the new `project_order_joins` table (migration `projects_order_joins`, reversible; `down()` drops the table and keeps the links), only when the order's Organization is on a project with a linked quote. It never fails, delays or waits on placement and does not touch Redis.
- A new BullMQ Job Scheduler, `projects-order-join`, every 20 seconds, makes the link in the system scope through the existing link checks. The link is the usual `projects.project.link_add` audit entry and `projects.record.linked.v1` event, by the system, with `joinedFrom: "quote_request"` in the entry's state; the project's history words it.
- An order linked or unlinked by hand before it joined is left as it was left: `link_add` and `link_remove` of an order settle its waiting row in their transaction.
- A failed attempt is retried after 1, 5 and 15 minutes, then hourly; after 7 days it is given up, and the order is linked by hand. Every failed attempt writes an error line to the log; the one that gives up says so.

**Upgrade note — orders join projects by themselves.** This is on for every deployment from this release; there is no setting. Orders placed before the upgrade are not linked retroactively. Integrations that link orders to projects themselves find such an order already linked (`409 PROJECT_RECORD_ALREADY_LINKED`) once it has joined. The worker runs in processes that run queue consumers; a deployment without them notes orders but does not link them until one runs.
