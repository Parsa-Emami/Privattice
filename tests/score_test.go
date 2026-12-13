//go:build linux

package storage_test

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"math"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"testing"

	"github.com/Parsa-Emami/Privattice/internal/contracts"
	"github.com/Parsa-Emami/Privattice/internal/graph"
	"github.com/Parsa-Emami/Privattice/internal/risk"
	"github.com/Parsa-Emami/Privattice/internal/storage"
)
func c15Read(t *testing.T,name string)[]byte{
	t.Helper();b,err:=os.ReadFile(filepath.Join(repositoryRoot(t),"tests/fixtures/privattice/C15",name));if err!=nil{t.Fatal(err)};return b
}
func TestC15FixtureHashes(t *testing.T){
	var m fixtureManifest
	if err:=json.Unmarshal(c15Read(t,"manifest.json"),&m);err!=nil{t.Fatal(err)}
	if m.SchemaVersion!=1||m.License!="Apache-2.0"||m.Provenance.ContainsRealCustomerData||len(m.Fixtures)!=3{t.Fatal("manifest")}
	for _,f:=range m.Fixtures{d:=sha256.Sum256(c15Read(t,filepath.Base(f.Path)));if f.SHA256!="sha256:"+hex.EncodeToString(d[:])||f.License!="Apache-2.0"{t.Fatal("fixture digest")}}
}
func TestC15ScoringFromDurableFacts(t *testing.T){
	ctx:=context.Background();root:=filepath.Join(t.TempDir(),"data");store,err:=storage.OpenFileStore(root);if err!=nil{t.Fatal(err)};defer store.Close(ctx)
	var snap contracts.InventorySnapshot;if err:=json.Unmarshal(c15Read(t,"snapshot-positive.json"),&snap);err!=nil{t.Fatal(err)}
	q:=graph.PathQuery{SourceEntityID:"principal:alice",TargetEntityID:"resource:payroll",MaxDepth:6,MaxPaths:100,MaxExpandedVertices:10000,DeadlineMS:2000}
	run:=func(s contracts.InventorySnapshot,op string)(graph.PathResult,risk.Ranking){
		t.Helper();stored,hash:=c13Store(t,store,s,op)
		paths,err:=graph.Enumerate(ctx,stored,hash,q);if err!=nil{t.Fatal(err)}
		ranking,err:=risk.Rank(ctx,paths);if err!=nil{t.Fatal(err)};return paths,ranking
	}
	_,a:=run(snap,"c15-read")
	if len(a.Entries)!=1||a.AuthorizationDecision{t.Fatal("ranking")}
	s:=a.Entries[0].Score
	if s.WeightVersion!=risk.WeightVersion||s.Points!=45||s.EvidenceConfidenceBPS!=9800||s.ConfidenceBPS!=6860||len(s.MissingFacts)!=2||s.Factors[0].Points!=20||s.Factors[1].Points!=25{t.Fatalf("score %#v",s)}
	snap.SnapshotID="snapshot-c15-write";write:="write";snap.Relationships[1].Permission=&write
	_,b:=run(snap,"c15-write")
	if b.Entries[0].Score.Points!=70||b.Entries[0].Score.ConfidenceBPS!=s.ConfidenceBPS{t.Fatal("changed permission not explained")}
	snap.SnapshotID="snapshot-c15-unknown";unknown:="custom:inspect";snap.Relationships[1].Permission=&unknown
	_,c:=run(snap,"c15-unknown")
	u:=c.Entries[0].Score
	if u.Points!=60||u.ConfidenceBPS!=3920||len(u.MissingFacts)!=3||u.Factors[0].Observed{t.Fatalf("unknown permission %#v",u)}
	snap.SnapshotID="snapshot-c15-reorder";slices.Reverse(snap.Entities);slices.Reverse(snap.Relationships)
	paths,d:=run(snap,"c15-reordered")
	if !reflect.DeepEqual(c,d){t.Fatal("reordered score differs")}
	before,err:=os.ReadFile(filepath.Join(root,"manifest.json"));if err!=nil{t.Fatal(err)}
	if _,err:=risk.Rank(ctx,paths);err!=nil{t.Fatal(err)}
	after,err:=os.ReadFile(filepath.Join(root,"manifest.json"));if err!=nil||!reflect.DeepEqual(before,after){t.Fatal("ranking changed authority")}
	bad:=paths.Paths[0];bad.Confidence=math.NaN()
	if _,err:=risk.ScorePath(bad);!errors.Is(err,risk.ErrInvalidPath){t.Fatal("invalid score accepted")}
}
func TestC15RankingCyclesAndBoundedCoverage(t *testing.T){
	ctx:=context.Background();store,err:=storage.OpenFileStore(filepath.Join(t.TempDir(),"data"));if err!=nil{t.Fatal(err)};defer store.Close(ctx)
	var snap contracts.InventorySnapshot;if err:=json.Unmarshal(c15Read(t,"snapshot-branching.json"),&snap);err!=nil{t.Fatal(err)}
	write:="write";snap.Relationships[3].Permission=&write;snap.SnapshotID="snapshot-c15-rank"
	stored,hash:=c13Store(t,store,snap,"c15-rank")
	q:=graph.PathQuery{SourceEntityID:"principal:brancher",TargetEntityID:"resource:branch-target",MaxDepth:6,MaxPaths:100,MaxExpandedVertices:10000,DeadlineMS:2000}
	paths,err:=graph.Enumerate(ctx,stored,hash,q);if err!=nil{t.Fatal(err)}
	rank,err:=risk.Rank(ctx,paths);if err!=nil{t.Fatal(err)}
	if len(rank.Entries)!=3||rank.Entries[0].PathIndex!=1||rank.Entries[1].PathIndex!=0||rank.Entries[2].PathIndex!=2{t.Fatalf("rank order %#v",rank)}
	q.MaxPaths=1
	partial,err:=graph.Enumerate(ctx,stored,hash,q);if err!=nil{t.Fatal(err)}
	rank,err=risk.Rank(ctx,partial);if err!=nil||rank.Coverage!="partial_returned_paths"||len(rank.Entries)!=1||partial.TruncationReason!="PATH_LIMIT"{t.Fatal("partial coverage")}
	q.MaxDepth=7;if _,err:=graph.Enumerate(ctx,stored,hash,q);err==nil{t.Fatal("hard limit")}
	cancelled,cancel:=context.WithCancel(ctx);cancel()
	if _,err:=risk.Rank(cancelled,paths);!errors.Is(err,context.Canceled){t.Fatal("ranking cancellation")}
	if err:=json.Unmarshal(c15Read(t,"snapshot-cycle.json"),&snap);err!=nil{t.Fatal(err)}
	stored,hash=c13Store(t,store,snap,"c15-cycle")
	q=graph.PathQuery{SourceEntityID:"group:cycle-a",TargetEntityID:"resource:cycle-report",MaxDepth:6,MaxPaths:100,MaxExpandedVertices:10000,DeadlineMS:2000}
	cycle,err:=graph.Enumerate(ctx,stored,hash,q);if err!=nil{t.Fatal(err)}
	rank,err=risk.Rank(ctx,cycle);if err!=nil||len(rank.Entries)!=1||rank.Entries[0].Score.Points!=40||rank.Entries[0].Score.ConfidenceBPS!=6300||len(cycle.CycleEdgesIgnored)!=1{t.Fatal("cyclic ranking")}
}
