# C26 — Graph benchmark evidence template

**Protocol, not observed results.** Actual observations belong in `docs/evidence/C26.json` after exact-source CI. C28 independently measures whole-system CPU/RSS/disk, saturation and restart. Go allocation bytes are not RSS.

```sh
npm run validate:plan
go test ./...
GOMAXPROCS=2 go test ./tests -run '^$' -bench '^BenchmarkC26Target$' -benchtime=3x -count=1 -benchmem -timeout=90s
```

The benchmark runs a real disk-backed query with receipt validation, normalization, CSR construction, enumeration and ranking under one two-second deadline. Workloads are compact deterministic 2,000/10,000 and 10,000/50,000 vertex/edge graphs, with a two-hop queried component and disconnected cyclic component. This is not worst-case topology proof. Count and byte caps are independent; not all count-limit snapshots fit the 15 MiB object or 8 MiB estimated CSR budget. The workflow records checkout/tree, Go version, kernel, CPU, RAM, disk, elapsed ns/op and max-ns/op, B/op, allocs/op, snapshot-B, csr-B and GOMAXPROCS. Each measured operation must finish within two seconds and estimated CSR must fit 8 MiB. Negative tests verify over-degree, over-count, query caps, cycles, deadline/cancellation, deterministic reordered input, changed allow to deny and unchanged manifest after analysis/restart. If target fails, retain failure and measure a documented smaller limit before certification. No target-hardware or concurrent service capacity claim before C28. Synthetic temporary storage only.
