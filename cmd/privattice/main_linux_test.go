//go:build linux

package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"syscall"
	"testing"

	"github.com/Parsa-Emami/Privattice/internal/storage"
)
type noSpaceStore struct{}
func (noSpaceStore) Commit(context.Context, storage.CommitRequest) (storage.CommitResult, error) { return storage.CommitResult{}, syscall.ENOSPC }
func (noSpaceStore) Load(context.Context, string, string) (storage.StoredSnapshot, error) { return storage.StoredSnapshot{}, storage.ErrNotFound }
func (noSpaceStore) Health() error { return nil }
func (noSpaceStore) Close(context.Context) error { return nil }

func TestSnapshotCommitRouteReportsRetryableFilesystemNoSpace(t *testing.T) {
	if runtime.GOOS != "linux" { t.Skip("C05 ENOSPC mapping is Linux-specific") }
	handler := engineHandlerWithStore(noSpaceStore{})
	fixture, err := os.ReadFile("../../tests/fixtures/privattice/C05/commit-positive.json")
	if err != nil { t.Fatal(err) }
	request := httptest.NewRequest(http.MethodPost, "/api/v1/snapshots", strings.NewReader(string(fixture)))
	request.Host = "127.0.0.1:4304"
	request.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusInsufficientStorage { t.Fatalf("status=%d body=%s", response.Code, response.Body.String()) }
	var payload snapshotCommitResponse
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil { t.Fatal(err) }
	if len(payload.Errors) != 1 || payload.Errors[0].Code != "STORAGE_NO_SPACE" || !payload.Errors[0].Retryable {
		t.Fatalf("filesystem no-space error was not mapped to a retryable response: %#v", payload)
	}
}

