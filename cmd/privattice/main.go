package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"mime"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/Parsa-Emami/Privattice/internal/contracts"
)

var version = "0.0.1-dev"

type engineMeta struct {
	SchemaVersion int      `json:"schemaVersion"`
	APIVersion    string   `json:"apiVersion"`
	Service       string   `json:"service"`
	Status        string   `json:"status"`
	Version       string   `json:"version"`
	Capabilities  []string `json:"capabilities"`
	DomainReady   bool     `json:"domainReady"`
}

func loopbackAddress(host string) bool {
	ip := net.ParseIP(strings.Trim(host, "[]"))
	return ip != nil && ip.IsLoopback()
}

func requestHostIsLoopback(hostHeader string) bool {
	host := hostHeader
	if parsed, _, err := net.SplitHostPort(hostHeader); err == nil {
		host = parsed
	} else if strings.HasPrefix(hostHeader, "[") && strings.HasSuffix(hostHeader, "]") {
		host = strings.Trim(hostHeader, "[]")
	}
	return loopbackAddress(host)
}

func metadata() engineMeta {
	return engineMeta{
		SchemaVersion: 1,
		APIVersion:    "v1",
		Service:       "privattice-engine",
		Status:        "ready",
		Version:       version,
		Capabilities:  []string{"health", "contract-validation"},
		DomainReady:   false,
	}
}

func writeJSON(w http.ResponseWriter, status int, body any, head bool) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	if head {
		return
	}
	_ = json.NewEncoder(w).Encode(body)
}

func contractValidationHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "POST")
		writeJSON(w, http.StatusMethodNotAllowed, contracts.FailureResponse(nil, "METHOD_NOT_ALLOWED", "", "Only POST is supported for contract validation.", false), r.Method == http.MethodHead)
		return
	}
	mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || mediaType != "application/json" {
		writeJSON(w, http.StatusUnsupportedMediaType, contracts.FailureResponse(nil, "CONTENT_TYPE_UNSUPPORTED", "", "Content-Type must be application/json.", false), false)
		return
	}
	response, status := contracts.Process(r.Context(), r.Body)
	writeJSON(w, status, response, false)
}

func engineHandler() http.Handler {
	mux := http.NewServeMux()
	metaHandler := func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method_not_allowed"}, r.Method == http.MethodHead)
			return
		}
		writeJSON(w, http.StatusOK, metadata(), r.Method == http.MethodHead)
	}
	mux.HandleFunc("/healthz", metaHandler)
	mux.HandleFunc("/readyz", metaHandler)
	mux.HandleFunc("/api/v1/meta", metaHandler)
	mux.HandleFunc("/api/v1/contracts/validate", contractValidationHandler)

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !requestHostIsLoopback(r.Host) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "invalid_host"}, r.Method == http.MethodHead)
			return
		}
		mux.ServeHTTP(w, r)
	})
}

func run(host string, port int) error {
	if !loopbackAddress(host) {
		return errors.New("bind address must be a numeric loopback address")
	}
	if port < 1 || port > 65535 {
		return errors.New("port must be between 1 and 65535")
	}
	address := net.JoinHostPort(strings.Trim(host, "[]"), strconv.Itoa(port))
	listener, err := net.Listen("tcp", address)
	if err != nil {
		return fmt.Errorf("listen on %s: %w", address, err)
	}

	server := &http.Server{
		Handler:           engineHandler(),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      10 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    16 * 1024,
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	shutdownDone := make(chan struct{})
	go func() {
		defer close(shutdownDone)
		<-ctx.Done()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := server.Shutdown(shutdownCtx); err != nil {
			log.Printf("graceful shutdown failed: %v", err)
		}
	}()
	log.Printf("privattice-engine listening on %s", listener.Addr().String())
	err = server.Serve(listener)
	if errors.Is(err, http.ErrServerClosed) {
		<-shutdownDone
		return nil
	}
	return err
}

func main() {
	host := flag.String("host", "127.0.0.1", "numeric loopback bind address")
	port := flag.Int("port", 4304, "loopback TCP port")
	showVersion := flag.Bool("version", false, "print engine version")
	flag.Parse()
	if *showVersion {
		fmt.Println("Privattice Engine " + version)
		return
	}
	if err := run(*host, *port); err != nil {
		log.Printf("engine startup failed: %v", err)
		os.Exit(1)
	}
}
