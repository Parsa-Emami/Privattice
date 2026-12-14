package main

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"runtime"
	"time"

	"github.com/Parsa-Emami/Privattice/internal/storage"
)

func TestEngineMetadataAdvertisesContractValidation(t *testing.T) {
	for _, path := range []string{"/healthz", "/readyz", "/api/v1/meta"} {
		t.Run(path, func(t *testing.T) {
			request := httptest.NewRequest(http.MethodGet, path, nil)
			request.Host = "127.0.0.1:4304"
			response := httptest.NewRecorder()
			engineHandler().ServeHTTP(response, request)
			want:=http.StatusOK;if path=="/readyz"{want=http.StatusServiceUnavailable}
   if response.Code!=want{t.Fatalf("status = %d, want %d",response.Code,want)}
			var value engineMeta
			if err := json.Unmarshal(response.Body.Bytes(), &value); err != nil {
				t.Fatalf("decode metadata: %v", err)
			}
			if value.SchemaVersion != 1 || value.APIVersion != "v1" || value.Service != "privattice-engine" || value.Status != map[bool]string{true:"not_ready",false:"ready"}[path=="/readyz"] || value.Version != version {
				t.Fatalf("unexpected metadata: %#v", value)
			}
			if value.DomainReady || len(value.Capabilities) != 2 || value.Capabilities[0] != "health" || value.Capabilities[1] != "contract-validation" {
				t.Fatalf("engine must expose only health and contract validation: %#v", value)
			}
			if response.Header().Get("Cache-Control") != "no-store" {
				t.Fatal("health metadata must not be cached")
			}
		})
	}
}

func TestRejectNonLoopbackHost(t *testing.T) {
	for _, host := range []string{"attacker.example", "127.0.0.1.evil", "0.0.0.0:4304"} {
		request := httptest.NewRequest(http.MethodGet, "/readyz", nil)
		request.Host = host
		response := httptest.NewRecorder()
		engineHandler().ServeHTTP(response, request)
		if response.Code != http.StatusForbidden {
			t.Errorf("host %q status = %d, want 403", host, response.Code)
		}
	}
}

func TestOnlyReadMethodsAreAllowed(t *testing.T) {
	request := httptest.NewRequest(http.MethodPost, "/api/v1/meta", nil)
	request.Host = "127.0.0.1:4304"
	response := httptest.NewRecorder()
	engineHandler().ServeHTTP(response, request)
	if response.Code != http.StatusMethodNotAllowed || response.Header().Get("Allow") != "GET, HEAD" {
		t.Fatalf("unexpected method response: status=%d allow=%q", response.Code, response.Header().Get("Allow"))
	}
}

func TestContractValidationRouteRequiresPostAndJSON(t *testing.T) {
	get := httptest.NewRequest(http.MethodGet, "/api/v1/contracts/validate", nil)
	get.Host = "127.0.0.1:4304"
	getResponse := httptest.NewRecorder()
	engineHandler().ServeHTTP(getResponse, get)
	if getResponse.Code != http.StatusMethodNotAllowed || getResponse.Header().Get("Allow") != "POST" {
		t.Fatalf("GET validation route: status=%d allow=%q", getResponse.Code, getResponse.Header().Get("Allow"))
	}

	unsupported := httptest.NewRequest(http.MethodPost, "/api/v1/contracts/validate", strings.NewReader("{}"))
	unsupported.Host = "127.0.0.1:4304"
	unsupported.Header.Set("Content-Type", "text/plain")
	unsupportedResponse := httptest.NewRecorder()
	engineHandler().ServeHTTP(unsupportedResponse, unsupported)
	if unsupportedResponse.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("unsupported content type status=%d, want 415", unsupportedResponse.Code)
	}

	invalid := httptest.NewRequest(http.MethodPost, "/api/v1/contracts/validate", strings.NewReader("{}"))
	invalid.Host = "127.0.0.1:4304"
	invalid.Header.Set("Content-Type", "application/json")
	invalidResponse := httptest.NewRecorder()
	engineHandler().ServeHTTP(invalidResponse, invalid)
	if invalidResponse.Code != http.StatusUnprocessableEntity {
		t.Fatalf("invalid contract status=%d, want 422", invalidResponse.Code)
	}
}


