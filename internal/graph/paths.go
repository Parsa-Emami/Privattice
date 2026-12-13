package graph

import (
	"context"
	"errors"
	"sort"
	"time"

	"github.com/Parsa-Emami/Privattice/internal/contracts"
	"github.com/Parsa-Emami/Privattice/internal/inventory"
)

const (
	MaxQueryDepth = 6
	MaxQueryPaths = 100
	MaxExpandedVertices = 10000
	MaxExaminedEdges = 50000
	MaxQueryDeadlineMS = 2000
)
type PathQuery struct {
	SourceEntityID string `json:"source_entity_id"`
	TargetEntityID string `json:"target_entity_id"`
	MaxDepth int `json:"max_depth"`
	MaxPaths int `json:"max_paths"`
	MaxExpandedVertices int `json:"max_expanded_vertices"`
	DeadlineMS int `json:"deadline_ms"`
}
type AccessPath struct {
	EntityIDs []string `json:"entity_ids"`
	RelationshipIDs []string `json:"relationship_ids"`
	Permission string `json:"permission"`
	Confidence float64 `json:"confidence"`
	ProvenanceRecordRefs []string `json:"provenance_record_refs"`
}
type PathResult struct {
	SchemaVersion int `json:"schema_version"`
	Status string `json:"status"`
	Claim string `json:"claim"`
	AuthoritativeAccessDecision bool `json:"authoritative_access_decision"`
	Truncated bool `json:"truncated"`
	TruncationReason string `json:"truncation_reason,omitempty"`
	SnapshotID string `json:"snapshot_id"`
	TenantID string `json:"tenant_id"`
	SnapshotRevision uint64 `json:"snapshot_revision"`
	SnapshotSHA256 string `json:"snapshot_sha256"`
	EdgeSetHash string `json:"edge_set_hash"`
	Paths []AccessPath `json:"paths"`
	CycleEdgesIgnored []string `json:"cycle_edges_ignored_for_revisit"`
	ExpandedVertices int `json:"expanded_vertices"`
	ExaminedEdges int `json:"examined_edges"`
}
func (q PathQuery) Validate() error {
	if q.MaxDepth<1||q.MaxDepth>MaxQueryDepth||q.MaxPaths<1||q.MaxPaths>MaxQueryPaths||
		q.MaxExpandedVertices<1||q.MaxExpandedVertices>MaxExpandedVertices||q.DeadlineMS<1||q.DeadlineMS>MaxQueryDeadlineMS{return failure("QUERY_LIMIT_EXCEEDED")}
	if q.SourceEntityID==""||q.TargetEntityID==""||q.SourceEntityID==q.TargetEntityID{return failure("QUERY_ENDPOINT_INVALID")}
	return nil
}

// Enumerate traverses simple paths of membership assertions followed by an
// allow grant. Deny assertions are retained in inventory but never manufacture
// positive paths. A potential path is not a policy or authorization decision.
func Enumerate(ctx context.Context,stored inventory.StoredSnapshot,expectedEdgeHash string,q PathQuery)(PathResult,error){
	if err:=q.Validate();err!=nil{return PathResult{},err}
	if ctx==nil{ctx=context.Background()}
	ctx,cancel:=context.WithTimeout(ctx,time.Duration(q.DeadlineMS)*time.Millisecond);defer cancel()
	p,err:=Build(ctx,stored,DefaultLimits())
	if err!=nil{return PathResult{},err}
	s:=p.Summary()
	if expectedEdgeHash!=s.EdgeSetHash{return PathResult{},failure("PROJECTION_HASH_MISMATCH")}
	sourceKind,targetKind:="",""
	for _,v:=range stored.Snapshot.Entities{if v.ID==q.SourceEntityID{sourceKind=v.Kind};if v.ID==q.TargetEntityID{targetKind=v.Kind}}
	if (sourceKind!="principal"&&sourceKind!="group")||targetKind!="resource"{return PathResult{},failure("QUERY_ENDPOINT_INVALID")}
	index:=func(id string)int{return sort.SearchStrings(p.vertices,id)}
	start,target:=index(q.SourceEntityID),index(q.TargetEntityID)
	// This lookup retains only bounded references to authoritative records.
	edges:=make(map[string]*contracts.Relationship,len(stored.Snapshot.Relationships))
	for i:=range stored.Snapshot.Relationships{if ctx.Err()!=nil{return PathResult{},interrupted(ctx)};e:=&stored.Snapshot.Relationships[i];edges[e.ID]=e}
	out:=PathResult{SchemaVersion:1,Status:"complete",Claim:"potential_access_path",SnapshotID:s.SnapshotID,TenantID:s.TenantID,SnapshotRevision:s.SnapshotRevision,SnapshotSHA256:s.SnapshotSHA256,EdgeSetHash:s.EdgeSetHash,Paths:make([]AccessPath,0),CycleEdgesIgnored:make([]string,0)}
	visited:=make([]bool,len(p.vertices));visited[start]=true
	entityPath:=[]string{q.SourceEntityID}
	edgePath:=make([]string,0,q.MaxDepth)
	refs:=make([]string,0,q.MaxDepth)
	cycles:=make(map[string]bool)
	stop:=false
	partial:=func(reason string,halt bool){out.Status="partial";out.Truncated=true;if out.TruncationReason==""||halt{out.TruncationReason=reason};if halt{stop=true}}
	check:=func()bool{
		if ctx.Err()!=nil{reason:="CANCELLED";if errors.Is(ctx.Err(),context.DeadlineExceeded){reason="DEADLINE_EXCEEDED"};partial(reason,true)}
		return !stop
	}
	var walk func(int,float64)
	walk=func(v int,confidence float64){
		if !check(){return}
		if out.ExpandedVertices>=q.MaxExpandedVertices{partial("EXPANSION_LIMIT",true);return}
		out.ExpandedVertices++
		for _,arc:=range p.arcs[p.offsets[v]:p.offsets[v+1]]{
			if !check(){return}
			if out.ExaminedEdges>=MaxExaminedEdges{partial("EDGE_LIMIT",true);return}
			out.ExaminedEdges++
			e:=edges[arc.RelationshipID]
			if e==nil{partial("PROVENANCE_UNAVAILABLE",true);return}
			next:=int(arc.Target)
			if e.Kind=="grants"&&(e.Effect!="allow"||next!=target){continue}
			if visited[next]{cycles[e.ID]=true;continue}
			if len(edgePath)>=q.MaxDepth{partial("DEPTH_LIMIT",false);continue}
			nextConfidence:=min(confidence,e.Confidence.Score)
			entityPath=append(entityPath,p.vertices[next]);edgePath=append(edgePath,e.ID);refs=append(refs,e.Provenance.RecordRef)
			if next==target{
				// Report PATH_LIMIT only when another valid path actually exists.
				if len(out.Paths)>=q.MaxPaths{partial("PATH_LIMIT",true)}else{
					out.Paths=append(out.Paths,AccessPath{append([]string(nil),entityPath...),append([]string(nil),edgePath...),*e.Permission,nextConfidence,append([]string(nil),refs...)})
				}
			}else{
				visited[next]=true;walk(next,nextConfidence);visited[next]=false
			}
			entityPath=entityPath[:len(entityPath)-1];edgePath=edgePath[:len(edgePath)-1];refs=refs[:len(refs)-1]
			if stop{return}
		}
	}
	walk(start,1)
	check()
	for id:=range cycles{out.CycleEdgesIgnored=append(out.CycleEdgesIgnored,id)}
	sort.Strings(out.CycleEdgesIgnored)
	return out,nil
}
