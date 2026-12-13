package inventory

import (
	"context"

	"github.com/Parsa-Emami/Privattice/internal/contracts"
)

// NormalizeAndInspect preserves each source assertion, including opposing
// effects, in deterministic ID order. It never resolves effective access.
func NormalizeAndInspect(ctx context.Context, snapshot contracts.InventorySnapshot) (Normalized, contracts.ProvenanceInspection, []contracts.ValidationError) {
	if ctx == nil {
		ctx = context.Background()
	}
	ctx, cancel := context.WithTimeout(ctx, contracts.MaxValidationDuration)
	defer cancel()
	normalized, issues := Normalize(ctx, snapshot)
	if len(issues) != 0 {
		return Normalized{}, contracts.ProvenanceInspection{}, issues
	}
	type scope struct{ tenant, from, to, permission string }
	type effects struct{ allow, deny bool }
	groups := make(map[scope]effects)
	key := func(e contracts.Relationship) scope {
		return scope{e.TenantID, e.From, e.To, *e.Permission}
	}
	for _, e := range normalized.Snapshot.Relationships {
		if ctx.Err() != nil {
			return Normalized{}, contracts.ProvenanceInspection{}, contracts.ValidateSnapshot(ctx, snapshot)
		}
		if e.Kind != "grants" {
			continue
		}
		k := key(e)
		v := groups[k]
		if e.Effect == "allow" {
			v.allow = true
		} else if e.Effect == "deny" {
			v.deny = true
		}
		groups[k] = v
	}
	out := contracts.ProvenanceInspection{
		Assertions: make([]contracts.InspectedAssertion, 0, len(normalized.Snapshot.Relationships)),
		AuthorizationDecision: false,
	}
	for _, v := range groups {
		if v.allow && v.deny {
			out.ConflictGroupCount++
		}
	}
	for _, e := range normalized.Snapshot.Relationships {
		if ctx.Err() != nil {
			return Normalized{}, contracts.ProvenanceInspection{}, contracts.ValidateSnapshot(ctx, snapshot)
		}
		conflict := false
		if e.Kind == "grants" {
			v := groups[key(e)]
			conflict = v.allow && v.deny
		}
		var permission *string
		if e.Permission != nil {
			value := *e.Permission
			permission = &value
		}
		out.Assertions = append(out.Assertions, contracts.InspectedAssertion{
			ID: e.ID, Kind: e.Kind, From: e.From, To: e.To, TenantID: e.TenantID,
			Effect: e.Effect, Permission: permission, Provenance: *e.Provenance,
			Confidence: *e.Confidence, Conflicting: conflict,
		})
	}
	if ctx.Err() != nil {
		return Normalized{}, contracts.ProvenanceInspection{}, contracts.ValidateSnapshot(ctx, snapshot)
	}
	return normalized, out, nil
}
