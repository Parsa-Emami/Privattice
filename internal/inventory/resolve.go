package inventory

import (
	"context"
	"errors"
	"regexp"
	"sort"
	"strings"

	"github.com/Parsa-Emami/Privattice/internal/contracts"
)

const PrecedenceVersion = "privattice-source-precedence-v1"
const MaxResolutionSnapshots = 8
const MaxResolutionEvidence = 256
const MaxResolutionScanned = 50000

var resolveID=regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$`)
var resolveDigest=regexp.MustCompile(`^sha256:[a-f0-9]{64}$`)
type ResolutionError struct{ Code string }
func(e *ResolutionError)Error()string{return e.Code}
func resolveError(code string)error{return &ResolutionError{code}}
type SnapshotReference struct {
	SnapshotID string `json:"snapshot_id"`
	SnapshotSHA256 string `json:"snapshot_sha256"`
}
type ResolutionRequest struct {
	SchemaVersion int `json:"schema_version"`
	TenantID string `json:"tenant_id"`
	From string `json:"from"`
	To string `json:"to"`
	Permission string `json:"permission"`
	PolicyVersion string `json:"policy_version"`
	SourcePrecedence []string `json:"source_precedence"`
	Snapshots []SnapshotReference `json:"snapshots"`
}
type ResolutionEvidence struct {
	SnapshotID string `json:"snapshot_id"`
	SnapshotSHA256 string `json:"snapshot_sha256"`
	SnapshotRevision uint64 `json:"snapshot_revision"`
	Priority int `json:"priority"`
	Assertion contracts.Relationship `json:"assertion"`
}
type ResolutionResult struct {
	SchemaVersion int `json:"schema_version"`
	PolicyVersion string `json:"policy_version"`
	TenantID string `json:"tenant_id"`
	From string `json:"from"`
	To string `json:"to"`
	Permission string `json:"permission"`
	SourcePrecedence []string `json:"source_precedence"`
	Status string `json:"status"`
	Reason string `json:"reason"`
	PreferredEffect string `json:"preferred_effect,omitempty"`
	PreferredSource string `json:"preferred_source,omitempty"`
	Evidence []ResolutionEvidence `json:"evidence"`
	ResolutionSHA256 string `json:"resolution_sha256"`
	AuthorizationDecision bool `json:"authorization_decision"`
	InventoryMutated bool `json:"inventory_mutated"`
}
func(q ResolutionRequest)Validate()error{
	if q.SchemaVersion!=1||q.PolicyVersion!=PrecedenceVersion||!resolveID.MatchString(q.TenantID)||!resolveID.MatchString(q.From)||!resolveID.MatchString(q.To)||q.From==q.To||strings.TrimSpace(q.Permission)==""||len(q.Permission)>128{return resolveError("RESOLUTION_INVALID_REQUEST")}
	if len(q.Snapshots)<1||len(q.Snapshots)>MaxResolutionSnapshots||len(q.SourcePrecedence)<1||len(q.SourcePrecedence)>MaxResolutionSnapshots{return resolveError("RESOLUTION_LIMIT")}
	seen:=map[string]bool{}
	for _,id:=range q.SourcePrecedence{if !resolveID.MatchString(id)||seen[id]{return resolveError("RESOLUTION_INVALID_PRECEDENCE")};seen[id]=true}
	seen=map[string]bool{}
	for _,ref:=range q.Snapshots{if !resolveID.MatchString(ref.SnapshotID)||!resolveDigest.MatchString(ref.SnapshotSHA256)||seen[ref.SnapshotID]{return resolveError("RESOLUTION_INVALID_REFERENCE")};seen[ref.SnapshotID]=true}
	return nil
}

// ResolveGrant compares explicit source precedence for one exact grant scope.
// It reads immutable snapshots through the authoritative repository only.
// A preferred assertion is an evidence interpretation, not effective access.
func ResolveGrant(ctx context.Context,repo Repository,q ResolutionRequest)(ResolutionResult,error){
	if err:=q.Validate();err!=nil{return ResolutionResult{},err}
	if ctx==nil{ctx=context.Background()}
	ctx,cancel:=context.WithTimeout(ctx,contracts.MaxValidationDuration);defer cancel()
	if err:=ctx.Err();err!=nil{return ResolutionResult{},err}
	if repo==nil||repo.Health()!=nil{return ResolutionResult{},resolveError("RESOLUTION_STORAGE_UNAVAILABLE")}
	ranks:=map[string]int{};for i,id:=range q.SourcePrecedence{ranks[id]=i+1}
	used:=map[string]bool{}
	out:=ResolutionResult{SchemaVersion:1,PolicyVersion:PrecedenceVersion,TenantID:q.TenantID,From:q.From,To:q.To,Permission:q.Permission,SourcePrecedence:append([]string(nil),q.SourcePrecedence...),Evidence:make([]ResolutionEvidence,0)}
	scanned:=0
	for _,ref:=range q.Snapshots{
		if err:=ctx.Err();err!=nil{return ResolutionResult{},err}
		stored,err:=repo.Load(ctx,q.TenantID,ref.SnapshotID);if err!=nil{return ResolutionResult{},err}
		s,c:=stored.Snapshot,stored.Commit
		hash,err:=digest(s)
		if err!=nil||!c.Persisted||c.GraphProjectionCreated||c.Revision==0||s.TenantID!=q.TenantID||s.SnapshotID!=ref.SnapshotID||c.TenantID!=q.TenantID||c.SnapshotID!=ref.SnapshotID||c.SnapshotSHA256!=ref.SnapshotSHA256||hash!=ref.SnapshotSHA256{return ResolutionResult{},resolveError("RESOLUTION_SOURCE_MISMATCH")}
		if len(s.Relationships)>MaxResolutionScanned-scanned{return ResolutionResult{},resolveError("RESOLUTION_SCAN_LIMIT")}
		scanned+=len(s.Relationships)
		normalized,issues:=Normalize(ctx,s)
		if len(issues)!=0{if err:=ctx.Err();err!=nil{return ResolutionResult{},err};return ResolutionResult{},resolveError("RESOLUTION_SOURCE_INVALID")}
		priority,ok:=ranks[s.Source.SourceID];if !ok{return ResolutionResult{},resolveError("RESOLUTION_SOURCE_UNRANKED")}
		used[s.Source.SourceID]=true
		for _,e:=range normalized.Snapshot.Relationships{
			if err:=ctx.Err();err!=nil{return ResolutionResult{},err}
			if e.Kind!="grants"||e.From!=q.From||e.To!=q.To||e.Permission==nil||*e.Permission!=q.Permission{continue}
			if len(out.Evidence)>=MaxResolutionEvidence{return ResolutionResult{},resolveError("RESOLUTION_EVIDENCE_LIMIT")}
			out.Evidence=append(out.Evidence,ResolutionEvidence{s.SnapshotID,c.SnapshotSHA256,c.Revision,priority,e})
		}
	}
	if len(used)!=len(ranks){return ResolutionResult{},resolveError("RESOLUTION_SOURCE_UNAVAILABLE")}
	if len(out.Evidence)==0{return ResolutionResult{},resolveError("RESOLUTION_NO_ASSERTIONS")}
	sort.Slice(out.Evidence,func(i,j int)bool{
		a,b:=out.Evidence[i],out.Evidence[j]
		if a.Priority!=b.Priority{return a.Priority<b.Priority}
		if a.SnapshotID!=b.SnapshotID{return a.SnapshotID<b.SnapshotID}
		return a.Assertion.ID<b.Assertion.ID
	})
	top:=out.Evidence[0];effect:=top.Assertion.Effect
	opposed,topConflict:=false,false
	for _,e:=range out.Evidence{
		if e.Assertion.Effect!=effect{opposed=true;if e.Priority==top.Priority{topConflict=true}}
	}
	switch{
	case topConflict:out.Status="unresolved";out.Reason="TOP_SOURCE_CONFLICT"
	case opposed:out.Status="preferred";out.Reason="EXPLICIT_SOURCE_PRECEDENCE";out.PreferredEffect=effect;out.PreferredSource=top.Assertion.Provenance.SourceID
	default:out.Status="consistent";out.Reason="ASSERTIONS_AGREE";out.PreferredEffect=effect;out.PreferredSource=top.Assertion.Provenance.SourceID
	}
	if err:=ctx.Err();err!=nil{return ResolutionResult{},err}
	fingerprint,err:=digest(out)
	if err!=nil{return ResolutionResult{},errors.New("RESOLUTION_HASH_FAILED")}
	out.ResolutionSHA256=fingerprint
	if err:=ctx.Err();err!=nil{return ResolutionResult{},err}
	return out,nil
}
