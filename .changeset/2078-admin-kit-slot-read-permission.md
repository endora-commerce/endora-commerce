---
'@endora-commerce/admin-kit': minor
---

**A declared form leaves out a slot whose `readPermission` the operator lacks** (issue #2078).

- `useDeclaredForm` treats a slot contribution's `readPermission` as it treats `requiredPermission`. For an operator without the code, the slot is not rendered, its module is not in `extensionModules` (so the host does not request it with `?extensions=`), and nothing is submitted for it. The server omits that module's key for such an operator, so the slot could only render an empty value whose save would overwrite the stored one.