func TestSnapshotStorageMetadataAndCommitRoute(t *testing.T) {
	if runtime.GOOS != "linux" { t.Skip("C05 durable file adapter is Linux-only") }
	store, err := storage.OpenFileStore(filepath.Join(t.TempDir(), "data"))
	if err != nil { t.Fatal(err) }
	defer store.Close(context.Background())
	handler := engineHandlerWithStore(store)

	metaRequest := httptest.NewRequest(http.MethodGet, "/api/v1/meta", nil)
	metaRequest.Host = "127.0.0.1:4304"
	metaResponse := httptest.NewRecorder()
	handler.ServeHTTP(metaResponse, metaRequest)
	var meta engineMeta
	if err := json.Unmarshal(metaResponse.Body.Bytes(), &meta); err != nil { t.Fatal(err) }
	if !meta.StorageReady || meta.DomainReady || len(meta.Capabilities) != 3 || meta.Capabilities[2] != "snapshot-storage" {
		t.Fatalf("storage capability not reflected accurately: %#v", meta)
	}

	fixture, err := os.ReadFile("../../tests/fixtures/privattice/C05/commit-positive.json")
	if err != nil { t.Fatal(err) }
	send := func() *httptest.ResponseRecorder {
		request := httptest.NewRequest(http.MethodPost, "/api/v1/snapshots", strings.NewReader(string(fixture)))
		request.Host = "127.0.0.1:4304"
		request.Header.Set("Content-Type", "application/json")
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		return response
	}
	first := send()
	if first.Code != http.StatusOK { t.Fatalf("commit status=%d body=%s", first.Code, first.Body.String()) }
	var committed snapshotCommitResponse
	if err := json.Unmarshal(first.Body.Bytes(), &committed); err != nil { t.Fatal(err) }
	if committed.Status != "committed" || committed.Result == nil || !committed.Result.Persisted || committed.Result.GraphProjectionCreated {
		t.Fatalf("unexpected commit response: %#v", committed)
	}
	replay := send()
	var replayed snapshotCommitResponse
	if err := json.Unmarshal(replay.Body.Bytes(), &replayed); err != nil { t.Fatal(err) }
	if replay.Code != http.StatusOK || replayed.Status != "replayed" || replayed.Result == nil || replayed.Result.Revision != committed.Result.Revision {
		t.Fatalf("idempotent retry changed visible revision: status=%d result=%#v", replay.Code, replayed)
	}
}


func TestSnapshotCommitRouteRejectsInvalidTenantIDsUnknownFieldsAndDuplicates(t *testing.T) {
	if runtime.GOOS != "linux" { t.Skip("C05 durable file adapter is Linux-only") }
	store, err := storage.OpenFileStore(filepath.Join(t.TempDir(), "data"))
	if err != nil { t.Fatal(err) }
	defer store.Close(context.Background())
	handler := engineHandlerWithStore(store)
	fixtures := []struct {
		name string
		status int
		code string
	}{
		{"commit-tenant-mismatch.json", http.StatusUnprocessableEntity, "TENANT_SCOPE_MISMATCH"},
		{"commit-invalid-request-id.json", http.StatusUnprocessableEntity, "REQUEST_ID_INVALID"},
		{"commit-unknown-field.json", http.StatusBadRequest, "UNKNOWN_FIELD"},
	}
	for _, fixture := range fixtures {
		t.Run(fixture.name, func(t *testing.T) {
			raw, err := os.ReadFile("../../tests/fixtures/privattice/C05/" + fixture.name)
			if err != nil { t.Fatal(err) }
			request := httptest.NewRequest(http.MethodPost, "/api/v1/snapshots", strings.NewReader(string(raw)))
			request.Host = "127.0.0.1:4304"
			request.Header.Set("Content-Type", "application/json")
			response := httptest.NewRecorder()
			handler.ServeHTTP(response, request)
			if response.Code != fixture.status { t.Fatalf("status=%d body=%s", response.Code, response.Body.String()) }
			var payload snapshotCommitResponse
			if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil { t.Fatal(err) }
			if payload.Status != "rejected" || len(payload.Errors) == 0 || payload.Errors[0].Code != fixture.code {
				t.Fatalf("unexpected rejection: %#v", payload)
			}
			if fixture.name == "commit-invalid-request-id.json" && payload.RequestID != nil {
				t.Fatal("invalid operation identifier must not be echoed")
			}
		})
	}
	duplicate := `{"schema_version":1,"schema_version":1,"api_version":"v1","request_id":"c05-duplicate","snapshot":{}}`
	request := httptest.NewRequest(http.MethodPost, "/api/v1/snapshots", strings.NewReader(duplicate))
	request.Host = "127.0.0.1:4304"
	request.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusBadRequest { t.Fatalf("duplicate key status=%d", response.Code) }
	var payload snapshotCommitResponse
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil { t.Fatal(err) }
	if len(payload.Errors) != 1 || payload.Errors[0].Code != "DUPLICATE_JSON_KEY" {
		t.Fatalf("duplicate JSON keys were not rejected: %#v", payload)
	}
}


