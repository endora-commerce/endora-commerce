---
"@endora-commerce/admin-kit": minor
---

`ProductPicker` takes a new optional `knownLabels` prop (issue #943): the labels the host already holds, by product id. A selected product named there is shown with that label and is not looked up with `GET /api/v1/admin/catalog/products/:id`, so a screen with many pickers — a quote of 1,000 lines — does not send one request per picker. A selected product it does not name, and one the user picks from the search, are shown as before. Without the prop nothing changes.
