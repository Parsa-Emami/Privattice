//go:build linux

package storage_test

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"testing"

	"github.com/Parsa-Emami/Privattice/internal/contracts"
	"github.com/Parsa-Emami/Privattice/internal/graph"
	"github.com/Parsa-Emami/Privattice/internal/inventory"
	"github.com/Parsa-Emami/Privattice/internal/remediation"
	"github.com/Parsa-Emami/Privattice/internal/storage"
)
func c17Read(t *testing.T,name string)[]byte{
	t.Helper();b,err:=os.ReadFile(filepath.Join(repositoryRoot(t),"tests/fixtures/privattice/C17",name));if err!=nil{t.Fatal(err)};return b
}
func TestC17FixtureHashes(t *testing.T){
	var m fixtureManifest;if err:=json.Unmarshal(c17Read(t,"manifest.json"),&m);err!=nil{t.Fatal(err)}
	if m.SchemaVersion!=1||m.License!="Apache-2.0"||m.Provenance.ContainsRealCustomerData||len(m.Fixtures)!=4{t.Fatal("manifest")}
	for _,f:=range m.Fixtures{d:=sha256.Sum256(c17Read(t,filepath.Base(f.Path)));if f.SHA256!="sha256:"+hex.EncodeToString(d[:])||f.License!="Apache-2.0"{t.Fatal("fixture digest")}}
}
func c17Request(stored inventory.StoredSnapshot,hash,source string,removed ...string)remediation.Request{
	return remediation.Request{SchemaVersion:1,TenantID:stored.Snapshot.TenantID,SnapshotID:stored.Snapshot.SnapshotID,SnapshotSHA256:stored.Commit.SnapshotSHA256,EdgeSetHash:hash,SourceEntityID:source,RemovedRelationshipIDs:removed,MaxDepth:6,MaxExpandedVertices:10000,DeadlineMS:2000}
}
func TestC17ReferenceRemovalAndAuthority(t *testing.T){
	ctx:=context.Background();root:=filepath.Join(t.TempDir(),"data");store,err:=storage.OpenFileStore(root);if err!=nil{t.Fatal(err)};defer func(){_=store.Close(ctx)}()
	var snap contracts.InventorySnapshot;if err:=json.Unmarshal(c17Read(t,"snapshot-positive.json"),&snap);err!=nil{t.Fatal(err)}
	var expected struct{Expected struct{ProjectedEdgeSetHash string `json:"projected_edge_set_hash"`} `json:"expected"`};if err:=json.Unmarshal(c17Read(t,"expected-simulation.json"),&expected);err!=nil{t.Fatal(err)}
	stored,hash:=c13Store(t,store,snap,"c17-reference")
	q:=c17Request(stored,hash,"principal:alice","grant:finance-payroll-read")
	before,err:=os.ReadFile(filepath.Join(root,"manifest.json"));if err!=nil{t.Fatal(err)}
	original,err:=json.Marshal(stored);if err!=nil{t.Fatal(err)}
	got,err:=remediation.Simulate(ctx,stored,q)
	if err!=nil||got.Status!="complete"||!got.ChangedTargetsKnown||!got.SourceSnapshotUnchanged||got.AuthoritativeAccessDecision||got.ProjectedEdgeSetHash!=expected.Expected.ProjectedEdgeSetHash||!reflect.DeepEqual(got.LostReachableTargets,[]string{"resource:payroll"})||len(got.After.ReachableTargets)!=0||len(got.GainedReachableTargets)!=0||got.SourceSnapshotDigest!=stored.Commit.SnapshotSHA256{t.Fatalf("reference %#v %v",got,err)}
	unchanged,_:=json.Marshal(stored);if !reflect.DeepEqual(original,unchanged){t.Fatal("in-memory source mutated")}
	reloaded,err:=store.Load(ctx,snap.TenantID,snap.SnapshotID);if err!=nil{t.Fatal(err)}
	p,err:=graph.Build(ctx,reloaded,graph.DefaultLimits());if err!=nil||p.Summary().EdgeSetHash!=hash{t.Fatal("source graph changed")}
	after,err:=os.ReadFile(filepath.Join(root,"manifest.json"));if err!=nil||!reflect.DeepEqual(before,after){t.Fatal("manifest changed")}
	if err:=store.Close(ctx);err!=nil{t.Fatal(err)};store,err=storage.OpenFileStore(root);if err!=nil{t.Fatal(err)}
	reloaded,err=store.Load(ctx,snap.TenantID,snap.SnapshotID);if err!=nil{t.Fatal(err)}
	again,err:=remediation.Simulate(ctx,reloaded,q);if err!=nil||!reflect.DeepEqual(got,again){t.Fatal("restart differs")}
	snap.SnapshotID="snapshot-c17-reordered";slices.Reverse(snap.Entities);slices.Reverse(snap.Relationships)
	reordered,h2:=c13Store(t,store,snap,"c17-reordered")
	again,err=remediation.Simulate(ctx,reordered,c17Request(reordered,h2,q.SourceEntityID,q.RemovedRelationshipIDs...))
	if err!=nil||h2!=hash||again.ProjectedEdgeSetHash!=got.ProjectedEdgeSetHash||!reflect.DeepEqual(again.LostReachableTargets,got.LostReachableTargets){t.Fatal("reordering changed semantics")}
}
func TestC17AlternatePathsCyclesAndLimits(t *testing.T){
	ctx:=context.Background();store,err:=storage.OpenFileStore(filepath.Join(t.TempDir(),"data"));if err!=nil{t.Fatal(err)};defer store.Close(ctx)
	var snap contracts.InventorySnapshot;if err:=json.Unmarshal(c17Read(t,"snapshot-branching.json"),&snap);err!=nil{t.Fatal(err)}
	stored,hash:=c13Store(t,store,snap,"c17-branch")
	q:=c17Request(stored,hash,"principal:brancher","grant:branch-a")
	got,err:=remediation.Simulate(ctx,stored,q);if err!=nil||got.Status!="complete"||len(got.LostReachableTargets)!=0||len(got.After.ReachableTargets)!=1{t.Fatal("alternative path lost")}
	q.RemovedRelationshipIDs=[]string{"grant:branch-c","grant:branch-a","grant:branch-b"}
	got,err=remediation.Simulate(ctx,stored,q);if err!=nil||!reflect.DeepEqual(got.LostReachableTargets,[]string{"resource:branch-target"}){t.Fatal("all paths removed")}
	q.MaxExpandedVertices=1
	got,err=remediation.Simulate(ctx,stored,q);if err!=nil||got.Status!="partial"||got.TruncationReason!="EXPANSION_LIMIT"||got.ChangedTargetsKnown||len(got.LostReachableTargets)!=0{t.Fatal("partial falsely proves loss")}
	q.MaxExpandedVertices=10000;q.MaxDepth=1
	got,err=remediation.Simulate(ctx,stored,q);if err!=nil||got.Status!="partial"||got.TruncationReason!="DEPTH_LIMIT"||got.ChangedTargetsKnown{t.Fatal("depth")}
	q.MaxDepth=7;if _,err:=remediation.Simulate(ctx,stored,q);err==nil||err.Error()!="SIMULATION_LIMIT"{t.Fatal("hard limit")}
	q.MaxDepth=6;q.RemovedRelationshipIDs=[]string{"missing:relationship"}
	if _,err:=remediation.Simulate(ctx,stored,q);err==nil||err.Error()!="SIMULATION_RELATIONSHIP_NOT_FOUND"{t.Fatal("missing edge")}
	q.RemovedRelationshipIDs=[]string{"grant:branch-a","grant:branch-a"}
	if _,err:=remediation.Simulate(ctx,stored,q);err==nil{t.Fatal("duplicate removal")}
	q.RemovedRelationshipIDs=[]string{"grant:branch-a"}
	cancelled,cancel:=context.WithCancel(ctx);cancel()
	if _,err:=remediation.Simulate(cancelled,stored,q);!errors.Is(err,context.Canceled){t.Fatal("cancellation")}
	if err:=json.Unmarshal(c17Read(t,"snapshot-cycle.json"),&snap);err!=nil{t.Fatal(err)}
	stored,hash=c13Store(t,store,snap,"c17-cycle")
	q=c17Request(stored,hash,"group:cycle-a","grant:cycle-report")
	got,err=remediation.Simulate(ctx,stored,q);if err!=nil||got.Status!="complete"||!reflect.DeepEqual(got.LostReachableTargets,[]string{"resource:cycle-report"}){t.Fatal("cycle")}
}
func TestC17HighDegreeBudget(t *testing.T){
	ctx:=context.Background();store,err:=storage.OpenFileStore(filepath.Join(t.TempDir(),"data"));if err!=nil{t.Fatal(err)};defer store.Close(ctx)
	s:=c14Dense(t,512,1,false);s.SnapshotID="snapshot-c17-dense"
	stored,hash:=c13Store(t,store,s,"c17-dense")
	q:=c17Request(stored,hash,"principal:brancher","grant:stress-00000");q.MaxExpandedVertices=1
	got,err:=remediation.Simulate(ctx,stored,q);if err!=nil||got.Status!="partial"||got.TruncationReason!="EXPANSION_LIMIT"||got.ChangedTargetsKnown||got.Before.ExaminedEdges!=512{t.Fatalf("dense %#v %v",got,err)}
	q.MaxExpandedVertices=10000
	got,err=remediation.Simulate(ctx,stored,q);if err!=nil||got.Status!="complete"||len(got.LostReachableTargets)!=1{t.Fatal("dense complete")}
}
