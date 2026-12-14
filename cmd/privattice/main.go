package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
 "io"
	"mime"
	"net"
	"net/http"
	"os"
	"os/signal"
 "path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/Parsa-Emami/Privattice/internal/contracts"
	"github.com/Parsa-Emami/Privattice/internal/importer"
 privateapi "github.com/Parsa-Emami/Privattice/internal/http"
	"github.com/Parsa-Emami/Privattice/internal/inventory"
	"github.com/Parsa-Emami/Privattice/internal/graph"
	"github.com/Parsa-Emami/Privattice/internal/storage"
 "github.com/Parsa-Emami/Privattice/internal/retention"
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
	StorageReady  bool     `json:"storageReady"`
 PrivateProfile bool `json:"privateProfile,omitempty"`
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

func metadata(storageReady bool) engineMeta {
	capabilities := []string{"health", "contract-validation"}
	if storageReady {
		capabilities = append(capabilities, "snapshot-storage")
	}
	return engineMeta{
		SchemaVersion: 1,
		APIVersion:    "v1",
		Service:       "privattice-engine",
		Status:        "ready",
		Version:       version,
		Capabilities:  capabilities,
		DomainReady:   false,
		StorageReady:  storageReady,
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
 if origin:=r.Header.Get("Origin");origin!=""&&origin!="http://"+r.Host{writeJSON(w,403,contracts.FailureResponse(nil,"ORIGIN_FORBIDDEN","","Only same-origin local validation is supported.",false),r.Method==http.MethodHead);return}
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
	response, status := importer.Process(r.Context(), r.Body)
 if response.Result!=nil&&!privateapi.Allowed(r.Context(),response.Result.TenantID){writeJSON(w,403,contracts.FailureResponse(nil,"PRIVATE_TENANT_FORBIDDEN","","Tenant is outside the owner scope.",false),false);return}
	writeJSON(w, status, response, false)
}


type snapshotCommitResponse struct {
	SchemaVersion int                       `json:"schema_version"`
	APIVersion    string                    `json:"api_version"`
	RequestID     *string                   `json:"request_id"`
	Status        string                    `json:"status"`
	Result        *storage.CommitResult     `json:"result"`
	Errors        []contracts.ValidationError `json:"errors"`
}

func commitFailure(code, message string, retryable bool) snapshotCommitResponse {
	return snapshotCommitResponse{
		SchemaVersion: 1, APIVersion: "v1", Status: "rejected",
		Result: nil,
		Errors: []contracts.ValidationError{{Code: code, Path: "", Message: message, Retryable: retryable}},
	}
}

func snapshotCommitHandler(store storage.Store, slots chan struct{}) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
 if origin:=r.Header.Get("Origin");origin!=""&&origin!="http://"+r.Host{writeJSON(w,403,commitFailure("ORIGIN_FORBIDDEN","Only same-origin local commits are supported.",false),r.Method==http.MethodHead);return}
		if r.Method != http.MethodPost {
			w.Header().Set("Allow", "POST")
			writeJSON(w, http.StatusMethodNotAllowed, commitFailure("METHOD_NOT_ALLOWED", "Only POST is supported for snapshot commits.", false), r.Method == http.MethodHead)
			return
		}
		mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
		if err != nil || mediaType != "application/json" {
			writeJSON(w, http.StatusUnsupportedMediaType, commitFailure("CONTENT_TYPE_UNSUPPORTED", "Content-Type must be application/json.", false), false)
			return
		}
		if store == nil || store.Health() != nil {
			writeJSON(w, http.StatusServiceUnavailable, commitFailure("STORAGE_NOT_READY", "Authoritative local storage is not ready.", true), false)
			return
		}
		select {
		case slots <- struct{}{}:
			defer func() { <-slots }()
		default:
			writeJSON(w, http.StatusTooManyRequests, commitFailure("STORAGE_QUEUE_FULL", "The bounded storage request limit is full; retry with the same request_id.", true), false)
			return
		}
		request, err := storage.DecodeCommitRequestContext(r.Context(), r.Body)
		if err != nil {
			if errors.Is(err,context.Canceled) || errors.Is(err,context.DeadlineExceeded) {
				code:="REQUEST_CANCELLED";if errors.Is(err,context.DeadlineExceeded){code="REQUEST_DEADLINE_EXCEEDED"}
				writeJSON(w,http.StatusRequestTimeout,commitFailure(code,"Inventory parsing interrupted.",true),false);return
			}
			var decode *storage.DecodeError
			if errors.As(err, &decode) {
				status := http.StatusBadRequest
				if decode.Code == "REQUEST_TOO_LARGE" { status = http.StatusRequestEntityTooLarge }
				retry := decode.Code=="REQUEST_CANCELLED" || decode.Code=="REQUEST_DEADLINE_EXCEEDED"
				if retry { status=http.StatusRequestTimeout }
				writeJSON(w, status, commitFailure(decode.Code, decode.Message, retry), false)
				return
			}
			writeJSON(w, http.StatusBadRequest, commitFailure("INVALID_JSON", "Request body is invalid.", false), false)
			return
		}
		if !privateapi.Allowed(r.Context(),request.Snapshot.TenantID){writeJSON(w,403,commitFailure("PRIVATE_TENANT_FORBIDDEN","Tenant is outside the owner scope.",false),false);return}
		result, err := inventory.CommitRevision(r.Context(), store, request)
		if err != nil {
			var validation *storage.ValidationFailureError
			if errors.As(err, &validation) {
				writeJSON(w, http.StatusUnprocessableEntity, snapshotCommitResponse{
					SchemaVersion: 1, APIVersion: "v1", Status: "rejected",
					Result: nil, Errors: validation.Issues,
				}, false)
				return
			}
			var pending *storage.CommitPendingError
			switch {
			case errors.Is(err, context.Canceled), errors.Is(err, context.DeadlineExceeded):
				code := "REQUEST_CANCELLED"; if errors.Is(err, context.DeadlineExceeded) { code = "REQUEST_DEADLINE_EXCEEDED" }
				writeJSON(w, http.StatusRequestTimeout, commitFailure(code, "Commit cancelled before completion; retry the identical operation if needed.", true), false)
			case errors.Is(err, storage.ErrQueueFull):
				writeJSON(w, http.StatusTooManyRequests, commitFailure("STORAGE_QUEUE_FULL", "The bounded storage writer is busy; retry with the same request_id.", true), false)
			case errors.Is(err, storage.ErrOperationConflict):
				writeJSON(w, http.StatusConflict, commitFailure("OPERATION_ID_CONFLICT", "request_id was already used for different snapshot bytes.", false), false)
			case errors.Is(err, retention.ErrExpired):
 writeJSON(w,http.StatusConflict,commitFailure("SNAPSHOT_EXPIRED","Expired snapshot or operation identifiers cannot be reused.",false),false)
 return
 case errors.Is(err, storage.ErrSnapshotConflict):
				writeJSON(w, http.StatusConflict, commitFailure("SNAPSHOT_ID_CONFLICT", "snapshot_id is immutable and already contains different bytes.", false), false)
			case errors.Is(err, storage.ErrCommitUncertain), errors.Is(err, inventory.ErrInvalidCommitReceipt):
				writeJSON(w, http.StatusServiceUnavailable, commitFailure("STORAGE_COMMIT_UNCERTAIN", "Commit durability is uncertain; retry the identical request with the same request_id.", true), false)
			case errors.As(err, &pending):
				response := commitFailure("STORAGE_COMMIT_PENDING", "The writer accepted the operation; retry the identical request with the same request_id.", true)
				response.Status = "pending"
				response.RequestID = &pending.OperationID
				writeJSON(w, http.StatusAccepted, response, false)
			case errors.Is(err, storage.ErrSnapshotTooLarge):
				writeJSON(w, http.StatusRequestEntityTooLarge, commitFailure("SNAPSHOT_TOO_LARGE", "Canonical snapshot bytes exceed the 15 MiB storage object limit.", false), false)
			case storage.IsNoSpace(err):
				writeJSON(w, http.StatusInsufficientStorage, commitFailure("STORAGE_NO_SPACE", "The local filesystem reported insufficient space; free space and retry the same request_id.", true), false)
			case errors.Is(err, storage.ErrCapacity):
				writeJSON(w, http.StatusInsufficientStorage, commitFailure("STORAGE_CAPACITY_REACHED", "The bounded local storage capacity has been reached.", false), false)
			case errors.Is(err, retention.ErrPending), errors.Is(err, storage.ErrClosed), errors.Is(err, storage.ErrCorrupt):
				writeJSON(w, http.StatusServiceUnavailable, commitFailure("STORAGE_UNAVAILABLE", "Authoritative storage is unavailable or failed integrity verification.", true), false)
			default:
				writeJSON(w, http.StatusInternalServerError, commitFailure("STORAGE_WRITE_FAILED", "The snapshot could not be committed.", true), false)
			}
			return
		}
		requestID := request.RequestID
		status := "committed"
		if result.Replayed { status = "replayed" }
		writeJSON(w, http.StatusOK, snapshotCommitResponse{
			SchemaVersion: 1, APIVersion: "v1", RequestID: &requestID,
			Status: status, Result: &result, Errors: []contracts.ValidationError{},
		}, false)
	}
}

