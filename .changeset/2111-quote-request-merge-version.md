---
"@endora-commerce/mod-quote-requests": patch
---

An Organization merge now bumps the `version` of each quote request it moves from the merged-away
Organization to the surviving one (issue #2111). Before, the move left `version` unchanged, so an
operator who had opened a quote request before the merge could still save it with the old `If-Match`.
Now that write is refused with `409 VERSION_CONFLICT`, the same as any other concurrent change, and the
operator must reload first. The merge also sets the quote request's `updated_at`. Notification rows and
the negotiation policy have no `version` column, so the merge moves them as before. The audit entry of
`quote_request.merge_reassign` is unchanged. No setting, permission or migration changes.
