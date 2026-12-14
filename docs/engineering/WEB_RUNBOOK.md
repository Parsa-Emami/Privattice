# Privattice web and local runtime runbook

## Exact local toolchain

Use Node.js 24.24.0 with npm 11.21.3 and Go 1.27.5. The exact Node/npm and Go artifacts, source checksums and licenses are in docs/engineering/toolchain-lock.json. Go source builds are documented in docs/engineering/RESOURCE_LOCK.md. C03 uses only the Go standard library; there are no external Go modules or provider daemons.

## Unified local workspace

From a clean clone:

```sh
npm run setup
npm run doctor
npm start
```

Open http://127.0.0.1:4303. Setup compiles the engine into ignored dist/engine output. npm start starts the Go engine on loopback port 4304, waits for its versioned health contract, then starts the Node web server on port 4303. It owns both lifecycles and handles Ctrl+C/SIGTERM.

Use npm start -- --port 4313 --engine-port 4314 for another local instance. Both ports must be distinct and the bind address must remain numeric loopback. ops/local-runtime.json is the default nonsecret profile. The optional provider list is empty; a required but unimplemented provider fails closed.

## Health and API boundary

- GET /healthz reports Node web liveness only.
- GET /readyz verifies web assets and the supervised Go engine. It returns 503 when the engine is unavailable.
- GET /api/engine/v1/health proxies to the engine health route.
- GET /api/engine/v1/meta proxies to the versioned metadata contract.
- The engine binds only to loopback. The browser uses the same-origin web API; no client-controlled upstream URL or arbitrary proxy path exists.
- Engine metadata currently reports only the health capability and domainReady=false. Unimplemented domain routes return 404.

Web-only modes remain available for development or static previews: npm run dev and direct node scripts/serve-web.mjs use engineEnabled=false. Their readiness response is explicitly scoped to the web shell and does not imply that the Go engine is running.

## Browser tests

```sh
npx --no-install playwright install chromium
npm run test:browser
```

Playwright starts npm start, so the browser suite exercises the real supervised Go process and same-origin metadata route. WEB_TEST_CHROMIUM may select an operator-provided Chromium executable for tests; it does not change application configuration.

## Static web-only serving

For a static web-only preview or artifact:

```sh
npm run build
node scripts/serve-web.mjs --root dist/web --port 4303 --config ops/web/runtime-config.json
```

This server intentionally has no engine upstream and serves the web shell only. It must not be used to claim local engine readiness. C03 does not yet certify private hosted engine deployment, public ingress, TLS termination, authentication, storage or domain APIs.

## Private Linux host

The existing private-web Nginx/systemd examples remain web-shell deployment guidance. Do not expose the Go port, replace loopback with a wildcard bind, or set a public engine flag. A production/private engine service requires later task-specific authentication, storage, backup/restore, access-control and operational evidence. No domain, certificate, host or credentials are provisioned by this source commit.

## Update and rollback

Build and verify from a clean source commit. Keep the previous source/artifact available, switch only after checks pass, and verify web/engine readiness. C03 has no durable product state to restore; future storage changes must add their own compatible backup/restore and data-preservation evidence before update/rollback is accepted.

## Current limits

The responsive React shell, roadmap, bounded local JSON structure preview, Go health process and supervisor are implemented. Inventory import, graph construction/query, provenance inspection, simulation, persistence, authentication and restart/restore are not implemented by C03. C30 is the first full local usability gate; C40 is the full published OSS v1 gate.

## C31 complete local runtime candidate

See [ARTIFACTS.md](../release/ARTIFACTS.md). The new full package is distinct from the web-only preview. No public deployment or publication is authorized by packaging.
