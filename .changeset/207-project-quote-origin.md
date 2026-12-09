---
"@endora-commerce/mod-projects": minor
---

A Project's linked records offer **New quote request** in the Quote Requests group, to whoever may link a quote request there. It opens the quote request create screen with the Project as its origin (`projects_project`), the Project's single Organization as the branch, and a way back; on return the group says whether the new quote request was linked. The module now answers the `projects_project` origin on `rfq.created_by_admin.v1`: it links the quote request to that Project through its own link Command, acting for the creating administrator, only when that administrator may see the Project and holds `projects:write` and `rfqs:handle` and the quote request's Organization is one of the Project's. Otherwise nothing is linked, the create reply is unchanged, and one warning goes to the operator log. The audit entry of such a link carries `source: "quote_request_origin"`. `LinkService` gains `holderOf(kind, recordId)`.
