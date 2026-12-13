// Package inventory computes deterministic, non-authoritative inventory views.
package inventory

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"sort"

	"github.com/Parsa-Emami/Privattice/internal/contracts"
)

type Normalized struct {
	Snapshot contracts.InventorySnapshot
	EdgeSetHash string
}

func digest(value any) (string,error) {
	raw,err:=json.Marshal(value)
	if err!=nil{return "",err}
	sum:=sha256.Sum256(raw)
	return "sha256:"+hex.EncodeToString(sum[:]),nil
}

// Normalize preserves source IDs (unique within a tenant) and every assertion.
// It sorts independent copies, never rewrites authoritative storage or infers grants.
// Edges use explicit null permission and sorted JSON keys, as in C01.
func Normalize(ctx context.Context, input contracts.InventorySnapshot)(Normalized,[]contracts.ValidationError){
	if ctx==nil{ctx=context.Background()}
	if issues:=contracts.ValidateSnapshot(ctx,input);len(issues)>0{return Normalized{},issues}
	out:=input
	out.Entities=append(make([]contracts.Entity,0,len(input.Entities)),input.Entities...)
	out.Relationships=append(make([]contracts.Relationship,0,len(input.Relationships)),input.Relationships...)
	edges:=make([]map[string]any,0,len(out.Relationships))
	sort.Slice(out.Entities,func(i,j int)bool{return out.Entities[i].ID<out.Entities[j].ID})
	sort.Slice(out.Relationships,func(i,j int)bool{return out.Relationships[i].ID<out.Relationships[j].ID})
	for i:=range out.Relationships{
		if ctx.Err()!=nil{return Normalized{},contracts.ValidateSnapshot(ctx,input)}
		e:=&out.Relationships[i]
		if e.Permission!=nil{v:=*e.Permission;e.Permission=&v}
		p:=*e.Provenance;e.Provenance=&p
		c:=*e.Confidence;if c.Score==0{c.Score=0};e.Confidence=&c
		edges=append(edges,map[string]any{"id":e.ID,"kind":e.Kind,"from":e.From,"to":e.To,"tenant_id":e.TenantID,"effect":e.Effect,"permission":e.Permission,"provenance":map[string]any{"source_id":p.SourceID,"record_ref":p.RecordRef,"observed_at":p.ObservedAt},"confidence":map[string]any{"score":c.Score,"label":c.Label,"basis":c.Basis}})
	}
	if ctx.Err()!=nil{return Normalized{},contracts.ValidateSnapshot(ctx,input)}
	hash,err:=digest(edges)
	if err!=nil{return Normalized{},[]contracts.ValidationError{{Code:"NORMALIZATION_FAILED",Path:"/snapshot",Message:"Unable to encode normalized relationships."}}}
	if ctx.Err()!=nil{return Normalized{},contracts.ValidateSnapshot(ctx,input)}
	return Normalized{Snapshot:out,EdgeSetHash:hash},nil
}
