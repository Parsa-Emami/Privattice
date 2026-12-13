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
	"strings"
	"testing"

	"github.com/Parsa-Emami/Privattice/internal/contracts"
	"github.com/Parsa-Emami/Privattice/internal/importer"
	"github.com/Parsa-Emami/Privattice/internal/storage"
)

func c07Read(t *testing.T,name string)[]byte{
	t.Helper(); b,err:=os.ReadFile(filepath.Join(repositoryRoot(t),"tests/fixtures/privattice/C07",name));if err!=nil{t.Fatal(err)};return b
}

func TestC07FixtureHashes(t *testing.T){
	var m fixtureManifest
	if err:=json.Unmarshal(c07Read(t,"manifest.json"),&m);err!=nil{t.Fatal(err)}
	if m.SchemaVersion!=1||m.License!="Apache-2.0"||m.Provenance.ContainsRealCustomerData||len(m.Fixtures)!=4{t.Fatal("fixture inventory")}
	for _,f:=range m.Fixtures{
		digest:=sha256.Sum256(c07Read(t,filepath.Base(f.Path)))
		if f.SHA256!="sha256:"+hex.EncodeToString(digest[:])||f.License!="Apache-2.0"{t.Fatalf("fixture integrity: %s",f.ID)}
	}
}

func c07Snapshot(t *testing.T)[]byte{
	t.Helper();var envelope struct{Snapshot json.RawMessage `json:"snapshot"`}
	if err:=json.Unmarshal(c07Read(t,"commit-positive.json"),&envelope);err!=nil{t.Fatal(err)};return envelope.Snapshot
}

func TestC07VersionedParserRejectsUnsupportedInput(t *testing.T){
	ctx:=context.Background();good:=c07Snapshot(t)
	if s,issues:=importer.Parse(ctx,bytes.NewReader(good));len(issues)!=0||len(s.Entities)!=3{t.Fatalf("positive: %#v %v",s,issues)}
	var unsupported=bytes.Replace(good,[]byte(`"schema_version": 1`),[]byte(`"schema_version": 2`),1)
	var wrongSource=bytes.Replace(good,[]byte("repository_fixture"),[]byte("unknown_provider"),1)
	var wrongColumn=bytes.Replace(good,[]byte(`"source_ref"`),[]byte(`"Source_Ref"`),1)
	var duplicate=bytes.Replace(good,[]byte(`"schema_version": 1`),[]byte(`"schema_version": 1, "schema_version": 1`),1)
	var traversal=bytes.Replace(good,[]byte("users/u-001"),[]byte("users/../secret"),1)
	var missing=bytes.Replace(good,[]byte(`"score": 1,`),nil,1)
	for _,c:=range []struct{name string;raw []byte;code string}{
		{"malformed",[]byte("{"),"INVALID_JSON"},
		{"version",unsupported,"UNSUPPORTED_SNAPSHOT_SCHEMA_VERSION"},
		{"source",wrongSource,"IMPORT_SOURCE_TYPE_UNSUPPORTED"},
		{"column",wrongColumn,"UNKNOWN_FIELD"},
		{"duplicate",duplicate,"DUPLICATE_JSON_KEY"},
		{"traversal",traversal,"IMPORT_REFERENCE_UNSAFE"},
		{"required",missing,"IMPORT_REQUIRED_COLUMN"},
		{"oversized",bytes.Repeat([]byte(" "),int(importer.MaxSnapshotBytes+1)),"REQUEST_TOO_LARGE"},
		{"invalid utf8",[]byte{0xff},"INVALID_JSON"},
	}{
		t.Run(c.name,func(t *testing.T){s,issues:=importer.Parse(ctx,bytes.NewReader(c.raw));if len(issues)==0||issues[0].Code!=c.code||s.SnapshotID!=""{t.Fatalf("expected %s, got %#v %v",c.code,s,issues)}})
	}
}

