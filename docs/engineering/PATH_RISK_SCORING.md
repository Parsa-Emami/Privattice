# C15 — Versioned explainable path risk ranking

Model: privattice-risk-v1. This is a transparent heuristic priority score, not CVSS, an effective authorization decision or a probability of compromise. It ranks only the paths actually returned by the bounded query, and never changes enumeration order or source inventory.

Permission severity (maximum 70): read=20, write=45, delete=55, admin=70, other exact tokens=35 neutral assumption, flagged as unclassified. Path proximity (maximum 30): (7 - hop count) x 5. Sum is the priority score out of 100. No severity is inferred from resource names, permission substrings or unrecorded facts.

Raw evidence confidence remains minimum edge confidence. Score confidence is distinct: raw confidence rounded to basis points, multiplied by evidence coverage. Missing verified resource criticality and live policy context each subtract 1500 basis points of coverage; unclassified permission subtracts another 3000. These penalties are versioned heuristic assumptions, not empirical calibration. The schema has no trusted resource criticality or policy facts yet. No missing source provenance is invented; invalid paths are rejected.

Ranking sorts score descending, adjusted confidence descending, relationship IDs lexicographically, then original path index. Partial search only ranks returned paths, not global top-N. Deadline/cancellation during ranking returns explicit unavailable ranking and preserves path result. No new traversal, write, provider or protected path. Browser displays rank, raw and adjusted confidence, factor explanations and missing facts. C15 evidence and exact-head CI pending; C19/C27 private acceptance and C28 hardware measurement remain pending.