func engineHandler() http.Handler {
	return engineHandlerWithStore(nil)
}

func engineHandlerWithStore(store storage.Store) http.Handler {return engineHandlerWithGate(store,nil)}
func engineHandlerWithGate(store storage.Store,gate *privateapi.Gate) http.Handler {
 rawStore:=store
 store=gate.Scope(store)
 storageReady:=func()bool{
  if rawStore==nil||rawStore.Health()!=nil{return false}
  if probe,ok:=rawStore.(interface{Readiness()error});ok{return probe.Readiness()==nil}
  return false
 }
 mux := http.NewServeMux()
	metaHandler := func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method_not_allowed"}, r.Method == http.MethodHead)
			return
		}
		meta:=metadata(storageReady());meta.PrivateProfile=gate!=nil
  status:=http.StatusOK
  if r.URL.Path=="/readyz"&&(!meta.StorageReady||!gate.IdentityReady()){status=http.StatusServiceUnavailable;meta.Status="not_ready"}
  writeJSON(w,status,meta,r.Method==http.MethodHead)
	}
	mux.HandleFunc("/healthz", metaHandler)
	mux.HandleFunc("/readyz", metaHandler)
 mux.HandleFunc("/api/v1/meta", metaHandler)
 mux.HandleFunc("/api/v1/diagnostics",func(w http.ResponseWriter,r *http.Request){
  if r.Method!=http.MethodGet&&r.Method!=http.MethodHead{w.Header().Set("Allow","GET, HEAD");writeJSON(w,405,map[string]string{"error":"METHOD_NOT_ALLOWED"},false);return}
  storageOK,identityOK:=storageReady(),gate.IdentityReady()
  status:=200;if !storageOK||!identityOK{status=503}
  writeJSON(w,status,map[string]any{"schema_version":1,"engine":"ready","storage_ready":storageOK,"identity_ready":identityOK,"providers":"not_required","domain_ready":false},r.Method==http.MethodHead)
 })
	mux.HandleFunc("/api/v1/contracts/validate", contractValidationHandler)
	storageRequestSlots := make(chan struct{}, storage.DefaultQueueCapacity+1)
	mux.HandleFunc("/api/v1/snapshots", snapshotCommitHandler(store, storageRequestSlots))
	graphSlots:=make(chan struct{},1)
	tickets:=graph.NewTickets()
	mux.HandleFunc("/api/v1/graph/projection", projectionHandler(store,graphSlots,tickets))
	mux.HandleFunc("/api/v1/graph/rebuild", rebuildHandler(store,graphSlots,tickets))
	mux.HandleFunc("/api/v1/graph/paths", pathsHandler(store,graphSlots))
	mux.HandleFunc("/api/v1/inventory/resolve", resolutionHandler(store,graphSlots))
	mux.HandleFunc("/api/v1/graph/simulate", simulationHandler(store,graphSlots))
	mux.HandleFunc("/api/v1/inventory/diff", diffHandler(store,graphSlots))
	mux.HandleFunc("/api/v1/inventory/history", historyHandler(store,graphSlots))
	mux.HandleFunc("/api/v1/export/analysis", reportHandler(store,graphSlots))
 mux.HandleFunc("/api/v1/export/redacted", redactedReportHandler(store,graphSlots))

	protected:=gate.Wrap(mux)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !requestHostIsLoopback(r.Host) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "invalid_host"}, r.Method == http.MethodHead)
			return
		}
		protected.ServeHTTP(w, r)
	})
}

