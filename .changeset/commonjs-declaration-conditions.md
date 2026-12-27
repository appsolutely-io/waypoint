---
"@appsolutely-io/waypoint": patch
---

Provide separate declaration files for CommonJS and ESM consumers at every code entry point, fixing TS1479 in CommonJS TypeScript projects using node16 module resolution. Upgrade the package to receive the corrected declarations; no changes to existing imports or tsconfig are required. Using type-only re-exports as runtime values is now rejected by the compiler instead of failing at runtime.
