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

	"github.com/Parsa-Emami/Privattice/internal/storage"
)

func c06Fixture(t *testing.T, name string) []byte {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(repositoryRoot(t), "tests/fixtures/privattice/C06", name))
	if err != nil { t.Fatal(err) }
	return raw
}

func c06Request(t *testing.T, name string) storage.CommitRequest {
	t.Helper()
	request, err := storage.DecodeCommitRequest(bytes.NewReader(c06Fixture(t,name)))
	if err != nil { t.Fatal(err) }
	return request
}

func TestC06FixtureHashes(t *testing.T) {
	var manifest fixtureManifest
	if err := json.Unmarshal(c06Fixture(t,"manifest.json"), &manifest); err != nil { t.Fatal(err) }
	if manifest.SchemaVersion != 1 || manifest.License != "Apache-2.0" || manifest.Provenance.ContainsRealCustomerData || len(manifest.Fixtures) != 2 { t.Fatal("invalid fixture inventory") }
	for _, f := range manifest.Fixtures {
		digest := sha256.Sum256(c06Fixture(t,filepath.Base(f.Path)))
		if f.License != "Apache-2.0" || f.SHA256 != "sha256:"+hex.EncodeToString(digest[:]) { t.Fatalf("fixture integrity failure: %s",f.ID) }
	}
}

func TestC06RuntimeRecoveryPreservesAuthority(t *testing.T) {
	ctx := context.Background()
	root := filepath.Join(t.TempDir(),"data")
	store, err := storage.OpenFileStore(root)
	if err != nil { t.Fatal(err) }
	defer func(){ _ = store.Close(ctx) }()
	first := c06Request(t,"commit-positive.json")
	a, err := store.Commit(ctx,first)
	if err != nil || !a.Persisted || a.GraphProjectionCreated || a.Revision != 1 { t.Fatalf("first commit: %#v %v",a,err) }
	second := c06Request(t,"commit-positive.json")
	second.RequestID = "c06-next-op"
	second.Snapshot.SnapshotID = "snapshot-c06-next"
	b, err := store.Commit(ctx,second)
	if err != nil || b.Revision != 2 || !b.Persisted { t.Fatalf("second commit: %#v %v",b,err) }
	manifestPath := filepath.Join(root,"manifest.json")
	before, err := os.ReadFile(manifestPath)
	if err != nil { t.Fatal(err) }
	invalid := c06Request(t,"commit-tenant-mismatch.json")
	if _, err := store.Commit(ctx,invalid); err == nil { t.Fatal("cross-tenant input accepted") }
	if err := store.Close(ctx); err != nil { t.Fatal(err) }
	store, err = storage.OpenFileStore(root)
	if err != nil { t.Fatal(err) }
	replay, err := store.Commit(ctx,first)
	if err != nil || !replay.Replayed || replay.Revision != 1 || replay.SnapshotSHA256 != a.SnapshotSHA256 { t.Fatalf("old replay: %#v %v",replay,err) }
	first.Snapshot.Entities[0].DisplayName = "modified"
	if _, err := store.Commit(ctx,first); !errors.Is(err,storage.ErrOperationConflict) { t.Fatalf("conflict: %v",err) }
	latest, err := store.Load(ctx,second.Snapshot.TenantID,second.Snapshot.SnapshotID)
	if err != nil || latest.Commit.Revision != 2 || latest.Commit.SnapshotSHA256 != b.SnapshotSHA256 { t.Fatalf("latest authority: %#v %v",latest,err) }
	after, err := os.ReadFile(manifestPath)
	if err != nil || !bytes.Equal(before,after) { t.Fatal("rejection or replay changed accepted manifest") }
}

func TestC06ModifiedObjectFailsClosed(t *testing.T) {
	ctx := context.Background()
	root := filepath.Join(t.TempDir(),"data")
	store, err := storage.OpenFileStore(root)
	if err != nil { t.Fatal(err) }
	result, err := store.Commit(ctx,c06Request(t,"commit-positive.json"))
	if err != nil { _ = store.Close(ctx); t.Fatal(err) }
	if err := store.Close(ctx); err != nil { t.Fatal(err) }
	path := filepath.Join(root,"objects",strings.TrimPrefix(result.SnapshotSHA256,"sha256:")+".json")
	raw, err := os.ReadFile(path)
	if err != nil { t.Fatal(err) }
	raw[len(raw)/2] ^= 1
	if err := os.WriteFile(path,raw,0600); err != nil { t.Fatal(err) }
	reopened, err := storage.OpenFileStore(root)
	if reopened != nil { _ = reopened.Close(ctx) }
	if !errors.Is(err,storage.ErrCorrupt) { t.Fatalf("modified authority accepted: %v",err) }
}

func TestC06OrphanIsNotAuthority(t *testing.T) {
	ctx := context.Background()
	root := filepath.Join(t.TempDir(),"data")
	store, err := storage.OpenFileStore(root)
	if err != nil { t.Fatal(err) }
	request := c06Request(t,"commit-positive.json")
	if err := store.Close(ctx); err != nil { t.Fatal(err) }
	raw, err := json.Marshal(request.Snapshot)
	if err != nil { t.Fatal(err) }
	digest := sha256.Sum256(raw)
	path := filepath.Join(root,"objects",hex.EncodeToString(digest[:])+".json")
	if err := os.WriteFile(path,raw,0600); err != nil { t.Fatal(err) }
	store, err = storage.OpenFileStore(root)
	if err != nil { t.Fatal(err) }
	defer store.Close(ctx)
	if _, err := store.Load(ctx,request.Snapshot.TenantID,request.Snapshot.SnapshotID); !errors.Is(err,storage.ErrNotFound) { t.Fatalf("orphan accepted: %v",err) }
	if _, err := os.Stat(path); !errors.Is(err,os.ErrNotExist) { t.Fatalf("orphan not reconciled: %v",err) }
}