func TestC07RejectedAndInterruptedImportPreservesAuthority(t *testing.T){
	ctx:=context.Background();root:=filepath.Join(t.TempDir(),"data")
	store,err:=storage.OpenFileStore(root);if err!=nil{t.Fatal(err)}
	defer func(){_ = store.Close(ctx)}()
	request,err:=storage.DecodeCommitRequest(bytes.NewReader(c07Read(t,"commit-positive.json")));if err!=nil{t.Fatal(err)}
	first,err:=store.Commit(ctx,request);if err!=nil||first.Revision!=1{t.Fatalf("first: %#v %v",first,err)}
	path:=filepath.Join(root,"manifest.json");before,err:=os.ReadFile(path);if err!=nil{t.Fatal(err)}
	for _,name:=range []string{"commit-unknown-field.json","commit-tenant-mismatch.json","commit-invalid-request-id.json"}{
		bad,err:=storage.DecodeCommitRequest(bytes.NewReader(c07Read(t,name)))
		if err==nil{if _,err=store.Commit(ctx,bad);err==nil{t.Fatalf("accepted %s",name)}}
	}
	bad:=request;bad.Snapshot.Source.SourceType="unsupported";bad.RequestID="c07-unsupported";bad.Snapshot.SnapshotID="c07-unsupported"
	if _,err:=store.Commit(ctx,bad);err==nil{t.Fatal("unsupported source accepted")}
	// A client-supplied symlink path is rejected as a column, never opened.
	target:=filepath.Join(t.TempDir(),"target");if err:=os.WriteFile(target,[]byte("must not read"),0600);err!=nil{t.Fatal(err)}
	link:=filepath.Join(filepath.Dir(target),"link");if err:=os.Symlink(target,link);err!=nil{t.Fatal(err)}
	var supplied map[string]any;if err:=json.Unmarshal(c07Read(t,"commit-positive.json"),&supplied);err!=nil{t.Fatal(err)}
	supplied["path"]=link;raw,err:=json.Marshal(supplied);if err!=nil{t.Fatal(err)}
	if _,err:=storage.DecodeCommitRequest(bytes.NewReader(raw));err==nil{t.Fatal("path accepted")}
	cancelled,cancel:=context.WithCancel(ctx);cancel()
	if s,issues:=importer.Parse(cancelled,bytes.NewReader(c07Snapshot(t)));s.SnapshotID!=""||len(issues)==0||!issues[0].Retryable{t.Fatalf("cancelled parse: %v",issues)}
	next:=request;next.RequestID="c07-next";next.Snapshot.SnapshotID="c07-next-snapshot"
	if _,err:=store.Commit(cancelled,next);!errors.Is(err,context.Canceled){t.Fatalf("cancelled commit: %v",err)}
	if _,err:=store.Load(ctx,next.Snapshot.TenantID,next.Snapshot.SnapshotID);!errors.Is(err,storage.ErrNotFound){t.Fatalf("incomplete visible: %v",err)}
	after,err:=os.ReadFile(path);if err!=nil||!bytes.Equal(before,after){t.Fatal("rejected/cancelled input changed authority")}
	if err:=store.Close(ctx);err!=nil{t.Fatal(err)};store,err=storage.OpenFileStore(root);if err!=nil{t.Fatal(err)}
	result,err:=store.Commit(ctx,next);if err!=nil||result.Revision!=2||result.GraphProjectionCreated{t.Fatalf("repeat: %#v %v",result,err)}
	replay,err:=store.Commit(ctx,next);if err!=nil||!replay.Replayed||replay.Revision!=2{t.Fatalf("replay: %#v %v",replay,err)}
	loaded,err:=store.Load(ctx,request.Snapshot.TenantID,request.Snapshot.SnapshotID);if err!=nil||loaded.Commit.SnapshotSHA256!=first.SnapshotSHA256{t.Fatalf("prior authority: %#v %v",loaded,err)}
}

func TestC07ValidationRouteRejectsDuplicateAndUnsupportedSource(t *testing.T){
	// Use the exact handler entrypoint called by the engine HTTP route.
	raw:=c07Snapshot(t);prefix:=`{"schema_version":1,"api_version":"v1","request_id":"c07-validate","operation":"validate_inventory_snapshot","snapshot":`
	for _,s:=range []string{strings.Replace(string(raw),`"schema_version": 1`,`"schema_version": 1, "schema_version": 1`,1),strings.Replace(string(raw),"repository_fixture","unknown_provider",1)}{
		resp,status:=importer.Process(context.Background(),strings.NewReader(prefix+s+"}"))
		if status!=422||resp.Status!="rejected"||resp.Result!=nil{t.Fatalf("invalid validation accepted: %d %#v",status,resp)}
	}
	resp,status:=importer.Process(context.Background(),strings.NewReader(prefix+string(raw)+"}"))
	if status!=200||resp.Result==nil||resp.Result.Persisted||resp.Result.GraphProjectionCreated{t.Fatalf("positive: %d %#v",status,resp)}
	_ = contracts.SchemaVersion
}
