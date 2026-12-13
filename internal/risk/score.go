// Package risk ranks bounded potential paths without making authorization decisions.
package risk

import (
	"context"
	"errors"
	"math"
	"slices"
	"sort"

	"github.com/Parsa-Emami/Privattice/internal/graph"
)

const WeightVersion = "privattice-risk-v1"
const ConfidenceScale = 10000

var ErrInvalidPath = errors.New("RISK_INVALID_PATH")

type Factor struct {
	Code string `json:"code"`
	Points int `json:"points"`
	MaxPoints int `json:"max_points"`
	Observed bool `json:"observed"`
	Explanation string `json:"explanation"`
}
type MissingFact struct {
	Code string `json:"code"`
	ConfidencePenaltyBPS int `json:"confidence_penalty_bps"`
	Explanation string `json:"explanation"`
}
type Score struct {
	WeightVersion string `json:"weight_version"`
	Points int `json:"points"`
	MaxPoints int `json:"max_points"`
	EvidenceConfidenceBPS int `json:"evidence_confidence_bps"`
	ConfidenceBPS int `json:"confidence_bps"`
	Factors []Factor `json:"factors"`
	MissingFacts []MissingFact `json:"missing_facts"`
}
type RankedPath struct {
	PathIndex int `json:"path_index"`
	Rank int `json:"rank"`
	Score Score `json:"score"`
}
type Ranking struct {
	WeightVersion string `json:"weight_version"`
	Status string `json:"status"`
	Coverage string `json:"coverage"`
	Reason string `json:"reason,omitempty"`
	Entries []RankedPath `json:"entries"`
	AuthorizationDecision bool `json:"authorization_decision"`
}
func Unavailable(reason string) Ranking {
	return Ranking{WeightVersion:WeightVersion,Status:"unavailable",Coverage:"none",Reason:reason,Entries:[]RankedPath{}}
}

// ScorePath is a transparent, versioned prioritization heuristic, not a
// probability of compromise. Unrecognized permissions are not inferred from
// names. Resource criticality and live policy context are absent in v1 inventory.
func ScorePath(p graph.AccessPath)(Score,error){
	n:=len(p.RelationshipIDs)
	if n<1||n>graph.MaxQueryDepth||len(p.EntityIDs)!=n+1||len(p.ProvenanceRecordRefs)!=n||
		p.Permission==""||math.IsNaN(p.Confidence)||math.IsInf(p.Confidence,0)||p.Confidence<0||p.Confidence>1{return Score{},ErrInvalidPath}
	for i,id:=range p.RelationshipIDs{if id==""||p.ProvenanceRecordRefs[i]==""{return Score{},ErrInvalidPath}}
	for _,id:=range p.EntityIDs{if id==""{return Score{},ErrInvalidPath}}
	permission,known:=35,false
	switch p.Permission{
	case "read":permission,known=20,true
	case "write":permission,known=45,true
	case "delete":permission,known=55,true
	case "admin":permission,known=70,true
	}
	permissionExplanation:="Exact permission token is not classified by v1; neutral 35-point assumption."
	if known{permissionExplanation="Exact permission token matched the v1 severity table."}
	proximity:=(graph.MaxQueryDepth+1-n)*5
	missing:=[]MissingFact{
		{"RESOURCE_CRITICALITY_UNAVAILABLE",1500,"Inventory v1 does not record verified resource criticality."},
		{"POLICY_CONTEXT_UNAVAILABLE",1500,"Live policy, conditions and conflict resolution are not established."},
	}
	if !known{missing=append(missing,MissingFact{"PERMISSION_CLASSIFICATION_UNAVAILABLE",3000,"Permission is retained verbatim; its impact is not classified by this model."})}
	coverage:=ConfidenceScale
	for _,fact:=range missing{coverage-=fact.ConfidencePenaltyBPS}
	evidence:=int(math.Round(p.Confidence*ConfidenceScale))
	confidence:=evidence*coverage/ConfidenceScale
	return Score{WeightVersion:WeightVersion,Points:permission+proximity,MaxPoints:100,EvidenceConfidenceBPS:evidence,ConfidenceBPS:confidence,
		Factors:[]Factor{{"PERMISSION_SEVERITY",permission,70,known,permissionExplanation},{"PATH_PROXIMITY",proximity,30,true,"Five points per remaining hop below seven; shorter paths receive more priority."}},
		MissingFacts:missing},nil
}

// Rank only already-enumerated paths. Keep path identity and enumeration order
// unchanged; entries refer to their original index. Partial queries never
// claim a global top-N or that absence of a path proves safety.
func Rank(ctx context.Context,result graph.PathResult)(Ranking,error){
	if ctx==nil{ctx=context.Background()}
	if err:=ctx.Err();err!=nil{return Ranking{},err}
	if result.Claim!="potential_access_path"||result.AuthoritativeAccessDecision||len(result.Paths)>graph.MaxQueryPaths||
		(result.Status!="complete"&&result.Status!="partial")||result.Truncated!=(result.Status=="partial") {return Ranking{},ErrInvalidPath}
	out:=Ranking{WeightVersion:WeightVersion,Status:"complete",Coverage:"returned_paths",Entries:make([]RankedPath,0,len(result.Paths))}
	if result.Truncated{out.Coverage="partial_returned_paths"}
	for i,p:=range result.Paths{
		if err:=ctx.Err();err!=nil{return Ranking{},err}
		score,err:=ScorePath(p);if err!=nil{return Ranking{},err}
		out.Entries=append(out.Entries,RankedPath{PathIndex:i,Score:score})
	}
	sort.Slice(out.Entries,func(i,j int)bool{
		a,b:=out.Entries[i],out.Entries[j]
		if a.Score.Points!=b.Score.Points{return a.Score.Points>b.Score.Points}
		if a.Score.ConfidenceBPS!=b.Score.ConfidenceBPS{return a.Score.ConfidenceBPS>b.Score.ConfidenceBPS}
		if order:=slices.Compare(result.Paths[a.PathIndex].RelationshipIDs,result.Paths[b.PathIndex].RelationshipIDs);order!=0{return order<0}
		return a.PathIndex<b.PathIndex
	})
	for i:=range out.Entries{out.Entries[i].Rank=i+1}
	if err:=ctx.Err();err!=nil{return Ranking{},err}
	return out,nil
}
