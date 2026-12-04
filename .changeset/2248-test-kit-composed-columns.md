---
"@endora-commerce/test-kit": patch
---

`composeTestServer` now judges only the recorded column declarations of the modules its composition composes (issue #2248).
The ORM is configured once per process, from the process's `DEPLOYMENT`. A composition in that process that composes fewer
modules, such as bare core beside the example deployment, previously had its side-table loader registry seal L6
(`undeclared-read-permission`) against another deployment's column, whose permission comes from a manifest that composition
leaves out. `composeApp` and the registry's rules are unchanged; in production the ORM and the composition resolve the
same deployment.
