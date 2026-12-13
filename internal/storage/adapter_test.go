//go:build linux

package storage

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/Parsa-Emami/Privattice/internal/contracts"
)

func fixtureCommitRequest(t *testing.T) CommitRequest {
	t.Helper()
	raw, err := os.ReadFile("../../tests/fixtures/privattice/C05/commit-positive.json")
	if err != nil {
		t.Fatal(err)
	}
	request, err := DecodeCommitRequest(bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	return request
}

func TestFileStoreCommitReplayConflictsAndTenantIsolation(t *testing.T) {
	root := filepath.Join(t.TempDir(), "data")
	store, err := OpenFileStore(root)
	if err != nil { t.Fatal(err) }
	defer store.Close(context.Background())
	request := fixtureCommitRequest(t)
	first, err := store.Commit(context.Background(), request)
	if err != nil { t.Fatal(err) }
	if !first.Persisted || first.GraphProjectionCreated || first.Replayed || !first.Created || first.Revision != 1 {
		t.Fatalf("unexpected first commit: %#v", first)
	}
	replayed, err := store.Commit(context.Background(), request)
	if err != nil { t.Fatal(err) }
	if !replayed.Replayed || replayed.Revision != first.Revision || replayed.SnapshotSHA256 != first.SnapshotSHA256 {
		t.Fatalf("idempotent retry changed the commit: first=%#v retry=%#v", first, replayed)
	}
	changedOperation := request
	changedOperation.Snapshot.Entities = append([]contracts.Entity(nil), request.Snapshot.Entities...)
	changedOperation.Snapshot.Entities[0].DisplayName = "Changed Alice"
	if _, err := store.Commit(context.Background(), changedOperation); !errors.Is(err, ErrOperationConflict) {
		t.Fatalf("same operation ID with changed bytes: %v", err)
	}
	changedSnapshot := request
	changedSnapshot.RequestID = "c05-op-different"
	changedSnapshot.Snapshot = request.Snapshot
	changedSnapshot.Snapshot.Entities = append([]contracts.Entity(nil), request.Snapshot.Entities...)
	changedSnapshot.Snapshot.Entities[0].DisplayName = "Changed Alice"
	if _, err := store.Commit(context.Background(), changedSnapshot); !errors.Is(err, ErrSnapshotConflict) {
		t.Fatalf("immutable snapshot ID conflict: %v", err)
	}
	if _, err := store.Load(context.Background(), "tenant:other", request.Snapshot.SnapshotID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-tenant lookup must not reveal a snapshot: %v", err)
	}
	loaded, err := store.Load(context.Background(), request.Snapshot.TenantID, request.Snapshot.SnapshotID)
	if err != nil { t.Fatal(err) }
	if loaded.Snapshot.SnapshotID != request.Snapshot.SnapshotID || !loaded.Commit.Persisted || loaded.Commit.GraphProjectionCreated {
		t.Fatalf("unexpected loaded snapshot: %#v", loaded)
	}
}


func TestCommitDecoderRejectsDuplicateJSONKeys(t *testing.T) {
	for _, raw := range []string{
		`{"schema_version":1,"schema_version":1,"api_version":"v1","request_id":"x","snapshot":{}}`,
		`{"schema_version":1,"api_version":"v1","request_id":"x","snapshot":{"tenant_id":"tenant:a","tenant_id":"tenant:b"}}`,
	} {
		_, err := DecodeCommitRequest(bytes.NewBufferString(raw))
		var decode *DecodeError
		if !errors.As(err, &decode) || decode.Code != "DUPLICATE_JSON_KEY" {
			t.Fatalf("duplicate JSON key was not rejected: %v", err)
		}
	}
}


func TestCommitDecoderBoundsJSONNesting(t *testing.T) {
	raw := strings.Repeat("[", MaxJSONDepth+2) + "0" + strings.Repeat("]", MaxJSONDepth+2)
	_, err := DecodeCommitRequest(bytes.NewBufferString(raw))
	var decode *DecodeError
	if !errors.As(err, &decode) || decode.Code != "JSON_DEPTH_EXCEEDED" {
		t.Fatalf("deeply nested JSON was not rejected with a typed error: %v", err)
	}
}

func TestValidationAndUnknownFieldsFailBeforeDurableSideEffects(t *testing.T) {
	store, err := OpenFileStore(filepath.Join(t.TempDir(), "data"))
	if err != nil { t.Fatal(err) }
	defer store.Close(context.Background())
	request := fixtureCommitRequest(t)
	request.Snapshot.Entities[0].TenantID = "tenant:other"
	_, err = store.Commit(context.Background(), request)
	var validation *ValidationFailureError
	if !errors.As(err, &validation) || len(validation.Issues) == 0 || validation.Issues[0].Code != "TENANT_SCOPE_MISMATCH" {
		t.Fatalf("expected tenant validation failure, got %#v", err)
	}
	if _, err := store.Load(context.Background(), "tenant:demo", request.Snapshot.SnapshotID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("invalid snapshot became visible: %v", err)
	}
	if _, err := DecodeCommitRequest(bytes.NewReader([]byte(`{"schema_version":1,"api_version":"v1","request_id":"ok","snapshot":{},"data_dir":"/tmp"}`))); err == nil {
		t.Fatal("unknown storage path field was accepted")
	}
}


func TestNoSpaceClassifierPreservesWrappedFilesystemErrors(t *testing.T) {
	if !IsNoSpace(syscall.ENOSPC) || !IsNoSpace(fmt.Errorf("write failed: %w", syscall.ENOSPC)) {
		t.Fatal("filesystem ENOSPC was not classified")
	}
	if IsNoSpace(errors.New("unrelated failure")) {
		t.Fatal("unrelated error was classified as ENOSPC")
	}
}

func TestDiskFullDoesNotPublishVisibleStateAndRetrySucceeds(t *testing.T) {
	for _, point := range []string{"snapshot.write", "snapshot.write.partial", "snapshot.sync", "manifest.write", "manifest.write.partial", "manifest.sync"} {
		t.Run(point, func(t *testing.T) {
			root := filepath.Join(t.TempDir(), "data")
			store, err := openFileStore(root, 2, func(current string) error {
				if current == point { return syscall.ENOSPC }
				return nil
			})
			if err != nil { t.Fatal(err) }
			request := fixtureCommitRequest(t)
			if _, err := store.Commit(context.Background(), request); !errors.Is(err, syscall.ENOSPC) {
				t.Fatalf("expected ENOSPC at %s, got %v", point, err)
			}
			if err := store.Close(context.Background()); err != nil { t.Fatal(err) }
			recovered, err := OpenFileStore(root)
			if err != nil { t.Fatal(err) }
			if _, err := recovered.Load(context.Background(), request.Snapshot.TenantID, request.Snapshot.SnapshotID); !errors.Is(err, ErrNotFound) {
				t.Fatalf("failed write became visible: %v", err)
			}
			result, err := recovered.Commit(context.Background(), request)
			if err != nil { t.Fatal(err) }
			if !result.Persisted || result.Replayed { t.Fatalf("retry did not commit exactly once: %#v", result) }
			if err := recovered.Close(context.Background()); err != nil { t.Fatal(err) }
		})
	}
}

func TestProcessLockPreventsConcurrentWritersAndReleasesOnClose(t *testing.T) {
	root := filepath.Join(t.TempDir(), "data")
	first, err := OpenFileStore(root)
	if err != nil { t.Fatal(err) }
	if _, err := OpenFileStore(root); !errors.Is(err, ErrStoreLocked) {
		t.Fatalf("second process writer was not rejected: %v", err)
	}
	if err := first.Close(context.Background()); err != nil { t.Fatal(err) }
	second, err := OpenFileStore(root)
	if err != nil { t.Fatalf("lock was not released after close: %v", err) }
	if err := second.Close(context.Background()); err != nil { t.Fatal(err) }
}

func TestWriterQueueIsBounded(t *testing.T) {
	root := filepath.Join(t.TempDir(), "data")
	started := make(chan struct{})
	release := make(chan struct{})
	var once sync.Once
	store, err := openFileStore(root, 1, func(point string) error {
		if point == "commit.begin" {
			once.Do(func() { close(started) })
			<-release
		}
		return nil
	})
	if err != nil { t.Fatal(err) }
	request := fixtureCommitRequest(t)
	firstDone := make(chan error, 1)
	go func() { _, err := store.Commit(context.Background(), request); firstDone <- err }()
	select { case <-started: case <-time.After(3*time.Second): t.Fatal("writer did not start") }
	second := request
	second.RequestID = "c05-op-queued"
	secondDone := make(chan error, 1)
	go func() { _, err := store.Commit(context.Background(), second); secondDone <- err }()
	deadline := time.Now().Add(2 * time.Second)
	for len(store.queue) != 1 && time.Now().Before(deadline) { time.Sleep(5 * time.Millisecond) }
	if len(store.queue) != 1 { t.Fatal("second operation did not occupy the bounded queue") }
	third := request
	third.RequestID = "c05-op-overflow"
	if _, err := store.Commit(context.Background(), third); !errors.Is(err, ErrQueueFull) {
		t.Fatalf("queue overflow must fail closed: %v", err)
	}
	close(release)
	if err := <-firstDone; err != nil { t.Fatal(err) }
	if err := <-secondDone; err != nil { t.Fatal(err) }
	if err := store.Close(context.Background()); err != nil { t.Fatal(err) }
}

func TestCrashHelper(t *testing.T) {
	if os.Getenv("PRIVATTICE_STORAGE_CRASH_HELPER") != "1" { return }
	root := os.Getenv("PRIVATTICE_STORAGE_CRASH_ROOT")
	point := os.Getenv("PRIVATTICE_STORAGE_CRASH_POINT")
	store, err := openFileStore(root, 2, func(current string) error {
		if current == point { os.Exit(77) }
		return nil
	})
	if err != nil { os.Exit(78) }
	_, _ = store.Commit(context.Background(), fixtureCommitRequest(t))
	os.Exit(79)
}


func TestUncertainCommitIsResolvedByIdempotentRetry(t *testing.T) {
	root := filepath.Join(t.TempDir(), "data")
	store, err := openFileStore(root, 2, func(point string) error {
		if point == "after_manifest_publish" { return errors.New("simulated directory sync failure") }
		return nil
	})
	if err != nil { t.Fatal(err) }
	request := fixtureCommitRequest(t)
	if _, err := store.Commit(context.Background(), request); !errors.Is(err, ErrCommitUncertain) {
		t.Fatalf("expected uncertain commit outcome, got %v", err)
	}
	if err := store.Close(context.Background()); err != nil { t.Fatal(err) }
	recovered, err := OpenFileStore(root)
	if err != nil { t.Fatal(err) }
	defer recovered.Close(context.Background())
	replayed, err := recovered.Commit(context.Background(), request)
	if err != nil { t.Fatal(err) }
	if !replayed.Replayed || replayed.Revision != 1 {
		t.Fatalf("retry did not resolve the uncertain outcome: %#v", replayed)
	}
}

func TestRecoveryAfterAbruptProcessInterruption(t *testing.T) {
	for _, point := range []string{"after_object_publish", "before_manifest_rename", "after_manifest_publish"} {
		t.Run(point, func(t *testing.T) {
			root := filepath.Join(t.TempDir(), "data")
			command := exec.Command(os.Args[0], "-test.run=^TestCrashHelper$")
			command.Env = append(os.Environ(),
				"PRIVATTICE_STORAGE_CRASH_HELPER=1",
				"PRIVATTICE_STORAGE_CRASH_ROOT="+root,
				"PRIVATTICE_STORAGE_CRASH_POINT="+point,
			)
			err := command.Run()
			exit, ok := err.(*exec.ExitError)
			if !ok || exit.ExitCode() != 77 { t.Fatalf("crash helper exit = %v, want 77", err) }
			store, err := OpenFileStore(root)
			if err != nil { t.Fatal(err) }
			request := fixtureCommitRequest(t)
			loaded, loadErr := store.Load(context.Background(), request.Snapshot.TenantID, request.Snapshot.SnapshotID)
			if point != "after_manifest_publish" {
				if !errors.Is(loadErr, ErrNotFound) { t.Fatalf("unpublished object became visible: %v", loadErr) }
				if _, err := store.Commit(context.Background(), request); err != nil { t.Fatalf("retry after orphan cleanup: %v", err) }
			} else {
				if loadErr != nil || loaded.Snapshot.SnapshotID != request.Snapshot.SnapshotID {
					t.Fatalf("published manifest did not recover atomically: %#v %v", loaded, loadErr)
				}
				replayed, err := store.Commit(context.Background(), request)
				if err != nil || !replayed.Replayed { t.Fatalf("replay after published manifest: %#v %v", replayed, err) }
			}
			if err := store.Close(context.Background()); err != nil { t.Fatal(err) }
		})
	}
}


func TestStoragePathsRejectSymlinksAndKeepPrivatePermissions(t *testing.T) {
	t.Run("lock symlink", func(t *testing.T) {
		root := filepath.Join(t.TempDir(), "data")
		if err := os.MkdirAll(root, 0700); err != nil { t.Fatal(err) }
		target := filepath.Join(t.TempDir(), "outside-lock")
		if err := os.WriteFile(target, []byte("outside"), 0600); err != nil { t.Fatal(err) }
		if err := os.Symlink(target, filepath.Join(root, "LOCK")); err != nil { t.Fatal(err) }
		if _, err := OpenFileStore(root); !errors.Is(err, ErrCorrupt) { t.Fatalf("symlinked lock was accepted: %v", err) }
	})
	t.Run("object symlink", func(t *testing.T) {
		root := filepath.Join(t.TempDir(), "data")
		store, err := OpenFileStore(root)
		if err != nil { t.Fatal(err) }
		request := fixtureCommitRequest(t)
		if _, err := store.Commit(context.Background(), request); err != nil { t.Fatal(err) }
		digest := store.state.Snapshots[0].SHA256
		if err := store.Close(context.Background()); err != nil { t.Fatal(err) }
		object := filepath.Join(root, "objects", digest+".json")
		if err := os.Remove(object); err != nil { t.Fatal(err) }
		target := filepath.Join(t.TempDir(), "outside-object")
		if err := os.WriteFile(target, []byte("not the snapshot"), 0600); err != nil { t.Fatal(err) }
		if err := os.Symlink(target, object); err != nil { t.Fatal(err) }
		if _, err := OpenFileStore(root); !errors.Is(err, ErrCorrupt) { t.Fatalf("symlinked object was accepted: %v", err) }
	})
	t.Run("private permissions", func(t *testing.T) {
		root := filepath.Join(t.TempDir(), "data")
		store, err := OpenFileStore(root)
		if err != nil { t.Fatal(err) }
		request := fixtureCommitRequest(t)
		if _, err := store.Commit(context.Background(), request); err != nil { t.Fatal(err) }
		digest := store.state.Snapshots[0].SHA256
		if err := store.Close(context.Background()); err != nil { t.Fatal(err) }
		for _, path := range []string{root, filepath.Join(root, "objects"), filepath.Join(root, "staging")} {
			info, err := os.Stat(path)
			if err != nil { t.Fatal(err) }
			if info.Mode().Perm() != 0700 { t.Fatalf("%s permissions=%o, want 0700", path, info.Mode().Perm()) }
		}
		for _, path := range []string{filepath.Join(root, "LOCK"), filepath.Join(root, "manifest.json"), filepath.Join(root, "objects", digest+".json")} {
			info, err := os.Stat(path)
			if err != nil { t.Fatal(err) }
			if info.Mode().Perm() != 0600 { t.Fatalf("%s permissions=%o, want 0600", path, info.Mode().Perm()) }
		}
	})
}

func TestCorruptManifestAndObjectsFailClosed(t *testing.T) {
	t.Run("manifest", func(t *testing.T) {
		root := filepath.Join(t.TempDir(), "data")
		store, err := OpenFileStore(root)
		if err != nil { t.Fatal(err) }
		request := fixtureCommitRequest(t)
		if _, err := store.Commit(context.Background(), request); err != nil { t.Fatal(err) }
		if err := store.Close(context.Background()); err != nil { t.Fatal(err) }
		path := filepath.Join(root, "manifest.json")
		if err := os.WriteFile(path, []byte("{}\n"), 0600); err != nil { t.Fatal(err) }
		if _, err := OpenFileStore(root); !errors.Is(err, ErrCorrupt) { t.Fatalf("corrupt manifest was accepted: %v", err) }
	})

	t.Run("missing object", func(t *testing.T) {
		root := filepath.Join(t.TempDir(), "data")
		store, err := OpenFileStore(root)
		if err != nil { t.Fatal(err) }
		request := fixtureCommitRequest(t)
		if _, err := store.Commit(context.Background(), request); err != nil { t.Fatal(err) }
		digest := store.state.Snapshots[0].SHA256
		if err := store.Close(context.Background()); err != nil { t.Fatal(err) }
		if err := os.Remove(filepath.Join(root, "objects", digest+".json")); err != nil { t.Fatal(err) }
		if _, err := OpenFileStore(root); !errors.Is(err, ErrCorrupt) { t.Fatalf("missing referenced object was accepted: %v", err) }
	})
	t.Run("object", func(t *testing.T) {
		root := filepath.Join(t.TempDir(), "data")
		store, err := OpenFileStore(root)
		if err != nil { t.Fatal(err) }
		request := fixtureCommitRequest(t)
		if _, err := store.Commit(context.Background(), request); err != nil { t.Fatal(err) }
		digest := store.state.Snapshots[0].SHA256
		if err := store.Close(context.Background()); err != nil { t.Fatal(err) }
		if err := os.WriteFile(filepath.Join(root, "objects", digest+".json"), []byte("{}"), 0600); err != nil { t.Fatal(err) }
		if _, err := OpenFileStore(root); !errors.Is(err, ErrCorrupt) { t.Fatalf("corrupt object was accepted: %v", err) }
	})
}

// An existing insecure root must not be silently repaired or accepted.
func TestExistingPublicStorageRootFailsClosed(t *testing.T) {
	root := filepath.Join(t.TempDir(), "public-store")
	if err := os.Mkdir(root, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(root, 0755); err != nil {
		t.Fatal(err)
	}
	if store, err := OpenFileStore(root); !errors.Is(err, ErrCorrupt) {
		if store != nil {
			_ = store.Close(context.Background())
		}
		t.Fatalf("public storage root must be rejected: %v", err)
	}
	info, err := os.Stat(root)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0755 {
		t.Fatal("existing root permissions were silently changed")
	}
	if _, err := os.Stat(filepath.Join(root, "manifest.json")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("rejected root must not publish a manifest: %v", err)
	}
}

func TestCloneManifestPreservesCanonicalBytesAndIsolation(t *testing.T) {
	for _, original := range []manifestPayload{
		emptyManifest(),
		{SchemaVersion: SchemaVersion},
		{SchemaVersion: SchemaVersion, Snapshots: []snapshotRecord{{SnapshotID: "snapshot:one"}}, Operations: []operationRecord{{OperationID: "op-one"}}},
	} {
		before, err := encodeManifest(original)
		if err != nil { t.Fatal(err) }
		cloned := cloneManifest(original)
		after, err := encodeManifest(cloned)
		if err != nil { t.Fatal(err) }
		if !bytes.Equal(before, after) {
			t.Fatalf("clone changed canonical manifest: before=%s after=%s", before, after)
		}
		if len(cloned.Snapshots) != 0 {
			cloned.Snapshots[0].SnapshotID = "snapshot:changed"
			cloned.Operations[0].OperationID = "op-changed"
			if original.Snapshots[0].SnapshotID != "snapshot:one" || original.Operations[0].OperationID != "op-one" {
				t.Fatal("manifest clone aliases mutable records")
			}
		}
	}
}

func TestRetryAfterObjectPublishFailureWithoutRestart(t *testing.T) {
	root := filepath.Join(t.TempDir(), "data")
	failed := false
	store, err := openFileStore(root, 2, func(point string) error {
		if point == "after_object_publish" && !failed {
			failed = true
			return syscall.ENOSPC
		}
		return nil
	})
	if err != nil { t.Fatal(err) }
	defer store.Close(context.Background())
	request := fixtureCommitRequest(t)
	if _, err := store.Commit(context.Background(), request); !errors.Is(err, syscall.ENOSPC) {
		t.Fatalf("expected interrupted publication: %v", err)
	}
	if _, err := store.Load(context.Background(), request.Snapshot.TenantID, request.Snapshot.SnapshotID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("unpublished object became authoritative: %v", err)
	}
	result, err := store.Commit(context.Background(), request)
	if err != nil || !result.Persisted || result.Replayed || result.Revision != 1 {
		t.Fatalf("retry must publish exactly one revision: %#v %v", result, err)
	}
}

func TestRetryAfterUncertainManifestPublishWithoutRestart(t *testing.T) {
	root := filepath.Join(t.TempDir(), "data")
	failed := false
	store, err := openFileStore(root, 2, func(point string) error {
		if point == "after_manifest_publish" && !failed {
			failed = true
			return syscall.ENOSPC
		}
		return nil
	})
	if err != nil { t.Fatal(err) }
	defer store.Close(context.Background())
	request := fixtureCommitRequest(t)
	if _, err := store.Commit(context.Background(), request); !errors.Is(err, ErrCommitUncertain) {
		t.Fatalf("expected uncertain publication: %v", err)
	}
	result, err := store.Commit(context.Background(), request)
	if err != nil || !result.Persisted || !result.Replayed || result.Revision != 1 {
		t.Fatalf("retry must acknowledge the original revision: %#v %v", result, err)
	}
}
