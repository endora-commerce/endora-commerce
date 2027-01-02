---
'@endora-commerce/contracts': minor
---

`AuditReferenceResolver.resolve` and `AuditReferenceRegistryPort.resolve` take an optional last argument, `reader` (`AuditReferenceReader`: the id of the administrator who reads the response), so that an owner whose rows belong to one administrator can answer for that one only (issue #2585). A resolver that does not need it stays as it is.