func run(host string, port int) error {
	return runWithStore(host, port, nil)
}

func runWithStore(host string, port int, store storage.Store) error {return runWithGate(host,port,store,nil)}
func runWithGate(host string, port int, store storage.Store,gate *privateapi.Gate) error {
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
		Handler:           engineHandlerWithGate(store,gate),
  ErrorLog: log.New(io.Discard,"",0), // Never log raw HTTP request/panic details.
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
			log.Print("ENGINE_SHUTDOWN_FAILED")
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
	dataDir := flag.String("data-dir", "", "absolute local authoritative storage directory")
	authPath:=flag.String("private-auth-file","","absolute owner credential policy file (local-private only)")
	retentionMode:=flag.String("retention","","offline retention action: plan or apply")
 retentionTenant:=flag.String("retention-tenant","","explicit tenant ID")
 retentionBefore:=flag.String("retention-before","","UTC committed-before timestamp")
 retentionConfirm:=flag.String("retention-confirm","","exact SHA-256 plan confirmation for apply")
 flag.Parse()
	if *showVersion {
		fmt.Println("Privattice Engine " + version)
		return
	}
	if *retentionMode!=""&&(*dataDir==""||(*retentionMode!="plan"&&*retentionMode!="apply")||(*retentionMode=="apply"&&*retentionConfirm=="")||(*retentionMode=="plan"&&*retentionConfirm!="")){log.Print("invalid offline retention arguments");os.Exit(1)}
 if *retentionMode==""&&(*retentionTenant!=""||*retentionBefore!=""||*retentionConfirm!=""){log.Print("retention action required");os.Exit(1)}
 if *retentionMode!=""{q:=retention.Request{TenantID:*retentionTenant,Before:*retentionBefore};info,err:=os.Lstat(*dataDir);if _,invalid:=q.Validate(time.Now());invalid!=nil||!filepath.IsAbs(*dataDir)||err!=nil||!info.IsDir(){log.Print("retention requires an existing absolute data directory and valid tenant/cutoff");os.Exit(1)}}
 root := *dataDir
	if root == "" {
		var err error
		root, err = storage.DefaultDataDir()
		if err != nil {
			log.Print("STORAGE_CONFIGURATION_FAILED")
			os.Exit(1)
		}
	}
	var gate *privateapi.Gate
 if *authPath!=""{
  if *dataDir==""{log.Print("private profile requires an explicit new data directory");os.Exit(1)}
  var err error;gate,err=privateapi.Open(*authPath);if err!=nil{log.Print("private identity unavailable");os.Exit(1)}
 }
 if err:=privateapi.BindRoot(root,gate);err!=nil{log.Print("private profile storage binding failed");os.Exit(1)}
 if *retentionMode!=""&&!gate.AllowsMaintenanceTenant(*retentionTenant){log.Print("retention tenant forbidden");os.Exit(1)}
 store, err := storage.OpenFileStore(root)
	if err != nil {
		log.Print("STORAGE_OPEN_FAILED")
		os.Exit(1)
	}
	defer func() {
		closeContext, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := store.Close(closeContext); err != nil {
			log.Print("STORAGE_SHUTDOWN_FAILED")
		}
	}()
	if err:=privateapi.BindRoot(root,gate);err!=nil{_=store.Close(context.Background());log.Print("private profile storage binding failed");os.Exit(1)}
	if *retentionMode!=""{
 ctx,cancel:=context.WithTimeout(context.Background(),30*time.Second);defer cancel()
 q:=retention.Request{TenantID:*retentionTenant,Before:*retentionBefore}
 var output any;var err error
 if *retentionMode=="plan"{output,err=store.PlanRetention(ctx,q)}else{output,err=store.ApplyRetention(ctx,q,*retentionConfirm)}
 if err!=nil{_=store.Close(context.Background());log.Print("RETENTION_FAILED: reopen and inspect a new plan before retrying");os.Exit(1)}
 if err:=json.NewEncoder(os.Stdout).Encode(output);err!=nil{_=store.Close(context.Background());log.Print("retention output failed");os.Exit(1)}
 return
 }
 if err := runWithGate(*host, *port, store,gate); err != nil {
		log.Print("ENGINE_STARTUP_FAILED")
		os.Exit(1)
	}
}
