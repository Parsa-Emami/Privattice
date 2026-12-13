//go:build linux

package storage_test

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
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

func c11Read(t *testing.T,name string)[]byte{
	t.Helper();b,err:=os.ReadFile(filepath.Join(repositoryRoot(t),"tests/fixtures/privattice/C11",name));if err!=nil{t.Fatal(err)};return b
}
func c11Request(t *testing.T,name,op string)inventory.CommitRequest{
	t.Helper();var s contracts.InventorySnapshot
	if err:=json.Unmarshal(c11Read(t,name),&s);err!=nil{t.Fatal(err)}
	return inventory.CommitRequest{SchemaVersion:1,APIVersion:"v1",RequestID:op,Snapshot:s}
}
func TestC11FixtureHashes(t *testing.T){
	var m fixtureManifest
	if err:=json.Unmarshal(c11Read(t,"manifest.json"),&m);err!=nil{t.Fatal(err)}
	if m.SchemaVersion!=1||m.License!="Apache-2.0"||m.Provenance.ContainsRealCustomerData||len(m.Fixtures)!=3{t.Fatal("manifest")}
	for _,f:=range m.Fixtures{d:=sha256.Sum256(c11Read(t,filepath.Base(f.Path)));if f.SHA256!="sha256:"+hex.EncodeToString(d[:])||f.License!="Apache-2.0"{t.Fatalf("fixture %s",f.ID)}}
}
func TestC11ProjectionRebuildAndDeterminism(t *testing.T){
	ctx:=context.Background();root:=filepath.Join(t.TempDir(),"data")
	store,err:=storage.OpenFileStore(root);if err!=nil{t.Fatal(err)}
	defer func(){_=store.Close(ctx)}()
	req:=c11Request(t,"snapshot-positive.json","c11-original")
	receipt,err:=inventory.CommitRevision(ctx,store,req);if err!=nil{t.Fatal(err)}
	build:=func(req inventory.CommitRequest)*graph.Projection{
		t.Helper();stored,err:=store.Load(ctx,req.Snapshot.TenantID,req.Snapshot.SnapshotID);if err!=nil{t.Fatal(err)}
		p,err:=graph.Build(ctx,stored,graph.DefaultLimits());if err!=nil{t.Fatal(err)};return p
	}
	a:=build(req);s:=a.Summary()
	if s.SnapshotRevision!=receipt.Revision||s.SnapshotSHA256!=receipt.SnapshotSHA256||s.VertexCount!=3||s.EdgeCount!=2||s.Authoritative||s.AuthorizationDecision||s.ProjectionBytes>s.MemoryBudgetBytes||s.EdgeSetHash!="sha256:a33e36f6dad16624a62ada7dec0314c1fa8297923f78b16894ca5ab96b13275d"{t.Fatalf("summary %#v",s)}
	arcs:=a.Outgoing("principal:alice")
	if len(arcs)!=1||arcs[0].RelationshipID!="membership:alice-finance"{t.Fatalf("adjacency %#v",arcs)}
	if id,ok:=a.VertexID(arcs[0].Target);!ok||id!="group:finance"{t.Fatal("target")}
	arcs[0].RelationshipID="mutated";if a.Outgoing("principal:alice")[0].RelationshipID=="mutated"{t.Fatal("mutable projection")}
	if err:=store.Close(ctx);err!=nil{t.Fatal(err)}
	store,err=storage.OpenFileStore(root);if err!=nil{t.Fatal(err)}
	if b:=build(req);b.Summary()!=s||!reflect.DeepEqual(b.Outgoing("principal:alice"),a.Outgoing("principal:alice")){t.Fatal("restart changed projection")}
	reordered:=c11Request(t,"snapshot-positive.json","c11-reordered")
	reordered.Snapshot.SnapshotID="snapshot-c11-reordered";slices.Reverse(reordered.Snapshot.Entities);slices.Reverse(reordered.Snapshot.Relationships)
	if _,err:=inventory.CommitRevision(ctx,store,reordered);err!=nil{t.Fatal(err)}
	b:=build(reordered)
	if b.Summary().EdgeSetHash!=s.EdgeSetHash||!reflect.DeepEqual(b.Outgoing("principal:alice"),a.Outgoing("principal:alice")){t.Fatal("reorder changed graph")}
	changed:=c11Request(t,"snapshot-positive.json","c11-changed")
	changed.Snapshot.SnapshotID="snapshot-c11-changed";changed.Snapshot.Relationships[1].Effect="deny"
	if _,err:=inventory.CommitRevision(ctx,store,changed);err!=nil{t.Fatal(err)}
	if build(changed).Summary().EdgeSetHash==s.EdgeSetHash{t.Fatal("semantic change ignored")}
	original,err:=store.Load(ctx,req.Snapshot.TenantID,req.Snapshot.SnapshotID)
	if err!=nil||original.Commit.SnapshotSHA256!=receipt.SnapshotSHA256{t.Fatal("source changed")}
}
func TestC11LimitsCycleAndCancellation(t *testing.T){
	ctx:=context.Background();store,err:=storage.OpenFileStore(filepath.Join(t.TempDir(),"data"));if err!=nil{t.Fatal(err)};defer store.Close(ctx)
	req:=c11Request(t,"snapshot-cycle.json","c11-cycle")
	if _,err:=inventory.CommitRevision(ctx,store,req);err!=nil{t.Fatal(err)}
	stored,err:=store.Load(ctx,req.Snapshot.TenantID,req.Snapshot.SnapshotID);if err!=nil{t.Fatal(err)}
	p,err:=graph.Build(ctx,stored,graph.DefaultLimits());if err!=nil||p.Summary().EdgeCount!=4{t.Fatalf("cycle build: %v",err)}
	if len(p.Outgoing("group:cycle-c"))!=2{t.Fatal("cycle adjacency")}
	for _,item:=range []struct{limits graph.Limits;code string}{{graph.Limits{MaxBytes:1,MaxDegree:graph.MaxOutDegree},"GRAPH_MEMORY_LIMIT"},{graph.Limits{MaxBytes:graph.MaxProjectionBytes,MaxDegree:1},"GRAPH_DEGREE_LIMIT"}}{
		p,err:=graph.Build(ctx,stored,item.limits);var e *graph.BuildError
		if p!=nil||!errors.As(err,&e)||e.Code!=item.code{t.Fatalf("limit: %v",err)}
	}
	cancelled,cancel:=context.WithCancel(ctx);cancel()
	if p,err:=graph.Build(cancelled,stored,graph.DefaultLimits());p!=nil||!errors.Is(err,context.Canceled){t.Fatalf("cancel: %v",err)}
	tampered:=stored;tampered.Commit.SnapshotSHA256="sha256:fake"
	if p,err:=graph.Build(ctx,tampered,graph.DefaultLimits());p!=nil||err==nil{t.Fatal("invalid source accepted")}
	bad:=c11Request(t,"snapshot-invalid.json","c11-invalid")
	if _,err:=inventory.CommitRevision(ctx,store,bad);err==nil{t.Fatal("invalid source committed")}
	// A valid, high-degree inventory is still durable; projection fails closed.
	high:=c11Request(t,"snapshot-positive.json","c11-high")
	high.Snapshot.SnapshotID="snapshot-c11-high"
	template:=high.Snapshot.Relationships[1]
	high.Snapshot.Relationships=make([]contracts.Relationship,graph.MaxOutDegree+1)
	for i:=range high.Snapshot.Relationships{e:=template;e.ID=fmt.Sprintf("grant:high-%05d",i);high.Snapshot.Relationships[i]=e}
	if _,err:=inventory.CommitRevision(ctx,store,high);err!=nil{t.Fatal(err)}
	loaded,err:=store.Load(ctx,high.Snapshot.TenantID,high.Snapshot.SnapshotID);if err!=nil{t.Fatal(err)}
	var e *graph.BuildError
	if p,err:=graph.Build(ctx,loaded,graph.DefaultLimits());p!=nil||!errors.As(err,&e)||e.Code!="GRAPH_DEGREE_LIMIT"{t.Fatalf("high degree: %v",err)}
}
