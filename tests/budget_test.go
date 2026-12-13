//go:build linux

package storage_test

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"testing"

	"github.com/Parsa-Emami/Privattice/internal/contracts"
	"github.com/Parsa-Emami/Privattice/internal/graph"
	"github.com/Parsa-Emami/Privattice/internal/storage"
)

func TestC14FixtureHashes(t *testing.T){
	root:=filepath.Join(repositoryRoot(t),"tests/fixtures/privattice/C14")
	raw,err:=os.ReadFile(filepath.Join(root,"manifest.json"));if err!=nil{t.Fatal(err)}
	var m fixtureManifest
	if err:=json.Unmarshal(raw,&m);err!=nil{t.Fatal(err)}
	if m.SchemaVersion!=1||m.License!="Apache-2.0"||m.Provenance.ContainsRealCustomerData||len(m.Fixtures)!=1{t.Fatal("manifest")}
	for _,f:=range m.Fixtures{data,err:=os.ReadFile(filepath.Join(root,filepath.Base(f.Path)));if err!=nil{t.Fatal(err)};d:=sha256.Sum256(data);if f.SHA256!="sha256:"+hex.EncodeToString(d[:])||f.License!="Apache-2.0"{t.Fatal("fixture mismatch")}}
}
func c14Dense(t *testing.T,fanout,grants int,deny bool)contracts.InventorySnapshot{
	t.Helper();raw,err:=os.ReadFile(filepath.Join(repositoryRoot(t),"tests/fixtures/privattice/C14/snapshot-branching.json"));if err!=nil{t.Fatal(err)}
	var s contracts.InventorySnapshot;if err:=json.Unmarshal(raw,&s);err!=nil{t.Fatal(err)}
	membership,grant:=s.Relationships[0],s.Relationships[1];s.Relationships=nil
	for i:=0;i<fanout;i++{e:=membership;e.ID=fmt.Sprintf("membership:stress-%05d",i);s.Relationships=append(s.Relationships,e)}
	for i:=0;i<grants;i++{e:=grant;e.ID=fmt.Sprintf("grant:stress-%05d",i);if deny{e.Effect="deny"};s.Relationships=append(s.Relationships,e)}
	return s
}
func TestC14HighDegreeAndExactBudgetBoundaries(t *testing.T){
	ctx:=context.Background();root:=filepath.Join(t.TempDir(),"data");store,err:=storage.OpenFileStore(root);if err!=nil{t.Fatal(err)};defer store.Close(ctx)
	s:=c14Dense(t,512,1,false);s.SnapshotID="snapshot-c14-fanout"
	stored,hash:=c13Store(t,store,s,"c14-fanout")
	q:=graph.PathQuery{SourceEntityID:"principal:brancher",TargetEntityID:"resource:branch-target",MaxDepth:6,MaxPaths:100,MaxExpandedVertices:8,DeadlineMS:2000}
	before,err:=os.ReadFile(filepath.Join(root,"manifest.json"));if err!=nil{t.Fatal(err)}
	got,err:=graph.Enumerate(ctx,stored,hash,q)
	if err!=nil||got.Status!="partial"||got.TruncationReason!="EXPANSION_LIMIT"||got.ExpandedVertices!=8||len(got.Paths)!=7{t.Fatalf("expansion: %#v %v",got,err)}
	q.MaxExpandedVertices=10000
	got,err=graph.Enumerate(ctx,stored,hash,q)
	if err!=nil||got.TruncationReason!="PATH_LIMIT"||len(got.Paths)!=100{t.Fatalf("path cap: %#v %v",got,err)}
	after,err:=os.ReadFile(filepath.Join(root,"manifest.json"));if err!=nil||!reflect.DeepEqual(before,after){t.Fatal("query changed authority")}
	s.SnapshotID="snapshot-c14-reordered";slices.Reverse(s.Relationships);slices.Reverse(s.Entities)
	reordered,h2:=c13Store(t,store,s,"c14-reordered")
	again,err:=graph.Enumerate(ctx,reordered,h2,q)
	if err!=nil||h2!=hash||!reflect.DeepEqual(again.Paths,got.Paths)||again.TruncationReason!=got.TruncationReason||again.ExaminedEdges!=got.ExaminedEdges{t.Fatal("reordered dense input differs")}
	s=c14Dense(t,100,1,false);s.SnapshotID="snapshot-c14-exact"
	exact,eh:=c13Store(t,store,s,"c14-exact")
	done,err:=graph.Enumerate(ctx,exact,eh,q)
	if err!=nil||done.Status!="complete"||len(done.Paths)!=100{t.Fatalf("exact cap: %v %s",err,done.Status)}
	s=c14Dense(t,100,600,true);s.SnapshotID="snapshot-c14-edges"
	dense,dh:=c13Store(t,store,s,"c14-edges")
	limited,err:=graph.Enumerate(ctx,dense,dh,q)
	if err!=nil||limited.TruncationReason!="EDGE_LIMIT"||limited.ExaminedEdges!=graph.MaxExaminedEdges||len(limited.Paths)!=0{t.Fatalf("edge cap: %#v %v",limited,err)}
}
