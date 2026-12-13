// Package remediation evaluates hypothetical changes without modifying inventory.
package remediation

import (
	"context"
	"errors"
	"regexp"
	"sort"
	"time"

	"github.com/Parsa-Emami/Privattice/internal/contracts"
	"github.com/Parsa-Emami/Privattice/internal/graph"
	"github.com/Parsa-Emami/Privattice/internal/inventory"
)

const MaxRemovedRelationships = 8
const SimulationVersion = "privattice-edge-removal-v1"
var idPattern=regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$`)
var hashPattern=regexp.MustCompile(`^sha256:[a-f0-9]{64}$`)
type SimulationError struct{Code string}
func(e *SimulationError)Error()string{return e.Code}
func fail(code string)error{return &SimulationError{code}}

type Request struct {
	SchemaVersion int `json:"schema_version"`
	TenantID string `json:"tenant_id"`
	SnapshotID string `json:"snapshot_id"`
	SnapshotSHA256 string `json:"snapshot_sha256"`
	EdgeSetHash string `json:"edge_set_hash"`
	SourceEntityID string `json:"source_entity_id"`
	RemovedRelationshipIDs []string `json:"removed_relationship_ids"`
	MaxDepth int `json:"max_depth"`
	MaxExpandedVertices int `json:"max_expanded_vertices"`
	DeadlineMS int `json:"deadline_ms"`
}
type Reachability struct {
	Status string `json:"status"`
	TruncationReason string `json:"truncation_reason,omitempty"`
	ReachableTargets []string `json:"reachable_targets"`
	ExpandedVertices int `json:"expanded_vertices"`
	ExaminedEdges int `json:"examined_edges"`
}
type Result struct {
	SchemaVersion int `json:"schema_version"`
	SimulationVersion string `json:"simulation_version"`
	Status string `json:"status"`
	TruncationReason string `json:"truncation_reason,omitempty"`
	Claim string `json:"claim"`
	TenantID string `json:"tenant_id"`
	SnapshotID string `json:"snapshot_id"`
	SnapshotRevision uint64 `json:"snapshot_revision"`
	SourceSnapshotDigest string `json:"source_snapshot_digest"`
	OriginalEdgeSetHash string `json:"original_edge_set_hash"`
	ProjectedEdgeSetHash string `json:"projected_edge_set_hash"`
	SourceEntityID string `json:"source_entity_id"`
	RemovedRelationshipIDs []string `json:"removed_relationship_ids"`
	Before Reachability `json:"before"`
	After Reachability `json:"after"`
	ChangedTargetsKnown bool `json:"changed_targets_known"`
	LostReachableTargets []string `json:"lost_reachable_targets"`
	GainedReachableTargets []string `json:"gained_reachable_targets"`
	SourceSnapshotUnchanged bool `json:"source_snapshot_unchanged"`
	AuthoritativeAccessDecision bool `json:"authoritative_access_decision"`
}
func(q Request)Validate()error{
	if q.SchemaVersion!=1||!idPattern.MatchString(q.TenantID)||!idPattern.MatchString(q.SnapshotID)||!hashPattern.MatchString(q.SnapshotSHA256)||!hashPattern.MatchString(q.EdgeSetHash)||!idPattern.MatchString(q.SourceEntityID){return fail("SIMULATION_INVALID_REQUEST")}
	if len(q.RemovedRelationshipIDs)<1||len(q.RemovedRelationshipIDs)>MaxRemovedRelationships||q.MaxDepth<1||q.MaxDepth>graph.MaxQueryDepth||q.MaxExpandedVertices<1||q.MaxExpandedVertices>graph.MaxExpandedVertices||q.DeadlineMS<1||q.DeadlineMS>graph.MaxQueryDeadlineMS{return fail("SIMULATION_LIMIT")}
	seen:=map[string]bool{};for _,id:=range q.RemovedRelationshipIDs{if !idPattern.MatchString(id)||seen[id]{return fail("SIMULATION_INVALID_REMOVAL")};seen[id]=true}
	return nil
}

// Simulate accepts only a stored, receipt-verified snapshot. No repository
// writer is called. The filtered copy is normalized for its projected hash,
// never passed off as a committed revision.
func Simulate(ctx context.Context,stored inventory.StoredSnapshot,q Request)(Result,error){
	if err:=q.Validate();err!=nil{return Result{},err}
	if ctx==nil{ctx=context.Background()}
	ctx,cancel:=context.WithTimeout(ctx,time.Duration(q.DeadlineMS)*time.Millisecond);defer cancel()
	s,c:=stored.Snapshot,stored.Commit
	if s.TenantID!=q.TenantID||s.SnapshotID!=q.SnapshotID||c.SnapshotSHA256!=q.SnapshotSHA256{return Result{},fail("SIMULATION_SOURCE_MISMATCH")}
	projection,err:=graph.Build(ctx,stored,graph.DefaultLimits());if err!=nil{return Result{},err}
	if projection.Summary().EdgeSetHash!=q.EdgeSetHash{return Result{},fail("SIMULATION_SOURCE_MISMATCH")}
	kind:="";for _,v:=range s.Entities{if v.ID==q.SourceEntityID{kind=v.Kind}}
	if kind!="principal"&&kind!="group"{return Result{},fail("SIMULATION_SOURCE_ENTITY_INVALID")}
	removed:=append([]string(nil),q.RemovedRelationshipIDs...);sort.Strings(removed)
	mask:=map[string]bool{};for _,id:=range removed{mask[id]=true}
	edges:=make(map[string]*contracts.Relationship,len(s.Relationships))
	filtered:=s
	filtered.Relationships=make([]contracts.Relationship,0,len(s.Relationships))
	for i:=range s.Relationships{
		if err:=ctx.Err();err!=nil{return Result{},err}
		e:=&s.Relationships[i];edges[e.ID]=e
		if !mask[e.ID]{filtered.Relationships=append(filtered.Relationships,*e)}
	}
	for _,id:=range removed{if edges[id]==nil{return Result{},fail("SIMULATION_RELATIONSHIP_NOT_FOUND")}}
	normalized,issues:=inventory.Normalize(ctx,filtered)
	if err:=ctx.Err();err!=nil{return Result{},err}
	if len(issues)!=0{return Result{},fail("SIMULATION_PROJECTION_INVALID")}
	out:=Result{SchemaVersion:1,SimulationVersion:SimulationVersion,Status:"complete",Claim:"hypothetical_potential_reachability",TenantID:s.TenantID,SnapshotID:s.SnapshotID,SnapshotRevision:c.Revision,SourceSnapshotDigest:c.SnapshotSHA256,OriginalEdgeSetHash:q.EdgeSetHash,ProjectedEdgeSetHash:normalized.EdgeSetHash,SourceEntityID:q.SourceEntityID,RemovedRelationshipIDs:removed,SourceSnapshotUnchanged:true,LostReachableTargets:[]string{},GainedReachableTargets:[]string{}}
	out.Before=reachable(ctx,projection,edges,nil,q)
	out.After=reachable(ctx,projection,edges,mask,q)
	if out.Before.Status!="complete"||out.After.Status!="complete"{
		out.Status="partial";out.TruncationReason=out.Before.TruncationReason
		if out.TruncationReason==""{out.TruncationReason=out.After.TruncationReason}
		return out,nil
	}
	out.ChangedTargetsKnown=true
	out.LostReachableTargets=difference(out.Before.ReachableTargets,out.After.ReachableTargets)
	out.GainedReachableTargets=difference(out.After.ReachableTargets,out.Before.ReachableTargets)
	// Edge removal cannot create reachability. Never return a false delta.
	if len(out.GainedReachableTargets)!=0{return Result{},fail("SIMULATION_INVARIANT_FAILED")}
	return out,nil
}

func difference(a,b []string)[]string{
	set:=make(map[string]bool,len(b));for _,id:=range b{set[id]=true}
	out:=[]string{};for _,id:=range a{if !set[id]{out=append(out,id)}};return out
}

// Breadth-first reachability explores membership edges once at shortest
// depth, then terminal allow grants. It does not enumerate all paths or use
// deny assertions as positive evidence. Each pass has explicit work limits;
// both passes share one deadline. A partial pass cannot prove lost access.
func reachable(ctx context.Context,p *graph.Projection,edges map[string]*contracts.Relationship,mask map[string]bool,q Request)Reachability{
	type item struct{id string;depth int}
	out:=Reachability{Status:"complete",ReachableTargets:[]string{}}
	queue:=[]item{{q.SourceEntityID,0}}
	visited:=map[string]bool{q.SourceEntityID:true}
	targets:=map[string]bool{}
	deferredGroups:=map[string]bool{}
	deferredTargets:=map[string]bool{}
	stop:=false
	interrupt:=func()bool{
		if err:=ctx.Err();err!=nil{
			out.Status="partial";out.TruncationReason="CANCELLED"
			if errors.Is(err,context.DeadlineExceeded){out.TruncationReason="DEADLINE_EXCEEDED"}
			return true
		};return false
	}
	limit:=func(reason string){out.Status="partial";out.TruncationReason=reason;stop=true}
	for i:=0;i<len(queue)&&!stop;i++{
		if interrupt(){break}
		if out.ExpandedVertices>=q.MaxExpandedVertices{limit("EXPANSION_LIMIT");break}
		current:=queue[i];out.ExpandedVertices++
		for _,arc:=range p.Outgoing(current.id){
			if interrupt(){stop=true;break}
			if out.ExaminedEdges>=graph.MaxExaminedEdges{limit("EDGE_LIMIT");break}
			out.ExaminedEdges++
			if mask[arc.RelationshipID]{continue}
			e:=edges[arc.RelationshipID]
			if e==nil{limit("PROVENANCE_UNAVAILABLE");break}
			switch{
			case e.Kind=="member_of"&&e.Effect=="membership":
				if visited[e.To]{continue}
				if current.depth>=q.MaxDepth{deferredGroups[e.To]=true;continue}
				visited[e.To]=true;queue=append(queue,item{e.To,current.depth+1})
			case e.Kind=="grants"&&e.Effect=="allow":
				if targets[e.To]{continue}
				if current.depth>=q.MaxDepth{deferredTargets[e.To]=true;continue}
				targets[e.To]=true
			}
		}
	}
	if out.Status=="complete"&&!interrupt(){
		for id:=range deferredGroups{if !visited[id]{limit("DEPTH_LIMIT");break}}
		if out.Status=="complete"{for id:=range deferredTargets{if !targets[id]{limit("DEPTH_LIMIT");break}}}
	}
	for id:=range targets{out.ReachableTargets=append(out.ReachableTargets,id)}
	sort.Strings(out.ReachableTargets)
	return out
}
