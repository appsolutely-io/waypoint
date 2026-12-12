---
"@appsolutely-io/waypoint": minor
---

The scripted host from `/testing` now treats the same reply with its object keys in another order as a replay instead of a conflict, and takes an opt-in `{ profile: "negotiated" }` that negotiates as a conforming host, so a test client can reach Stop; the default `legacy` profile negotiates as before.

### Upgrading

- `/testing` changes `createScriptedTransport(now?)` to `createScriptedTransport(now?, options?: ScriptedTransportOptions)`. Existing calls keep the `legacy` negotiation. To test negotiated features such as Stop, pass `createScriptedTransport(now, { profile: "negotiated" })`, or `undefined` for the default clock, and allow its agreement id and intersection of offered/supported capabilities. Use the legacy default only when its fixed protocol-1.0 capabilities and lack of an agreement are the behavior the test needs.
- Tests that expected a replay conflict from object-key order alone must expect the original reply result instead. The helper compares nested objects by content, ignoring `protocol`; a changed body under the same `clientReplyId` still conflicts and array order still matters. Under a negotiated agreement without `reply-stop`, expect a stopped message to be read as `failed`.
