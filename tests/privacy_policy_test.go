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
	"time"

	"github.com/Parsa-Emami/Privattice/internal/graph"
	"github.com/Parsa-Emami/Privattice/internal/inventory"
	"github.com/Parsa-Emami/Privattice/internal/retention"
	"github.com/Parsa-Emami/Privattice/internal/storage"
)

func c38Read(t *testing.T, name string) []byte {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(repositoryRoot(t), "tests/fixtures/privattice/C38", name))
	if err != nil { t.Fatal(err) }
	return raw
}

func TestC38PolicyFixtureHashesAndLimits(t *testing.T) {
	var m struct {
		SchemaVersion int `json:"schema_version"`
		Provenance struct {
			License string
			ContainsRealCustomerData bool `json:"contains_real_customer_data"`
		}
		Fixtures []struct { ID, Path, SHA256, License string }
		Expected struct {
			Limits struct {
				StoreBytes int64 `json:"store_bytes"`
				MaxSnapshots int `json:"max_snapshots"`
				MaxOperations int `json:"max_operations"`
				MaxManifestBytes int64 `json:"max_manifest_bytes"`
			}
		}
	}
	if err := json.Unmarshal(c38Read(t, "manifest.json"), &m); err != nil { t.Fatal(err) }
	if m.SchemaVersion != 1 || m.Provenance.License != "Apache-2.0" || m.Provenance.ContainsRealCustomerData || len(m.Fixtures) != 3 { t.Fatal("fixture inventory") }
	for _, f := range m.Fixtures {
		if f.Path != "tests/fixtures/privattice/C38/"+f.ID+".json" { t.Fatal("fixture path") }
		h := sha256.Sum256(c38Read(t,f.ID+".json"))
		if f.SHA256 != "sha256:"+hex.EncodeToString(h[:]) || f.License != "Apache-2.0" { t.Fatal("fixture digest/license") }
	}
	l := m.Expected.Limits
	if l.StoreBytes != storage.MaxStoreBytes || l.MaxSnapshots != storage.MaxSnapshots || l.MaxOperations != storage.MaxOperations || l.MaxManifestBytes != storage.MaxManifestBytes { t.Fatal("documented storage limits drifted") }
}

func TestC38RetirementPreservesOtherAuthorityAndRejectsReplayAfterRestart(t *testing.T) {
	ctx := context.Background()
	root := filepath.Join(t.TempDir(),"data")
	store, err := storage.OpenFileStore(root)
	if err != nil { t.Fatal(err) }
	defer func(){ _ = store.Close(ctx) }()
	request := func(name,id string) []byte {
		raw, err := json.Marshal(map[string]any{"schema_version":1,"api_version":"v1","request_id":id,"snapshot":json.RawMessage(c38Read(t,name))})
		if err != nil { t.Fatal(err) }
		return raw
	}
	req, err := storage.DecodeCommitRequest(bytes.NewReader(request("snapshot-positive.json","c38-first")))
	if err != nil { t.Fatal(err) }
	first, err := inventory.CommitRevision(ctx,store,req)
	if err != nil || first.Revision != 1 || first.GraphProjectionCreated { t.Fatalf("first receipt: %#v %v",first,err) }
	if _,err := storage.DecodeCommitRequest(bytes.NewReader(request("snapshot-invalid.json","c38-invalid"))); err == nil { t.Fatal("invalid snapshot admitted") }
	saved, err := store.Load(ctx,req.Snapshot.TenantID,req.Snapshot.SnapshotID)
	if err != nil { t.Fatal(err) }
	projection, err := graph.Build(ctx,saved,graph.DefaultLimits())
	if err != nil { t.Fatal(err) }
	var expected struct { Expected struct { EdgeSetHash string `json:"edge_set_hash"` } }
	if err := json.Unmarshal(c38Read(t,"expected-analysis.json"),&expected); err != nil { t.Fatal(err) }
	if projection.Summary().EdgeSetHash != expected.Expected.EdgeSetHash { t.Fatal("projection drift") }
	q := retention.Request{TenantID:req.Snapshot.TenantID,Before:time.Now().UTC().Format(time.RFC3339Nano)}
	plan,err := store.PlanRetention(ctx,q)
	if err != nil || len(plan.Entries)!=1 { t.Fatalf("plan %#v %v",plan,err) }
	other,err := storage.DecodeCommitRequest(bytes.NewReader(request("snapshot-positive.json","c38-other")))
	if err != nil { t.Fatal(err) }
	other.Snapshot.TenantID="tenant:other"
	other.Snapshot.SnapshotID="c38-other-snapshot"
	for i:=range other.Snapshot.Entities { other.Snapshot.Entities[i].TenantID="tenant:other" }
	for i:=range other.Snapshot.Relationships { other.Snapshot.Relationships[i].TenantID="tenant:other" }
	second,err:=inventory.CommitRevision(ctx,store,other)
	if err!=nil || second.Revision!=2 { t.Fatalf("other: %#v %v",second,err) }
	if _,err=store.ApplyRetention(ctx,q,plan.PlanSHA256);!errors.Is(err,retention.ErrStale){t.Fatalf("stale plan: %v",err)}
	plan,err=store.PlanRetention(ctx,q)
	if err!=nil||len(plan.Entries)!=1{t.Fatalf("refreshed plan: %#v %v",plan,err)}
	result,err:=store.ApplyRetention(ctx,q,plan.PlanSHA256)
	if err!=nil||result.Expired!=1||result.GraphCurrent{t.Fatalf("retirement: %#v %v",result,err)}
	check:=func(){
		t.Helper()
		if _,err:=store.Load(ctx,req.Snapshot.TenantID,req.Snapshot.SnapshotID);!errors.Is(err,storage.ErrNotFound){t.Fatal("retired source visible")}
		if _,err:=inventory.CommitRevision(ctx,store,req);!errors.Is(err,retention.ErrExpired){t.Fatalf("expired replay: %v",err)}
		s,err:=store.Load(ctx,other.Snapshot.TenantID,other.Snapshot.SnapshotID)
		if err!=nil||s.Commit.SnapshotSHA256!=second.SnapshotSHA256{t.Fatal("unrelated authority lost")}
		h,err:=store.History(ctx,inventory.HistoryRequest{SchemaVersion:1,TenantID:req.Snapshot.TenantID,Limit:5})
		if err!=nil||len(h.Entries)!=0{t.Fatal("retired history visible")}
	}
	check()
	if err=store.Close(ctx);err!=nil{t.Fatal(err)}
	store,err=storage.OpenFileStore(root)
	if err!=nil{t.Fatal(err)}
	check()
	replay,err:=inventory.CommitRevision(ctx,store,other)
	if err!=nil||!replay.Replayed||replay.Revision!=second.Revision{t.Fatalf("lost ACK replay: %#v %v",replay,err)}
}
