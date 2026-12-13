// Package graph builds disposable, bounded adjacency views of authoritative inventory.
package graph

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"sort"
	"unsafe"

	"github.com/Parsa-Emami/Privattice/internal/contracts"
	"github.com/Parsa-Emami/Privattice/internal/inventory"
)

const MaxProjectionBytes int64 = 8 << 20
const MaxOutDegree = 4096

type Limits struct {
	MaxBytes int64
	MaxDegree int
}
func DefaultLimits() Limits { return Limits{MaxProjectionBytes,MaxOutDegree} }

type Arc struct {
	RelationshipID string
	Target uint32
}
type Summary struct {
	SchemaVersion int `json:"schema_version"`
	TenantID string `json:"tenant_id"`
	SnapshotID string `json:"snapshot_id"`
	SnapshotRevision uint64 `json:"snapshot_revision"`
	SnapshotSHA256 string `json:"snapshot_sha256"`
	EdgeSetHash string `json:"edge_set_hash"`
	VertexCount int `json:"vertex_count"`
	EdgeCount int `json:"edge_count"`
	MaxOutDegree int `json:"max_out_degree"`
	ProjectionBytes int64 `json:"projection_bytes"`
	MemoryBudgetBytes int64 `json:"memory_budget_bytes"`
	Authoritative bool `json:"authoritative"`
	AuthorizationDecision bool `json:"authorization_decision"`
}

// CSR arrays are private; callers cannot mutate a projection through slices.
type Projection struct {
	summary Summary
	vertices []string
	offsets []uint32
	arcs []Arc
}
func (p *Projection) Summary() Summary { return p.summary }
func (p *Projection) Outgoing(id string) []Arc {
	i:=sort.SearchStrings(p.vertices,id)
	if i==len(p.vertices)||p.vertices[i]!=id{return nil}
	return append([]Arc(nil),p.arcs[p.offsets[i]:p.offsets[i+1]]...)
}
func (p *Projection) VertexID(index uint32) (string,bool) {
	if uint64(index)>=uint64(len(p.vertices)){return "",false}
	return p.vertices[index],true
}

type BuildError struct { Code string; Cause error }
func (e *BuildError) Error() string { return e.Code }
func (e *BuildError) Unwrap() error { return e.Cause }
func failure(code string) error { return &BuildError{Code:code} }
func interrupted(ctx context.Context) error {
	if errors.Is(ctx.Err(),context.DeadlineExceeded){return &BuildError{"GRAPH_DEADLINE_EXCEEDED",ctx.Err()}}
	return &BuildError{"GRAPH_CANCELLED",ctx.Err()}
}

// Build accepts an immutable stored revision and verifies its receipt. It never
// traverses paths, recursively follows cycles, commits data or resolves access.
func Build(ctx context.Context, stored inventory.StoredSnapshot, limits Limits)(*Projection,error){
	if ctx==nil{ctx=context.Background()}
	ctx,cancel:=context.WithTimeout(ctx,contracts.MaxValidationDuration);defer cancel()
	if ctx.Err()!=nil{return nil,interrupted(ctx)}
	if limits.MaxBytes<=0||limits.MaxBytes>MaxProjectionBytes||limits.MaxDegree<=0||limits.MaxDegree>MaxOutDegree{return nil,failure("GRAPH_INVALID_BUDGET")}
	s,c:=stored.Snapshot,stored.Commit
	if !c.Persisted||c.GraphProjectionCreated||c.Revision==0||c.TenantID!=s.TenantID||c.SnapshotID!=s.SnapshotID{return nil,failure("GRAPH_SOURCE_INVALID")}
	if len(s.Entities)>contracts.MaxEntities||len(s.Relationships)>contracts.MaxRelationships{return nil,failure("GRAPH_COUNT_LIMIT")}
	raw,err:=json.Marshal(s)
	if err!=nil{return nil,failure("GRAPH_SOURCE_INVALID")}
	sum:=sha256.Sum256(raw)
	if int64(len(raw))!=c.Bytes||c.SnapshotSHA256!="sha256:"+hex.EncodeToString(sum[:]){return nil,failure("GRAPH_SOURCE_INVALID")}
	if ctx.Err()!=nil{return nil,interrupted(ctx)}
	// Account for owned slice backing arrays, retained identifier bytes, the
	// summary and one temporary cursor array. Source decode/normalization is
	// separately bounded by the inventory contract, not this CSR byte budget.
	n,m:=len(s.Entities),len(s.Relationships)
	estimated:=int64(unsafe.Sizeof(Projection{}))+int64(n)*int64(unsafe.Sizeof(""))+int64(n+1)*4+int64(m)*int64(unsafe.Sizeof(Arc{}))+int64(n)*4
	estimated+=int64(len(s.TenantID)+len(s.SnapshotID)+len(c.SnapshotSHA256)+71)
	for _,v:=range s.Entities{estimated+=int64(len(v.ID))}
	for _,e:=range s.Relationships{estimated+=int64(len(e.ID))}
	if estimated>limits.MaxBytes{return nil,failure("GRAPH_MEMORY_LIMIT")}
	normalized,issues:=inventory.Normalize(ctx,s)
	if ctx.Err()!=nil{return nil,interrupted(ctx)}
	if len(issues)!=0{return nil,failure("GRAPH_SOURCE_INVALID")}
	p:=&Projection{vertices:make([]string,n),offsets:make([]uint32,n+1),arcs:make([]Arc,m)}
	for i,v:=range normalized.Snapshot.Entities{p.vertices[i]=v.ID}
	index:=func(id string)int{return sort.SearchStrings(p.vertices,id)}
	maxDegree:=0
	for _,e:=range normalized.Snapshot.Relationships{
		if ctx.Err()!=nil{return nil,interrupted(ctx)}
		i:=index(e.From)
		p.offsets[i+1]++
		degree:=int(p.offsets[i+1])
		if degree>limits.MaxDegree{return nil,failure("GRAPH_DEGREE_LIMIT")}
		if degree>maxDegree{maxDegree=degree}
	}
	for i:=1;i<len(p.offsets);i++{p.offsets[i]+=p.offsets[i-1]}
	cursor:=append(make([]uint32,0,n),p.offsets[:n]...)
	for _,e:=range normalized.Snapshot.Relationships{
		if ctx.Err()!=nil{return nil,interrupted(ctx)}
		i:=index(e.From);j:=index(e.To)
		p.arcs[cursor[i]]=Arc{RelationshipID:e.ID,Target:uint32(j)}
		cursor[i]++
	}
	if ctx.Err()!=nil{return nil,interrupted(ctx)}
	p.summary=Summary{SchemaVersion:1,TenantID:s.TenantID,SnapshotID:s.SnapshotID,SnapshotRevision:c.Revision,SnapshotSHA256:c.SnapshotSHA256,EdgeSetHash:normalized.EdgeSetHash,VertexCount:n,EdgeCount:m,MaxOutDegree:maxDegree,ProjectionBytes:estimated,MemoryBudgetBytes:limits.MaxBytes}
	return p,nil
}
