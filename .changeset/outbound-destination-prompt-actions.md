---
'@endora-commerce/mod-prompt-actions': patch
---

The administration assistant calls its LLM provider through the platform's guarded request: the credential's Base URL is reached only at a public address, or one listed in `OUTBOUND_ALLOWED_CIDRS`, checked as the request connects, within 120 s and an 8 MiB answer.
