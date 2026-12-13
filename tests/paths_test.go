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
	"github.com/Parsa-Emami/Privattice/internal/storage"
)
func c13Read(t *testing.T,name string)[]byte{
	t.Helper();b,err:=os.ReadFile(filepath.Join(repositoryRoot(t),"tests/fixtures/privattice/C13",name));if err!=nil{t.Fatal(err)};return b
}
func TestC13FixtureHashes(t *testing.T){
	var m fixtureManifest
	if err:=json.Unmarshal(c13Read(t,"manifest.json"),&m);err!=nil{t.Fatal(err)}
	if m.SchemaVersion!=1||m.License!="Apache-2.0"||m.Provenance.ContainsRealCustomerData||len(m.Fixtures)!=6{t.Fatal("manifest")}
	for _,f:=range m.Fixtures{d:=sha256.Sum256(c13Read(t,filepath.Base(f.Path)));if f.SHA256!="sha256:"+hex.EncodeToString(d[:])||f.License!="Apache-2.0"{t.Fatalf("fixture %s",f.ID)}}
}
func c13Store(t *testing.T,store storage.Store,snapshot contracts.InventorySnapshot,op string)(inventory.StoredSnapshot,string){
	t.Helper();ctx:=context.Background()
	if _,err:=inventory.CommitRevision(ctx,store,inventory.CommitRequest{SchemaVersion:1,APIVersion:"v1",RequestID:op,Snapshot:snapshot});err!=nil{t.Fatal(err)}
	stored,err:=store.Load(ctx,snapshot.TenantID,snapshot.SnapshotID);if err!=nil{t.Fatal(err)}
	p,err:=graph.Build(ctx,stored,graph.DefaultLimits());if err!=nil{t.Fatal(err)};return stored,p.Summary().EdgeSetHash
}
func TestC13ReferencePathsAndDeterminism(t *testing.T){
	ctx:=context.Background();store,err:=storage.OpenFileStore(filepath.Join(t.TempDir(),"data"));if err!=nil{t.Fatal(err)};defer store.Close(ctx)
	for _,scenario:=range []struct{snapshot,expected string}{{"snapshot-positive.json","expected-analysis.json"},{"snapshot-cycle.json","expected-cycle-query.json"},{"snapshot-branching.json","expected-branching-query.json"}}{
		t.Run(scenario.snapshot,func(t *testing.T){
			var snap contracts.InventorySnapshot;var exp struct{Query graph.PathQuery `json:"query"`;Expected struct{Status string `json:"status"`;Truncated bool `json:"truncated"`;Reason string `json:"truncation_reason"`;Paths []graph.AccessPath `json:"paths"`;EdgeSetHash string `json:"edge_set_hash"`;Cycles []string `json:"cycle_edges_ignored_for_revisit"`} `json:"expected"`}
			if err:=json.Unmarshal(c13Read(t,scenario.snapshot),&snap);err!=nil{t.Fatal(err)}
			if err:=json.Unmarshal(c13Read(t,scenario.expected),&exp);err!=nil{t.Fatal(err)}
			exp.Query.MaxExpandedVertices=graph.MaxExpandedVertices
			stored,hash:=c13Store(t,store,snap,"c13-"+scenario.snapshot)
			got,err:=graph.Enumerate(ctx,stored,hash,exp.Query);if err!=nil{t.Fatal(err)}
			if got.Status!=exp.Expected.Status||got.Truncated!=exp.Expected.Truncated||got.TruncationReason!=exp.Expected.Reason||got.EdgeSetHash!=exp.Expected.EdgeSetHash||got.AuthoritativeAccessDecision||len(got.Paths)!=len(exp.Expected.Paths){t.Fatalf("reference: %#v",got)}
			for i,want:=range exp.Expected.Paths{
				path:=got.Paths[i]
				if !reflect.DeepEqual(path.RelationshipIDs,want.RelationshipIDs)||want.EntityIDs!=nil&&!reflect.DeepEqual(path.EntityIDs,want.EntityIDs)||want.Permission!=""&&path.Permission!=want.Permission||want.Confidence!=0&&path.Confidence!=want.Confidence||want.ProvenanceRecordRefs!=nil&&!reflect.DeepEqual(path.ProvenanceRecordRefs,want.ProvenanceRecordRefs){t.Fatalf("path: %#v",path)}
			}
			if exp.Expected.Cycles!=nil&&!reflect.DeepEqual(got.CycleEdgesIgnored,exp.Expected.Cycles){t.Fatalf("cycle: %#v",got.CycleEdgesIgnored)}
			snap.SnapshotID+=":reordered";slices.Reverse(snap.Entities);slices.Reverse(snap.Relationships)
			reordered,h2:=c13Store(t,store,snap,"c13-reordered-"+scenario.snapshot)
			second,err:=graph.Enumerate(ctx,reordered,h2,exp.Query)
			if err!=nil||h2!=hash||!reflect.DeepEqual(second.Paths,got.Paths)||!reflect.DeepEqual(second.CycleEdgesIgnored,got.CycleEdgesIgnored)||second.Status!=got.Status{t.Fatalf("reorder: %v",err)}
		})
	}
}
func TestC13LimitsAndChangedGrant(t *testing.T){
	ctx:=context.Background();root:=filepath.Join(t.TempDir(),"data");store,err:=storage.OpenFileStore(root);if err!=nil{t.Fatal(err)};defer store.Close(ctx)
	var snap contracts.InventorySnapshot;if err:=json.Unmarshal(c13Read(t,"snapshot-positive.json"),&snap);err!=nil{t.Fatal(err)}
	stored,hash:=c13Store(t,store,snap,"c13-original")
	before,err:=os.ReadFile(filepath.Join(root,"manifest.json"));if err!=nil{t.Fatal(err)}
	q:=graph.PathQuery{SourceEntityID:"principal:alice",TargetEntityID:"resource:payroll",MaxDepth:6,MaxPaths:100,MaxExpandedVertices:10000,DeadlineMS:2000}
	for _,tc:=range []struct{depth,expanded int;reason string}{{1,10000,"DEPTH_LIMIT"},{6,1,"EXPANSION_LIMIT"}}{
		bounded:=q;bounded.MaxDepth=tc.depth;bounded.MaxExpandedVertices=tc.expanded
		got,err:=graph.Enumerate(ctx,stored,hash,bounded);if err!=nil||got.Status!="partial"||got.TruncationReason!=tc.reason{t.Fatalf("bound: %#v %v",got,err)}
	}
	bad:=q;bad.MaxDepth=7
	if _,err:=graph.Enumerate(ctx,stored,hash,bad);err==nil||err.Error()!="QUERY_LIMIT_EXCEEDED"{t.Fatal("over-limit accepted")}
	if _,err:=graph.Enumerate(ctx,stored,"wrong",q);err==nil||err.Error()!="PROJECTION_HASH_MISMATCH"{t.Fatal("wrong hash accepted")}
	cancelled,cancel:=context.WithCancel(ctx);cancel()
	if _,err:=graph.Enumerate(cancelled,stored,hash,q);!errors.Is(err,context.Canceled){t.Fatalf("cancel: %v",err)}
	after,err:=os.ReadFile(filepath.Join(root,"manifest.json"));if err!=nil||!reflect.DeepEqual(before,after){t.Fatal("query changed authority")}
	snap.SnapshotID="snapshot-c13-deny";snap.Relationships[1].Effect="deny"
	changed,h2:=c13Store(t,store,snap,"c13-deny")
	got,err:=graph.Enumerate(ctx,changed,h2,q)
	if err!=nil||got.Status!="complete"||len(got.Paths)!=0||h2==hash{t.Fatalf("deny incorrectly treated as allow: %#v %v",got,err)}
}
