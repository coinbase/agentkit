---
"@coinbase/agentkit": patch
---

Stopped `make_http_request` from following redirects, so a registered service can no longer redirect the request to an unregistered origin.
