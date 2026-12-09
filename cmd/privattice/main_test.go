package main

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestEngineMetadataIsHealthOnly(t *testing.T) {
	for _, path := range []string{"/healthz", "/readyz", "/api/v1/meta"} {
		t.Run(path, func(t *testing.T) {
			request := httptest.NewRequest(http.MethodGet, path, nil)
			request.Host = "127.0.0.1:4304"
			response := httptest.NewRecorder()
			engineHandler().ServeHTTP(response, request)
			if response.Code != http.StatusOK {
				t.Fatalf("status = %d, want 200", response.Code)
			}
			var value engineMeta
			if err := json.Unmarshal(response.Body.Bytes(), &value); err != nil {
				t.Fatalf("decode metadata: %v", err)
			}
			if value.Service != "privattice-engine" || value.Status != "ready" || value.Version != version {
				t.Fatalf("unexpected metadata: %#v", value)
			}
			if value.DomainReady || len(value.Capabilities) != 1 || value.Capabilities[0] != "health" {
				t.Fatalf("engine must expose health only: %#v", value)
			}
		})
	}
}

func TestRejectNonLoopbackHost(t *testing.T) {
	request := httptest.NewRequest(http.MethodGet, "/readyz", nil)
	request.Host = "attacker.example"
	response := httptest.NewRecorder()
	engineHandler().ServeHTTP(response, request)
	if response.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want 403", response.Code)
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

func TestDomainEndpointsAreNotPlaceholderSuccess(t *testing.T) {
	request := httptest.NewRequest(http.MethodGet, "/api/v1/inventory", nil)
	request.Host = "127.0.0.1:4304"
	response := httptest.NewRecorder()
	engineHandler().ServeHTTP(response, request)
	if response.Code != http.StatusNotFound {
		t.Fatalf("unimplemented domain route returned %d, want 404", response.Code)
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
