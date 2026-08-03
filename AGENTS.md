# AGENTS.md — @browserview/typescript

TypeScript client for the browserview.io API. Single-file SDK: all source lives in `src/index.ts`, compiled to `dist/` by `tsc`.

## Commands

- Build: `npm run build`
- Test: `npm test` (builds, then runs `test/smoke.mjs` against `dist/` — fully offline, stubs `globalThis.fetch`, no framework, plain `node:assert`)
- Publish: `npm publish` (`prepublishOnly` rebuilds; requires `NPM_TOKEN` in the environment — see `.npmrc`)

## Layout

- `src/index.ts` — entire SDK: `BrowserView` client, `Sessions` resource, `BrowserViewError`, all exported types.
- `test/smoke.mjs` — offline behavioral tests. Add assertions here for any request/response behavior change.
- `dist/` — build output, gitignored, published via `files: ["dist"]`.

## Conventions

- Zero runtime dependencies; Node 18+ (global `fetch`). Keep it that way.
- Response field names mirror the API's snake_case (`viewer_url`, `mem_limit_bytes`); request option names are camelCase (`startUrl`) and mapped explicitly in `Sessions.create`.
- Only send request fields the caller explicitly set (server defaults win).
- 429/503 retried for every method (server never commits a create before those); network errors retried only for GET/DELETE.
- The API contract source of truth is the browserview.io orchestrator; docs: https://browserview.io/docs/api and https://browserview.io/llms-full.txt

## Release

1. Bump `version` in `package.json`.
2. `npm test`
3. Commit, tag `v<version>`, push with tags.
4. `NPM_TOKEN=... npm publish`
