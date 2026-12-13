//go:build linux

package storage_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/Parsa-Emami/Privattice/internal/contracts"
	"github.com/Parsa-Emami/Privattice/internal/graph"
	"github.com/Parsa-Emami/Privattice/internal/inventory"
	"github.com/Parsa-Emami/Privattice/internal/storage"
)

func c12Read(t *testing.T,name string)[]byte{
	t.Helper();b,err:=os.ReadFile(filepath.Join(repositoryRoot(t),"tests/fixtures/privattice/C12",name));if err!=nil{t.Fatal(err)};return b
}
func TestC12FixtureHashes(t *testing.T){
	var m fixtureManifest
	if err:=json.Unmarshal(c12Read(t,"manifest.json"),&m);err!=nil{t.Fatal(err)}
	if m.SchemaVersion!=1||m.License!="Apache-2.0"||m.Provenance.ContainsRealCustomerData||len(m.Fixtures)!=3{t.Fatal("manifest")}
	for _,f:=range m.Fixtures{d:=sha256.Sum256(c12Read(t,filepath.Base(f.Path)));if f.SHA256!="sha256:"+hex.EncodeToString(d[:])||f.License!="Apache-2.0"{t.Fatalf("fixture %s",f.ID)}}
}
func TestC12DiscardRebuildFromDurableInventory(t *testing.T){
	ctx:=context.Background();root:=filepath.Join(t.TempDir(),"data")
	store,err:=storage.OpenFileStore(root);if err!=nil{t.Fatal(err)}
	defer func(){_=store.Close(ctx)}()
	var snapshot contracts.InventorySnapshot
	if err:=json.Unmarshal(c12Read(t,"snapshot-positive.json"),&snapshot);err!=nil{t.Fatal(err)}
	req:=inventory.CommitRequest{SchemaVersion:1,APIVersion:"v1",RequestID:"c12-rebuild",Snapshot:snapshot}
	receipt,err:=inventory.CommitRevision(ctx,store,req);if err!=nil{t.Fatal(err)}
	stored,err:=store.Load(ctx,snapshot.TenantID,snapshot.SnapshotID);if err!=nil{t.Fatal(err)}
	p,err:=graph.Build(ctx,stored,graph.DefaultLimits());if err!=nil{t.Fatal(err)}
	initial:=p.Summary();arcs:=p.Outgoing("principal:alice");scope:=graph.ScopeFromSummary(initial)
	var expected struct{Expected struct{EdgeSetHash string `json:"edge_set_hash"`} `json:"expected"`}
	if err:=json.Unmarshal(c12Read(t,"expected-rebuild.json"),&expected);err!=nil{t.Fatal(err)}
	if initial.EdgeSetHash!=expected.Expected.EdgeSetHash{t.Fatal("reference mismatch")}
	before,err:=os.ReadFile(filepath.Join(root,"manifest.json"));if err!=nil{t.Fatal(err)}
	p=nil;stored=inventory.StoredSnapshot{}
	if err:=store.Close(ctx);err!=nil{t.Fatal(err)}
	store,err=storage.OpenFileStore(root);if err!=nil{t.Fatal(err)}
	p,err=graph.Rebuild(ctx,store,scope)
	if err!=nil||p.Summary()!=initial||!reflect.DeepEqual(p.Outgoing("principal:alice"),arcs){t.Fatalf("rebuild mismatch: %v",err)}
	after,err:=os.ReadFile(filepath.Join(root,"manifest.json"));if err!=nil||!bytes.Equal(before,after){t.Fatal("rebuild changed manifest")}
	got,err:=store.Load(ctx,snapshot.TenantID,snapshot.SnapshotID);if err!=nil||got.Commit.SnapshotSHA256!=receipt.SnapshotSHA256{t.Fatal("authority changed")}
	bad:=scope;bad.EdgeSetHash="sha256:"+strings.Repeat("a",64)
	if p,err:=graph.Rebuild(ctx,store,bad);p!=nil||!errors.Is(err,graph.ErrRebuildScope){t.Fatalf("wrong semantic hash: %v",err)}
	bad=scope;bad.TenantID="tenant:other"
	if p,err:=graph.Rebuild(ctx,store,bad);p!=nil||!errors.Is(err,storage.ErrNotFound){t.Fatalf("wrong tenant: %v",err)}
	cancelled,cancel:=context.WithCancel(ctx);cancel()
	if p,err:=graph.Rebuild(cancelled,store,scope);p!=nil||!errors.Is(err,context.Canceled){t.Fatalf("cancel: %v",err)}
	object:=filepath.Join(root,"objects",strings.TrimPrefix(receipt.SnapshotSHA256,"sha256:")+".json")
	if err:=os.WriteFile(object,[]byte("{}"),0600);err!=nil{t.Fatal(err)}
	if p,err:=graph.Rebuild(ctx,store,scope);p!=nil||err==nil{t.Fatal("corrupt authority rebuilt")}
}
