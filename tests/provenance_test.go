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
	"slices"
	"testing"

	"github.com/Parsa-Emami/Privattice/internal/inventory"
	"github.com/Parsa-Emami/Privattice/internal/storage"
)

func c09Read(t *testing.T, name string) []byte {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(repositoryRoot(t), "tests/fixtures/privattice/C09", name))
	if err != nil { t.Fatal(err) }
	return b
}

func TestC09FixtureHashes(t *testing.T) {
	var m fixtureManifest
	if err:=json.Unmarshal(c09Read(t,"manifest.json"),&m);err!=nil{t.Fatal(err)}
	if m.SchemaVersion!=1||m.License!="Apache-2.0"||m.Provenance.ContainsRealCustomerData||len(m.Fixtures)!=2{t.Fatal("invalid manifest")}
	for _,f:=range m.Fixtures{
		d:=sha256.Sum256(c09Read(t,filepath.Base(f.Path)))
		if f.SHA256!="sha256:"+hex.EncodeToString(d[:])||f.License!="Apache-2.0"{t.Fatalf("fixture integrity: %s",f.ID)}
	}
}

func TestC09ConflictsRemainIndividuallyInspectable(t *testing.T) {
	ctx:=context.Background()
	req,err:=storage.DecodeCommitRequest(bytes.NewReader(c09Read(t,"commit-conflicting.json")))
	if err!=nil{t.Fatal(err)}
	original,err:=json.Marshal(req.Snapshot);if err!=nil{t.Fatal(err)}
	a,view,issues:=inventory.NormalizeAndInspect(ctx,req.Snapshot)
	if len(issues)!=0||view.AuthorizationDecision||view.ConflictGroupCount!=1||len(view.Assertions)!=3{t.Fatalf("inspection: %#v %v",view,issues)}
	count:=0
	for _,v:=range view.Assertions{
		if v.Conflicting{count++;if v.Kind!="grants"||v.Permission==nil||*v.Permission!="read"{t.Fatal("wrong conflict scope")}}
		if v.Effect=="deny"&&(v.Provenance.RecordRef!="acl/acl-002"||v.Provenance.ObservedAt!="2026-12-01T11:55:00Z"||v.Confidence.Score!=0.72||v.Confidence.Label!="inferred"||v.Confidence.Basis!="synthetic_conflict_record"){t.Fatalf("lost source evidence: %#v",v)}
	}
	if count!=2{t.Fatal("both competing assertions must remain")}
	after,err:=json.Marshal(req.Snapshot);if err!=nil||!bytes.Equal(original,after){t.Fatal("mutated input")}
	slices.Reverse(req.Snapshot.Relationships)
	b,reordered,issues:=inventory.NormalizeAndInspect(ctx,req.Snapshot)
	if len(issues)!=0||a.EdgeSetHash!=b.EdgeSetHash||!reflect.DeepEqual(view,reordered){t.Fatal("reorder changed inspection")}
	for i:=range req.Snapshot.Relationships{if req.Snapshot.Relationships[i].Effect=="deny"{v:="write";req.Snapshot.Relationships[i].Permission=&v}}
	_,separate,issues:=inventory.NormalizeAndInspect(ctx,req.Snapshot)
	if len(issues)!=0||separate.ConflictGroupCount!=0||len(separate.Assertions)!=3{t.Fatal("different permissions conflated")}
	ctx2,cancel:=context.WithCancel(ctx);cancel()
	if _,v,issues:=inventory.NormalizeAndInspect(ctx2,req.Snapshot);len(issues)==0||len(v.Assertions)!=0||!issues[0].Retryable{t.Fatal("cancelled inspection published partial result")}
}

func TestC09RecoveryAndMissingEvidence(t *testing.T) {
	ctx:=context.Background()
	root:=filepath.Join(t.TempDir(),"data")
	store,err:=storage.OpenFileStore(root);if err!=nil{t.Fatal(err)}
	defer func(){_ = store.Close(ctx)}()
	req,err:=storage.DecodeCommitRequest(bytes.NewReader(c09Read(t,"commit-conflicting.json")));if err!=nil{t.Fatal(err)}
	committed,err:=store.Commit(ctx,req);if err!=nil{t.Fatal(err)}
	_,original,issues:=inventory.NormalizeAndInspect(ctx,req.Snapshot);if len(issues)!=0{t.Fatal(issues)}
	before,err:=os.ReadFile(filepath.Join(root,"manifest.json"));if err!=nil{t.Fatal(err)}
	bad,err:=storage.DecodeCommitRequest(bytes.NewReader(c09Read(t,"commit-missing-provenance.json")));if err!=nil{t.Fatal(err)}
	if _,v,issues:=inventory.NormalizeAndInspect(ctx,bad.Snapshot);len(issues)==0||len(v.Assertions)!=0{t.Fatal("missing provenance accepted")}
	if _,err:=store.Commit(ctx,bad);err==nil{t.Fatal("missing provenance committed")}
	if _,err:=store.Load(ctx,bad.Snapshot.TenantID,bad.Snapshot.SnapshotID);!errors.Is(err,storage.ErrNotFound){t.Fatalf("rejected snapshot visible: %v",err)}
	if err:=store.Close(ctx);err!=nil{t.Fatal(err)}
	store,err=storage.OpenFileStore(root);if err!=nil{t.Fatal(err)}
	loaded,err:=store.Load(ctx,req.Snapshot.TenantID,req.Snapshot.SnapshotID);if err!=nil{t.Fatal(err)}
	_,restored,issues:=inventory.NormalizeAndInspect(ctx,loaded.Snapshot)
	if len(issues)!=0||!reflect.DeepEqual(original,restored)||loaded.Commit.SnapshotSHA256!=committed.SnapshotSHA256{t.Fatal("restart changed assertion evidence")}
	replayed,err:=store.Commit(ctx,req);if err!=nil||!replayed.Replayed||replayed.Revision!=committed.Revision||replayed.GraphProjectionCreated{t.Fatalf("replay: %#v %v",replayed,err)}
	after,err:=os.ReadFile(filepath.Join(root,"manifest.json"));if err!=nil||!bytes.Equal(before,after){t.Fatal("inspection or rejection modified authority")}
}
