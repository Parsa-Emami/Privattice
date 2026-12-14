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
	"testing"

	"github.com/Parsa-Emami/Privattice/internal/importer"
	"github.com/Parsa-Emami/Privattice/internal/storage"
)

func c37Read(t *testing.T, name string) []byte {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(repositoryRoot(t), "tests/fixtures/privattice/C37", name))
	if err != nil { t.Fatal(err) }
	return raw
}

func TestC37FixtureHashes(t *testing.T) {
	var manifest struct {
		SchemaVersion int `json:"schema_version"`
		Provenance struct {
			License string `json:"license"`
			ContainsRealCustomerData bool `json:"contains_real_customer_data"`
		} `json:"provenance"`
		Fixtures []struct {
			ID, Path, SHA256, License string
		} `json:"fixtures"`
	}
	if err := json.Unmarshal(c37Read(t, "manifest.json"), &manifest); err != nil { t.Fatal(err) }
	if manifest.SchemaVersion != 1 || manifest.Provenance.License != "Apache-2.0" || manifest.Provenance.ContainsRealCustomerData || len(manifest.Fixtures) != 3 { t.Fatal("unexpected fixture inventory") }
	for _, f := range manifest.Fixtures {
		if f.Path != "tests/fixtures/privattice/C37/"+f.ID+".json" { t.Fatal("unexpected fixture path") }
		sum := sha256.Sum256(c37Read(t, f.ID+".json"))
		if f.SHA256 != "sha256:"+hex.EncodeToString(sum[:]) || f.License != "Apache-2.0" { t.Fatalf("fixture integrity: %s", f.ID) }
	}
}

func TestC37ValidationAndCommitRejectionPreserveAuthorityAfterRestart(t *testing.T) {
	ctx := context.Background()
	root := filepath.Join(t.TempDir(), "data")
	positive, invalid := c37Read(t, "snapshot-positive.json"), c37Read(t, "snapshot-invalid.json")
	envelope := func(snapshot []byte, id string, validate bool) []byte {
		v := map[string]any{"schema_version":1, "api_version":"v1", "request_id":id, "snapshot":json.RawMessage(snapshot)}
		if validate { v["operation"] = "validate_inventory_snapshot" }
		raw, err := json.Marshal(v)
		if err != nil { t.Fatal(err) }
		return raw
	}
	assertRejected := func() {
		t.Helper()
		resp, status := importer.Process(ctx, bytes.NewReader(envelope(invalid, "c37-invalid", true)))
		if status != 422 || resp.Status != "rejected" || resp.Result != nil { t.Fatalf("semantic rejection: %d %#v", status, resp) }
		codes := map[string]bool{}
		for _, issue := range resp.Errors { codes[issue.Code] = true }
		if !codes["RELATIONSHIP_PROVENANCE_REQUIRED"] || !codes["RELATIONSHIP_ENDPOINT_NOT_FOUND"] { t.Fatalf("missing semantic rejection codes: %v", codes) }
		_, err := storage.DecodeCommitRequest(bytes.NewReader(envelope(invalid, "c37-invalid", false)))
		var decode *storage.DecodeError
		if !errors.As(err, &decode) || decode.Code != "IMPORT_REQUIRED_COLUMN" { t.Fatalf("strict commit rejection: %v", err) }
		bad, status := importer.Process(ctx, bytes.NewReader([]byte("{")))
		if status != 400 || bad.Status != "rejected" || bad.Result != nil || len(bad.Errors) == 0 || bad.Errors[0].Code != "INVALID_JSON" { t.Fatalf("malformed input: %d %#v", status, bad) }
	}
	valid, status := importer.Process(ctx, bytes.NewReader(envelope(positive, "c37-valid", true)))
	if status != 200 || valid.Result == nil || valid.Result.Persisted || valid.Result.GraphProjectionCreated { t.Fatalf("validation must not persist or create authority: %d %#v",status,valid) }
	store, err := storage.OpenFileStore(root)
	if err != nil { t.Fatal(err) }
	defer func(){ _ = store.Close(ctx) }()
	request, err := storage.DecodeCommitRequest(bytes.NewReader(envelope(positive, "c37-save", false)))
	if err != nil { t.Fatal(err) }
	first, err := store.Commit(ctx, request)
	if err != nil || first.Revision != 1 || first.GraphProjectionCreated { t.Fatalf("commit: %#v %v", first, err) }
	path := filepath.Join(root,"manifest.json")
	before, err := os.ReadFile(path)
	if err != nil { t.Fatal(err) }
	assertUnchanged := func() {
		t.Helper()
		after, err := os.ReadFile(path)
		if err != nil || !bytes.Equal(before, after) { t.Fatal("invalid input altered durable manifest") }
		loaded, err := store.Load(ctx, request.Snapshot.TenantID, request.Snapshot.SnapshotID)
		if err != nil || loaded.Commit.SnapshotSHA256 != first.SnapshotSHA256 { t.Fatalf("accepted authority lost: %#v %v",loaded,err) }
	}
	assertRejected()
	assertUnchanged()
	if err := store.Close(ctx); err != nil { t.Fatal(err) }
	store, err = storage.OpenFileStore(root)
	if err != nil { t.Fatal(err) }
	assertRejected()
	assertUnchanged()
}
