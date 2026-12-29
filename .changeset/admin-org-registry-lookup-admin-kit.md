---
"@endora-commerce/admin-kit": minor
---

New: `DeclaredFormController.clearErrorsOf(keys)` clears the errors of the given field keys or slot wire keys only, for a host that writes those fields itself (the organization create form's *Fetch company data* does). `clearErrors()` still clears every error. A class implementing `DeclaredFormController` outside the kit must add the method.
