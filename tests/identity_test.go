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
	"slices"
	"testing"

	"github.com/Parsa-Emami/Privattice/internal/inventory"
	"github.com/Parsa-Emami/Privattice/internal/storage"
)

func c08Read(t *testing.T,name string)[]byte{
	t.Helper();b,err:=os.ReadFile(filepath.Join(repositoryRoot(t),"tests/fixtures/privattice/C08",name));if err!=nil{t.Fatal(err)};return b
}
func TestC08FixtureHashes(t *testing.T){
	var m fixtureManifest
	if err:=json.Unmarshal(c08Read(t,"manifest.json"),&m);err!=nil{t.Fatal(err)}
	if m.SchemaVersion!=1||m.License!="Apache-2.0"||m.Provenance.ContainsRealCustomerData||len(m.Fixtures)!=3{t.Fatal("invalid manifest")}
	for _,f:=range m.Fixtures{d:=sha256.Sum256(c08Read(t,filepath.Base(f.Path)));if f.SHA256!="sha256:"+hex.EncodeToString(d[:])||f.License!="Apache-2.0"{t.Fatalf("fixture: %s",f.ID)}}
}

func TestC08StableIdentityAndReferenceHash(t *testing.T){
	ctx:=context.Background()
	req,err:=storage.DecodeCommitRequest(bytes.NewReader(c08Read(t,"commit-positive.json")));if err!=nil{t.Fatal(err)}
	original,err:=json.Marshal(req.Snapshot);if err!=nil{t.Fatal(err)}
	a,issues:=inventory.Normalize(ctx,req.Snapshot);if len(issues)>0{t.Fatal(issues)}
	after,err:=json.Marshal(req.Snapshot);if err!=nil||!bytes.Equal(original,after){t.Fatal("normalization mutated input")}
	var expected struct{Expected struct{EdgeSetHash string `json:"edge_set_hash"`} `json:"expected"`}
	if err:=json.Unmarshal(c08Read(t,"expected-rebuild.json"),&expected);err!=nil{t.Fatal(err)}
	if a.EdgeSetHash!=expected.Expected.EdgeSetHash{t.Fatalf("reference hash: %s != %s",a.EdgeSetHash,expected.Expected.EdgeSetHash)}
	slices.Reverse(req.Snapshot.Entities);slices.Reverse(req.Snapshot.Relationships)
	b,issues:=inventory.Normalize(ctx,req.Snapshot);if len(issues)>0||a.EdgeSetHash!=b.EdgeSetHash{t.Fatalf("reorder: %#v %v",b,issues)}
	x,_:=json.Marshal(a.Snapshot);y,_:=json.Marshal(b.Snapshot);if !bytes.Equal(x,y){t.Fatal("identity/order changed")}
	// Deep copy retains provenance without aliasing source.
	a.Snapshot.Relationships[0].Provenance.RecordRef="modified"
	if a.Snapshot.Relationships[0].Provenance.RecordRef==b.Snapshot.Relationships[0].Provenance.RecordRef{t.Fatal("aliased provenance")}
	// Changing a real grant changes the hash; a duplicate ID is rejected.
	for i:=range req.Snapshot.Relationships{if req.Snapshot.Relationships[i].Permission!=nil{v:="write";req.Snapshot.Relationships[i].Permission=&v}}
	c,issues:=inventory.Normalize(ctx,req.Snapshot);if len(issues)>0||c.EdgeSetHash==b.EdgeSetHash{t.Fatalf("semantic change not reflected: %v",issues)}
	req.Snapshot.Entities=append(req.Snapshot.Entities,req.Snapshot.Entities[0])
	if n,issues:=inventory.Normalize(ctx,req.Snapshot);len(issues)==0||n.EdgeSetHash!=""{t.Fatal("duplicate accepted")}
}
func TestC08NormalizationDoesNotChangeAuthority(t *testing.T){
	ctx:=context.Background();root:=filepath.Join(t.TempDir(),"data")
	store,err:=storage.OpenFileStore(root);if err!=nil{t.Fatal(err)}
	defer func(){_ = store.Close(ctx)}()
	req,err:=storage.DecodeCommitRequest(bytes.NewReader(c08Read(t,"commit-positive.json")));if err!=nil{t.Fatal(err)}
	a,err:=store.Commit(ctx,req);if err!=nil{t.Fatal(err)}
	before,err:=os.ReadFile(filepath.Join(root,"manifest.json"));if err!=nil{t.Fatal(err)}
	if n,issues:=inventory.Normalize(ctx,req.Snapshot);len(issues)>0||n.EdgeSetHash==""{t.Fatal(issues)}
	bad,err:=storage.DecodeCommitRequest(bytes.NewReader(c08Read(t,"commit-tenant-mismatch.json")));if err!=nil{t.Fatal(err)}
	if n,issues:=inventory.Normalize(ctx,bad.Snapshot);len(issues)==0||n.EdgeSetHash!=""{t.Fatal("tenant mismatch normalized")}
	cancelled,cancel:=context.WithCancel(ctx);cancel()
	if n,issues:=inventory.Normalize(cancelled,req.Snapshot);len(issues)==0||n.EdgeSetHash!=""{t.Fatal("cancelled normalization completed")}
	if err:=store.Close(ctx);err!=nil{t.Fatal(err)}
	store,err=storage.OpenFileStore(root);if err!=nil{t.Fatal(err)}
	b,err:=store.Commit(ctx,req);if err!=nil||!b.Replayed||b.Revision!=a.Revision||b.SnapshotSHA256!=a.SnapshotSHA256{t.Fatalf("replay: %#v %v",b,err)}
	after,err:=os.ReadFile(filepath.Join(root,"manifest.json"));if err!=nil||!bytes.Equal(before,after){t.Fatal("normalization changed authority")}
}
func TestC08RawLimitAndCancellation(t *testing.T){
	raw:=c08Read(t,"commit-positive.json")
	i:=bytes.Index(raw,[]byte(`"snapshot": {`));if i<0{t.Fatal("fixture shape")}
	i+=len(`"snapshot": {`)
	oversized:=append(append(append([]byte{},raw[:i]...),bytes.Repeat([]byte(" "),int(storage.MaxSnapshotBytes))...),raw[i:]...)
	if int64(len(oversized))>=storage.MaxRequestBytes{t.Fatal("test must exercise raw snapshot rather than envelope limit")}
	_,err:=storage.DecodeCommitRequest(bytes.NewReader(oversized));var decode *storage.DecodeError
	if !errors.As(err,&decode)||decode.Code!="REQUEST_TOO_LARGE"{t.Fatalf("raw limit: %v",err)}
	ctx,cancel:=context.WithCancel(context.Background());cancel()
	if _,err:=storage.DecodeCommitRequestContext(ctx,bytes.NewReader(raw));!errors.Is(err,context.Canceled){t.Fatalf("cancelled decode: %v",err)}
}
