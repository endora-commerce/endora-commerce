---
"@endora-commerce/platform": patch
---

**Behaviour change:** a customer actor (or any actor that is neither the system actor nor an administrator) no longer receives `adminReads` extension columns guarded by `readPermission`; a bound API key was already refused and still is.

A module's `readPermission`-guarded admin reads (`?extensions=<moduleId>`, served by `createSchemaExtensionReads` from
`@endora-commerce/platform/db` with its default actor check) are now served only to the system actor and to
administrators (issue #2112). An administrator, including the real administrator of an impersonation, is still asked
for the permission through `admin_roles`' checker; the system actor is still exempt, and an unbound API key, which
resolves to the system scope (feature 062), stays exempt with it. Every other actor is now refused and gets no key
for the guarded module: a customer acting for themselves, an `admin` actor carrying no admin user id, and any actor
kind the check does not know. Before, any actor that was neither an administrator nor a bound API key was let
through; a bound API key was already refused. A caller passing its own `mayRead` is unaffected, as are unguarded
modules, the request itself and the rest of the record. No setting, permission or migration changes.
