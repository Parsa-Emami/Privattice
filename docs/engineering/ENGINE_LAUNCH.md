# C03 local engine launch and process supervision

## Process topology

```text
npm start
  └── scripts/start-local.mjs (supervisor)
       ├── Go engine: 127.0.0.1:4304
       │    ├── GET /healthz
       │    ├── GET /readyz
       │    └── GET /api/v1/meta
       └── Node web server: 127.0.0.1:4303
            ├── GET /healthz
            ├── GET /readyz
            ├── GET /api/engine/v1/health  -> Go /healthz
            └── GET /api/engine/v1/meta    -> Go /api/v1/meta
```

The default ports and numeric loopback bind are defined in ops/local-runtime.json. The web and engine ports must differ. The launcher rejects wildcard/public binds, malformed ports and unselected required providers. CLI overrides are supported for running multiple local checkouts:

```sh
npm start -- --port 4313 --engine-port 4314
```

Only the web server is reachable by the browser. The Go engine has no public listener; its HTTP responses are proxied through a fixed same-origin route allowlist. Arbitrary /api/* paths are not forwarded.

## Typed engine contract

GET /api/engine/v1/meta returns a versioned object with:

- schemaVersion: 1 and apiVersion: "v1".
- service: "privattice-engine", status: "ready" and the compiled engine version.
- capabilities: ["health"].
- domainReady: false.

The web client validates this exact shape before displaying the engine as healthy. It never treats the health response as proof of domain functionality. Unknown domain routes return 404; no placeholder success response is emitted.

## Health semantics

- Web /healthz is liveness for the Node web process only.
- Web /readyz verifies built web assets and, in supervised mode, the real Go health endpoint. It returns 503 if the engine is not ready.
- Go /healthz and /readyz report the minimal engine process contract only.
- Web-only development/static serving keeps engineEnabled=false and does not claim engine readiness.

All health and metadata responses are no-store. Both processes bind to numeric loopback. The web and engine reject non-loopback Host headers; the proxy target is constructed by the supervisor, never from browser input.

## Lifecycle and failure behavior

1. The supervisor validates the versioned local runtime configuration.
2. It verifies the compiled engine binary exists.
3. It starts the Go process and waits for a schema-valid health response before binding the web server.
4. If the engine exits before readiness, startup fails.
5. If the web port is occupied or web startup otherwise fails, the supervisor terminates the engine; no orphan process remains.
6. On SIGINT, SIGTERM or an external abort signal, the supervisor closes the web listener, sends SIGTERM to Go and waits for graceful shutdown. It escalates to SIGKILL only after the bounded grace period.
7. If the engine crashes after startup, the supervisor closes the web listener and exits unsuccessfully.

The engine itself uses bounded HTTP timeouts and a five-second graceful shutdown context. There is no provider daemon or external service in this profile. If a future configuration declares a required provider before that provider is implemented and pinned, startup fails explicitly with REQUIRED_PROVIDER_UNAVAILABLE.

## Current capability boundary

C03 establishes a real local Go process, versioned health metadata, same-origin transport, startup ordering, supervision and clean termination. It does not implement inventory import, authorization decisions, graph traversal, simulation, storage, credentials, durable jobs or restore. The authoritative inventory/graph invariants remain future domain work; a graph path must never be represented as an effective authorization decision.