func TestDomainEndpointsAreNotPlaceholderSuccess(t *testing.T) {
	for _, path := range []string{"/api/v1/inventory", "/api/v1/query", "/api/v1/simulate"} {
		request := httptest.NewRequest(http.MethodGet, path, nil)
		request.Host = "127.0.0.1:4304"
		response := httptest.NewRecorder()
		engineHandler().ServeHTTP(response, request)
		if response.Code != http.StatusNotFound {
			t.Errorf("unimplemented domain route %s returned %d, want 404", path, response.Code)
		}
	}
}

func TestOnlyNumericLoopbackAddressesCanBind(t *testing.T) {
	for _, item := range []struct {
		host string
		want bool
	}{{"127.0.0.1", true}, {"::1", true}, {"0.0.0.0", false}, {"192.0.2.10", false}, {"localhost", false}} {
		if got := loopbackAddress(item.host); got != item.want {
			t.Errorf("loopbackAddress(%q) = %v, want %v", item.host, got, item.want)
		}
	}
}

func TestOccupiedPortFailsClosed(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	port := listener.Addr().(*net.TCPAddr).Port
	if err := run("127.0.0.1", port); err == nil {
		t.Fatal("expected occupied port to fail")
	}
}

func TestGracefulShutdownClosesTheListener(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	server := &http.Server{Handler: engineHandler()}
	done := make(chan error, 1)
	go func() { done <- server.Serve(listener) }()
	base := "http://" + listener.Addr().String()
	client := &http.Client{Timeout: time.Second}
	response, err := client.Get(base + "/readyz")
	if err != nil {
		t.Fatalf("ready request: %v", err)
	}
	response.Body.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := server.Shutdown(ctx); err != nil {
		t.Fatalf("shutdown: %v", err)
	}
	if err := <-done; err != http.ErrServerClosed {
		t.Fatalf("Serve result = %v, want ErrServerClosed", err)
	}
	if _, err := client.Get(base + "/readyz"); err == nil {
		t.Fatal("listener remained available after shutdown")
	}
}

func TestC29RealStorageReadiness(t *testing.T){
 if runtime.GOOS!="linux"{t.Skip("Linux storage")}
 ctx:=context.Background();root:=filepath.Join(t.TempDir(),"data");store,err:=storage.OpenFileStore(root);if err!=nil{t.Fatal(err)};defer store.Close(ctx)
 h:=engineHandlerWithStore(store)
 check:=func(path string,want int){r:=httptest.NewRequest(http.MethodGet,path,nil);r.Host="127.0.0.1:4304";w:=httptest.NewRecorder();h.ServeHTTP(w,r);if w.Code!=want{t.Fatalf("%s: %d want %d",path,w.Code,want)}}
 check("/healthz",200);check("/readyz",200);check("/api/v1/diagnostics",200)
 fixture,err:=os.ReadFile("../../tests/fixtures/privattice/C05/commit-positive.json");if err!=nil{t.Fatal(err)}
 req:=httptest.NewRequest(http.MethodPost,"/api/v1/snapshots",strings.NewReader(string(fixture)));req.Host="127.0.0.1:4304";req.Header.Set("Content-Type","application/json");w:=httptest.NewRecorder();h.ServeHTTP(w,req);if w.Code!=200{t.Fatal(w.Body.String())}
 if err:=os.Rename(filepath.Join(root,"manifest.json"),filepath.Join(root,"manifest.saved"));err!=nil{t.Fatal(err)}
 check("/healthz",200);check("/readyz",503);check("/api/v1/diagnostics",503)
 if err:=os.Rename(filepath.Join(root,"manifest.saved"),filepath.Join(root,"manifest.json"));err!=nil{t.Fatal(err)}
 check("/readyz",200)
 if err:=store.Close(ctx);err!=nil{t.Fatal(err)}
 check("/healthz",200);check("/readyz",503)
}
