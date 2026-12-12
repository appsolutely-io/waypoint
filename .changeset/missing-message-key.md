---
"@appsolutely-io/waypoint": minor
---

The standalone formatter (`/messages`) no longer throws in development for a key its catalogue lacks: it shows the key itself and logs a one-time console warning instead, so a host test that expected the throw must check for the warning. The web chat now does the same for a key that is really missing, instead of leaving an empty label, while a key whose catalogue is still loading stays quiet until it arrives. The web chat reports each gap once per shipped catalogue (`en`, `zh-Hans`), whatever locale tag chose it; the standalone formatter reports it under the locale you pass.

### Upgrading

- Tests of `createFormatter(locale, catalogue)` from `/messages` must replace a development-mode missing-key exception assertion with the returned key and a one-time `console.warn` assertion. Code that catches the exception to detect incomplete translations must validate its catalogue explicitly instead. Production still returns the key without that warning.
- The stock web formatter now displays an actually missing key instead of an empty label, after the relevant lazy catalogue has loaded. Update empty-label assertions. Warning deduplication is per key and catalogue: the standalone formatter uses the supplied locale; the web chat uses the selected `en` or `zh-Hans` catalogue, so two locale tags selecting the same shipped catalogue do not produce two warnings.
