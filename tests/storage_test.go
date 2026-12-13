//go:build linux

package storage_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/Parsa-Emami/Privattice/internal/storage"
)

type fixtureManifest struct {
	SchemaVersion int `json:"schema_version"`
	License string `json:"license"`
	Provenance struct {
		ContainsRealCustomerData bool `json:"contains_real_customer_data"`
	} `json:"provenance"`
	Fixtures []struct {
		ID string `json:"id"`
		Path string `json:"path"`
		SHA256 string `json:"sha256"`
		ExpectedStatus int `json:"expected_status"`
		ExpectedErrorCodes []string `json:"expected_error_codes"`
		License string `json:"license"`
	} `json:"fixtures"`
}

func repositoryRoot(t *testing.T) string {
	t.Helper()
	_, filename, _, ok := runtime.Caller(0)
	if !ok { t.Fatal("unable to locate test source") }
	return filepath.Dir(filepath.Dir(filename))
}

func TestC05SyntheticFixtureManifestIsHashPinned(t *testing.T) {
	root := repositoryRoot(t)
	raw, err := os.ReadFile(filepath.Join(root, "tests/fixtures/privattice/C05/manifest.json"))
	if err != nil { t.Fatal(err) }
	var manifest fixtureManifest
	if err := json.Unmarshal(raw, &manifest); err != nil { t.Fatal(err) }
	if manifest.SchemaVersion != 1 || manifest.License != "Apache-2.0" || manifest.Provenance.ContainsRealCustomerData || len(manifest.Fixtures) != 4 {
		t.Fatalf("invalid C05 fixture manifest: %#v", manifest)
	}
	for _, fixture := range manifest.Fixtures {
		if fixture.License != "Apache-2.0" { t.Fatalf("%s has an incompatible license", fixture.ID) }
		content, err := os.ReadFile(filepath.Join(root, filepath.FromSlash(fixture.Path)))
		if err != nil { t.Fatal(err) }
		digest := sha256.Sum256(content)
		if fixture.SHA256 != "sha256:"+hex.EncodeToString(digest[:]) {
			t.Fatalf("%s fixture hash mismatch", fixture.ID)
		}
	}
}

func TestC05PublicStoreAPICommitsAndRestoresARealSnapshot(t *testing.T) {
	root := filepath.Join(t.TempDir(), "data")
	store, err := storage.OpenFileStore(root)
	if err != nil { t.Fatal(err) }
	fixture, err := os.ReadFile(filepath.Join(repositoryRoot(t), "tests/fixtures/privattice/C05/commit-positive.json"))
	if err != nil { t.Fatal(err) }
	request, err := storage.DecodeCommitRequest(bytes.NewReader(fixture))
	if err != nil { t.Fatal(err) }
	committed, err := store.Commit(context.Background(), request)
	if err != nil { t.Fatal(err) }
	if !committed.Persisted || committed.GraphProjectionCreated || committed.Revision != 1 {
		t.Fatalf("unexpected durable result: %#v", committed)
	}
	if err := store.Close(context.Background()); err != nil { t.Fatal(err) }
	reopened, err := storage.OpenFileStore(root)
	if err != nil { t.Fatal(err) }
	defer reopened.Close(context.Background())
	loaded, err := reopened.Load(context.Background(), request.Snapshot.TenantID, request.Snapshot.SnapshotID)
	if err != nil { t.Fatal(err) }
	if loaded.Snapshot.SnapshotID != request.Snapshot.SnapshotID || loaded.Commit.SnapshotSHA256 != committed.SnapshotSHA256 {
		t.Fatalf("restored snapshot differs from accepted source: %#v", loaded)
	}
	canonical, err := json.Marshal(loaded.Snapshot)
	if err != nil { t.Fatal(err) }
	digest := sha256.Sum256(canonical)
	if loaded.Commit.SnapshotSHA256 != "sha256:"+hex.EncodeToString(digest[:]) {
		t.Fatalf("restored snapshot digest mismatch: %s", loaded.Commit.SnapshotSHA256)
	}
}

func TestC05InvalidTenantFixtureCannotBePersisted(t *testing.T) {
	root := repositoryRoot(t)
	fixture, err := os.ReadFile(filepath.Join(root, "tests/fixtures/privattice/C05/commit-tenant-mismatch.json"))
	if err != nil { t.Fatal(err) }
	request, err := storage.DecodeCommitRequest(bytes.NewReader(fixture))
	if err != nil { t.Fatal(err) }
	store, err := storage.OpenFileStore(filepath.Join(t.TempDir(), "data"))
	if err != nil { t.Fatal(err) }
	defer store.Close(context.Background())
	if _, err := store.Commit(context.Background(), request); err == nil {
		t.Fatal("cross-tenant snapshot was persisted")
	}
}

func TestC05ClientCannotChooseStoragePath(t *testing.T) {
	root := repositoryRoot(t)
	fixture, err := os.ReadFile(filepath.Join(root, "tests/fixtures/privattice/C05/commit-unknown-field.json"))
	if err != nil { t.Fatal(err) }
	if _, err := storage.DecodeCommitRequest(bytes.NewReader(fixture)); err == nil {
		t.Fatal("unknown client-controlled storage path was accepted")
	}
}
