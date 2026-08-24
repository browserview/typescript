# AGENTS.md — @browserview/typescript

TypeScript client for the browserview.io API. Single-file SDK: all source lives in `src/index.ts`, compiled to `dist/` by `tsc`.

## Commands

- Build: `npm run build`
- Test: `npm test` (builds, then runs `test/smoke.mjs` against `dist/` — fully offline, stubs `globalThis.fetch`, no framework, plain `node:assert`)
- Publish: `npm publish` (`prepublishOnly` rebuilds; `.npmrc` reads `${NPM_TOKEN}` — kept in the gitignored `.env`: `set -a; . ./.env; set +a; npm publish`)

## Layout

- `src/index.ts` — entire SDK: `BrowserView` client, `Sessions` resource, `AgentClient`, `BrowserViewError`, all exported types.
- `test/smoke.mjs` — offline behavioral tests. Add assertions here for any request/response behavior change.
- `dist/` — build output, gitignored, published via `files: ["dist"]`.

## Conventions

- Zero runtime dependencies; Node 18+ (global `fetch`). Keep it that way.
- Response field names mirror the API's snake_case (`viewer_url`, `mem_limit_bytes`); request option names are camelCase (`startUrl`) and mapped explicitly in `Sessions.create`.
- Only send request fields the caller explicitly set (server defaults win).
- 429/503 retried for every method (server never commits a create before those); network errors retried only for GET/DELETE.
- Public surface only: never expose or document admin-only API endpoints/fields. The README documents only what the production API (`https://sessions.browserview.io`) serves.
- The hosted-agent client (`AgentClient` via `sessions.agent()`, `agentModels()`, `agent` create option, `"agent"` token scope) wraps `/sessions/{id}/agent/*` + `/agent/models`. Event shapes follow `control.browserview.io/spec/events.schema.json`. POST streams are never retried (a retry would double-send the message); a dropped turn stream is resumed via `/agent/events?after=&turn=&follow=1`.

## Release

1. Bump `version` in `package.json`.
2. `npm test`
3. Commit, tag `v<version>`, push with tags (remote: `git@browserview.github.com:browserview/typescript.git`).
4. `set -a; . ./.env; set +a; npm publish`
