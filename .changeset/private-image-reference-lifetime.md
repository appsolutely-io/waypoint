---
"@appsolutely-io/waypoint": minor
---

Require independent private-image reference lifetimes from `PrivateAttachmentPort`. Every successful upload must return a fresh opaque handle within its backing-service namespace, and idempotent removal may revoke only that handle. Delayed cleanup must leave other live upload handles readable, including across adapter wrappers and popup instances. Underlying bytes may still be deduplicated and existing retention/expiry policies apply.

### Upgrading

This is a behavioral compatibility change with unchanged TypeScript signatures. Adapters that return a content hash or shared object key must return a distinct handle per upload and revoke only that handle. Check that two uploads of identical bytes remain independently readable when either handle is removed, including delayed and repeated removal. See the private attachment reference lifetime contract in `docs/form-fill-protocol.md`.
