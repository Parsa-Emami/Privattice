package storage

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/Parsa-Emami/Privattice/internal/contracts"
	"github.com/Parsa-Emami/Privattice/internal/importer"
	"github.com/Parsa-Emami/Privattice/internal/inventory"
 "github.com/Parsa-Emami/Privattice/internal/retention"
)

const (
	SchemaVersion       = 1
	APIVersion          = "v1"
	MaxRequestBytes     = int64(16 << 20)
	MaxSnapshotBytes    = int64(15 << 20)
	MaxStoreBytes       = int64(256 << 20)
	MaxSnapshots        = 10000
	MaxOperations       = 10000
	MaxManifestBytes    = int64(8 << 20)
	MaxRecoveryDuration = 30 * time.Second
	DefaultQueueCapacity = 4
	MaxJSONDepth         = 64
)

var (
	ErrStoreLocked       = errors.New("storage root is already locked by another process")
	ErrUnsupportedPlatform = errors.New("durable file storage is currently supported on Linux only")
	ErrQueueFull         = errors.New("storage writer queue is full")
	ErrClosed            = errors.New("storage adapter is closed")
	ErrOperationConflict = errors.New("operation ID was already used with a different snapshot")
	ErrSnapshotConflict  = errors.New("snapshot ID is immutable and already contains different bytes")
	ErrNotFound          = errors.New("snapshot not found in this tenant")
	ErrCorrupt           = errors.New("authoritative storage is corrupt")
	ErrCapacity          = errors.New("authoritative storage capacity limit reached")
	ErrSnapshotTooLarge  = errors.New("snapshot exceeds the storage object size limit")
	ErrCommitUncertain   = errors.New("commit outcome is uncertain; retry with the same operation ID")
	ErrDuplicateJSONKey  = errors.New("duplicate JSON object key")
	ErrJSONDepthExceeded = errors.New("JSON nesting depth exceeded")
)

var (
	operationIDPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$`)
	domainIDPattern    = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$`)
	sha256Pattern      = regexp.MustCompile(`^[a-f0-9]{64}$`)
)

// Compatibility aliases preserve the existing storage API and disk format.
type CommitRequest = inventory.CommitRequest
type CommitResult = inventory.CommitResult
type StoredSnapshot = inventory.StoredSnapshot
type Store = inventory.Repository

type DecodeError struct {
	Code    string
	Message string
}

func (e *DecodeError) Error() string { return e.Message }

type ValidationFailureError struct {
	Issues []contracts.ValidationError
}

func (e *ValidationFailureError) Error() string {
	return "snapshot or commit request failed domain validation"
}

type CommitPendingError struct {
	OperationID string
}

func (e *CommitPendingError) Error() string {
	return "commit remains queued or in progress; retry with the same operation ID"
}

type CommitUncertainError struct {
	OperationID string
	Cause       error
}

func (e *CommitUncertainError) Error() string {
	return fmt.Sprintf("%v: operation %s: %v", ErrCommitUncertain, e.OperationID, e.Cause)
}
func (e *CommitUncertainError) Unwrap() error { return ErrCommitUncertain }

type snapshotRecord struct {
	TenantID       string `json:"tenant_id"`
	SnapshotID     string `json:"snapshot_id"`
	SHA256         string `json:"sha256"`
	Bytes          int64  `json:"bytes"`
	Revision       uint64 `json:"revision"`
	CommittedAt    string `json:"committed_at"`
}

type operationRecord struct {
	TenantID       string `json:"tenant_id"`
	OperationID    string `json:"operation_id"`
	SnapshotID     string `json:"snapshot_id"`
	SnapshotSHA256 string `json:"snapshot_sha256"`
	Revision       uint64 `json:"revision"`
	CommittedAt    string `json:"committed_at"`
}

type manifestPayload struct {
	SchemaVersion int               `json:"schema_version"`
	Revision      uint64            `json:"revision"`
	TotalBytes    int64             `json:"total_bytes"`
	Snapshots     []snapshotRecord  `json:"snapshots"`
	Operations    []operationRecord `json:"operations"`
}

type manifestEnvelope struct {
	Payload json.RawMessage `json:"payload"`
	SHA256  string          `json:"sha256"`
}

type command struct {
	ctx      context.Context
	request  CommitRequest
	bytes    []byte
	digest   string
	result   chan commandResult
}

type commandResult struct {
	value CommitResult
	err   error
}

type faultHook func(string) error

type FileStore struct {
 maintenance sync.RWMutex
 retired map[string]retention.Entry // guarded by mu
 retentionPending bool // guarded by maintenance and mu; reopen required after uncertain publication
	root       string
	objectsDir string
	stageDir   string
	lock       *os.File
	queue      chan command
	done       chan struct{}
	gate       sync.RWMutex
	closed     bool
	mu         sync.RWMutex
	state      manifestPayload // latest atomically renamed manifest
	durableRevision uint64 // latest directory-flushed revision, guarded by mu
	maxStoreBytes int64
	hook       faultHook
	release    sync.Once
	releaseErr error
}

func OpenFileStore(root string) (*FileStore, error) {
	return openFileStore(root, DefaultQueueCapacity, nil)
}

func DefaultDataDir() (string, error) {
	if runtime.GOOS != "linux" {
		return "", ErrUnsupportedPlatform
	}
	if configured := strings.TrimSpace(os.Getenv("PRIVATTICE_DATA_DIR")); configured != "" {
		if !filepath.IsAbs(configured) {
			return "", errors.New("PRIVATTICE_DATA_DIR must be an absolute path")
		}
		return filepath.Clean(configured), nil
	}
	if xdg := strings.TrimSpace(os.Getenv("XDG_DATA_HOME")); xdg != "" {
		if !filepath.IsAbs(xdg) {
			return "", errors.New("XDG_DATA_HOME must be an absolute path")
		}
		return filepath.Join(xdg, "privattice"), nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", fmt.Errorf("resolve user home: %w", err)
	}
	return filepath.Join(home, ".local", "share", "privattice"), nil
}

func DecodeCommitRequest(reader io.Reader) (CommitRequest, error) {
	return DecodeCommitRequestContext(context.Background(), reader)
}

func DecodeCommitRequestContext(ctx context.Context, reader io.Reader) (CommitRequest, error) {
	if ctx==nil {ctx=context.Background()}
	ctx,cancel:=context.WithTimeout(ctx,contracts.MaxValidationDuration);defer cancel()
	if err:=ctx.Err();err!=nil{return CommitRequest{},err}
	if reader == nil {
		return CommitRequest{}, &DecodeError{Code: "INVALID_JSON", Message: "Request body is empty."}
	}
	raw, err := io.ReadAll(io.LimitReader(reader, MaxRequestBytes+1))
	if err != nil {
		return CommitRequest{}, &DecodeError{Code: "INVALID_JSON", Message: "Request body could not be read."}
	}
	if int64(len(raw)) > MaxRequestBytes {
		return CommitRequest{}, &DecodeError{Code: "REQUEST_TOO_LARGE", Message: "Request exceeds the maximum body size."}
	}
	if err := validateUniqueJSONKeys(raw); err != nil {
		switch {
		case errors.Is(err, ErrDuplicateJSONKey):
			return CommitRequest{}, &DecodeError{Code: "DUPLICATE_JSON_KEY", Message: "Request contains a duplicate JSON object key."}
		case errors.Is(err, ErrJSONDepthExceeded):
			return CommitRequest{}, &DecodeError{Code: "JSON_DEPTH_EXCEEDED", Message: "Request JSON nesting exceeds the supported depth."}
		default:
			return CommitRequest{}, &DecodeError{Code: "INVALID_JSON", Message: "Request is not one valid JSON value."}
		}
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	var request CommitRequest
	if err := decoder.Decode(&request); err != nil {
		if strings.Contains(err.Error(), "unknown field") {
			return CommitRequest{}, &DecodeError{Code: "UNKNOWN_FIELD", Message: "Request contains a field outside the v1 storage contract."}
		}
		return CommitRequest{}, &DecodeError{Code: "INVALID_JSON", Message: "Request is not one valid JSON object."}
	}
	var trailing any
	if err := decoder.Decode(&trailing); err != io.EOF {
		return CommitRequest{}, &DecodeError{Code: "INVALID_JSON", Message: "Request must contain exactly one JSON object."}
	}
	if err:=ctx.Err();err!=nil{return CommitRequest{},err}
	if e := importer.CheckJSON(ctx, raw, request); e != nil {
		return CommitRequest{}, &DecodeError{Code: e.Code, Message: e.Message}
	}
	var envelope struct { Snapshot json.RawMessage `json:"snapshot"` }
	if err:=json.Unmarshal(raw,&envelope);err!=nil{return CommitRequest{}, &DecodeError{Code:"INVALID_JSON",Message:"Invalid snapshot envelope."}}
	if int64(len(envelope.Snapshot))>MaxSnapshotBytes{return CommitRequest{}, &DecodeError{Code:"REQUEST_TOO_LARGE",Message:"Raw inventory exceeds the supported size."}}
	if err:=ctx.Err();err!=nil{return CommitRequest{},err}
	return request, nil
}

func ValidateCommitRequest(ctx context.Context, request CommitRequest) []contracts.ValidationError {
	if ctx == nil {
		ctx = context.Background()
	}
	issues := make([]contracts.ValidationError, 0)
	add := func(code, path, message string) {
		issues = append(issues, contracts.ValidationError{Code: code, Path: path, Message: message, Retryable: false})
	}
	if request.SchemaVersion != SchemaVersion {
		add("UNSUPPORTED_SCHEMA_VERSION", "/schema_version", "Only storage request schema_version 1 is supported.")
	}
	if request.APIVersion != APIVersion {
		add("UNSUPPORTED_API_VERSION", "/api_version", "Only API version v1 is supported.")
	}
	if !operationIDPattern.MatchString(request.RequestID) {
		add("REQUEST_ID_INVALID", "/request_id", "request_id must be a non-empty stable ASCII identifier of at most 64 characters.")
	}
	snapshotIssues := contracts.ValidateSnapshot(ctx, request.Snapshot)
	issues = append(issues, snapshotIssues...)
	if len(snapshotIssues) == 0 {
		issues = append(issues, importer.ValidateSource(request.Snapshot)...)
	}
	sort.SliceStable(issues, func(i, j int) bool {
		if issues[i].Path == issues[j].Path {
			return issues[i].Code < issues[j].Code
		}
		return issues[i].Path < issues[j].Path
	})
	if len(issues) > contracts.MaxValidationErrors {
		issues = issues[:contracts.MaxValidationErrors]
		issues[len(issues)-1] = contracts.ValidationError{
			Code: "VALIDATION_ERROR_LIMIT_REACHED", Path: "",
			Message: "Validation stopped after the maximum number of reported errors.", Retryable: false,
		}
	}
	return issues
}

func openFileStore(root string, queueCapacity int, hook faultHook) (*FileStore, error) {
	return openFileStoreWithLimit(root, queueCapacity, hook, MaxStoreBytes)
}

// The private lower limit allows real capacity tests without filling a host disk.
func openFileStoreWithLimit(root string, queueCapacity int, hook faultHook, maxStoreBytes int64) (*FileStore, error) {
	if maxStoreBytes <= 0 || maxStoreBytes > MaxStoreBytes { return nil, ErrCapacity }
	if runtime.GOOS != "linux" {
		return nil, ErrUnsupportedPlatform
	}
	if strings.TrimSpace(root) == "" {
		return nil, errors.New("storage root is required")
	}
	if queueCapacity < 1 || queueCapacity > 32 {
		return nil, errors.New("storage queue capacity must be between 1 and 32")
	}
	absolute, err := filepath.Abs(root)
	if err != nil {
		return nil, fmt.Errorf("resolve storage root: %w", err)
	}
	if err := ensurePrivateDirectoryTree(absolute); err != nil {
		return nil, fmt.Errorf("prepare private storage root: %w", err)
	}
	if err := syncDirectory(filepath.Dir(absolute)); err != nil {
		return nil, fmt.Errorf("sync storage root parent directory: %w", err)
	}
	lock, err := acquireProcessLock(filepath.Join(absolute, "LOCK"))
	if err != nil {
		return nil, err
	}
	objectsDir := filepath.Join(absolute, "objects")
	stageDir := filepath.Join(absolute, "staging")
	for _, directory := range []string{objectsDir, stageDir} {
		if err := ensurePrivateDirectoryTree(directory); err != nil {
			_ = releaseProcessLock(lock)
			return nil, err
		}
	}
	store := &FileStore{
		root: absolute, objectsDir: objectsDir, stageDir: stageDir,
		lock: lock, queue: make(chan command, queueCapacity), done: make(chan struct{}), hook: hook, maxStoreBytes: maxStoreBytes,
	}
	state, err := store.recover()
	if err != nil {
		_ = releaseProcessLock(lock)
		return nil, err
	}
	store.state = state
	store.durableRevision = state.Revision
	go store.run()
	return store, nil
}

func ensurePrivateDirectoryTree(path string) error {
	absolute, err := filepath.Abs(path)
	if err != nil {
		return err
	}
	missing := make([]string, 0)
	current := filepath.Clean(absolute)
	for {
		info, statErr := os.Lstat(current)
		if statErr == nil {
			if info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
				return fmt.Errorf("%w: storage parent is not a real directory: %s", ErrCorrupt, current)
			}
			break
		}
		if !errors.Is(statErr, os.ErrNotExist) {
			return fmt.Errorf("inspect storage directory: %w", statErr)
		}
		missing = append(missing, current)
		parent := filepath.Dir(current)
		if parent == current {
			return errors.New("storage directory path has no existing ancestor")
		}
		current = parent
	}
	for index := len(missing) - 1; index >= 0; index-- {
		directory := missing[index]
		created := false
		if err := os.Mkdir(directory, 0700); err != nil {
			if !errors.Is(err, os.ErrExist) {
				return fmt.Errorf("create private storage directory: %w", err)
			}
		} else {
			created = true
		}
		if created {
			if err := os.Chmod(directory, 0700); err != nil {
				return fmt.Errorf("secure newly created storage directory: %w", err)
			}
			if err := syncDirectory(directory); err != nil {
				return fmt.Errorf("sync newly created storage directory: %w", err)
			}
			if err := syncDirectory(filepath.Dir(directory)); err != nil {
				return fmt.Errorf("sync parent of newly created storage directory: %w", err)
			}
		}
		info, err := os.Lstat(directory)
		if err != nil || info.Mode()&os.ModeSymlink != 0 || !info.IsDir() || info.Mode().Perm() != 0700 {
			return fmt.Errorf("%w: storage directory component is not private: %s", ErrCorrupt, directory)
		}
	}
	if err := ensurePrivateDirectory(absolute); err != nil {
		return err
	}
	if err := syncDirectory(absolute); err != nil {
		return fmt.Errorf("sync private storage directory: %w", err)
	}
	return nil
}

func ensurePrivateDirectory(path string) error {
	info, err := os.Lstat(path)
	if err != nil {
		return fmt.Errorf("inspect storage directory: %w", err)
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.IsDir() || info.Mode().Perm() != 0700 {
		return fmt.Errorf("%w: storage directory must be a real directory with mode 0700: %s", ErrCorrupt, path)
	}
	return nil
}

// Readiness is a bounded operational probe, not a full integrity audit.
// Health stays compatible with commit recovery and idempotent retry.
func (s *FileStore) Readiness() error {
 s.gate.RLock();defer s.gate.RUnlock()
 if s.closed{return ErrClosed}
 s.mu.RLock();revision:=s.durableRevision;pending:=s.retentionPending||s.state.Revision!=revision;s.mu.RUnlock()
 if pending{return ErrCorrupt}
 info,err:=os.Lstat(filepath.Join(s.root,"manifest.json"))
 // A new empty store has no manifest until its first durable commit.
 if errors.Is(err,os.ErrNotExist)&&revision==0{return nil}
 if err!=nil||!info.Mode().IsRegular()||info.Mode().Perm()&0077!=0||info.Size()<1||info.Size()>MaxManifestBytes{return ErrCorrupt}
 return nil
}

func (s *FileStore) Health() error {
	s.gate.RLock()
	defer s.gate.RUnlock()
	if s.closed {
		return ErrClosed
	}
	return nil
}

func (s *FileStore) Commit(ctx context.Context, request CommitRequest) (CommitResult, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return CommitResult{}, err
	}
	if issues := ValidateCommitRequest(ctx, request); len(issues) > 0 {
		return CommitResult{}, &ValidationFailureError{Issues: issues}
	}
	snapshotBytes, err := json.Marshal(request.Snapshot)
	if err != nil {
		return CommitResult{}, fmt.Errorf("encode canonical snapshot: %w", err)
	}
	if int64(len(snapshotBytes)) > MaxSnapshotBytes {
		return CommitResult{}, ErrSnapshotTooLarge
	}
	digestBytes := sha256.Sum256(snapshotBytes)
	digest := hex.EncodeToString(digestBytes[:])
	var snapshotCopy contracts.InventorySnapshot
	if err := json.Unmarshal(snapshotBytes, &snapshotCopy); err != nil {
		return CommitResult{}, fmt.Errorf("copy snapshot: %w", err)
	}
	request.Snapshot = snapshotCopy
	reply := make(chan commandResult, 1)
	entry := command{ctx: ctx, request: request, bytes: snapshotBytes, digest: digest, result: reply}

	s.gate.RLock()
	if s.closed {
		s.gate.RUnlock()
		return CommitResult{}, ErrClosed
	}
	select {
	case s.queue <- entry:
		s.gate.RUnlock()
	default:
		s.gate.RUnlock()
		return CommitResult{}, ErrQueueFull
	}
	select {
	case outcome := <-reply:
		return outcome.value, outcome.err
	case <-ctx.Done():
		return CommitResult{}, &CommitPendingError{OperationID: request.RequestID}
	}
}

func (s *FileStore) run() {
	defer close(s.done)
	for entry := range s.queue {
		if err := entry.ctx.Err(); err != nil {
			entry.result <- commandResult{err: err}
			continue
		}
		value, err := s.apply(entry)
		entry.result <- commandResult{value: value, err: err}
	}
}

func (s *FileStore) apply(entry command) (CommitResult, error) {
 s.maintenance.RLock();defer s.maintenance.RUnlock()
	if err := s.fault("commit.begin"); err != nil {
		return CommitResult{}, err
	}
	request := entry.request
	s.mu.RLock()
	current := cloneManifest(s.state)
 _,expired:=s.retired[retiredKey(request.Snapshot.TenantID,request.Snapshot.SnapshotID)]
 pendingRetention:=s.retentionPending
 durableRevision := s.durableRevision
	s.mu.RUnlock()
	if pendingRetention{return CommitResult{},retention.ErrPending}
 if expired{return CommitResult{},retention.ErrExpired}
 diskState, err := readManifest(filepath.Join(s.root, "manifest.json"))
	if err != nil {
		return CommitResult{}, err
	}
	expectedManifest, err := encodeManifest(current)
	if err != nil {
		return CommitResult{}, err
	}
	actualManifest, err := encodeManifest(diskState)
	if err != nil || !bytes.Equal(expectedManifest, actualManifest) {
		return CommitResult{}, fmt.Errorf("%w: on-disk manifest differs from the last verified state", ErrCorrupt)
	}

	// Resolve a preceding rename whose directory flush was not acknowledged
	// before allowing another transaction or exposing the new revision.
	if current.Revision > durableRevision {
		if err := syncDirectory(s.root); err != nil {
			return CommitResult{}, &CommitUncertainError{OperationID: request.RequestID, Cause: err}
		}
		s.mu.Lock()
		s.durableRevision = current.Revision
		s.mu.Unlock()
	}

	for _, operation := range current.Operations {
		if operation.TenantID == request.Snapshot.TenantID && operation.OperationID == request.RequestID {
			if _,expired:=s.retired[retiredKey(operation.TenantID,operation.SnapshotID)];expired{return CommitResult{},retention.ErrExpired}
 if operation.SnapshotSHA256 != entry.digest {
				return CommitResult{}, ErrOperationConflict
			}
			record := findSnapshot(current, operation.TenantID, operation.SnapshotID)
			if record == nil {
				return CommitResult{}, fmt.Errorf("%w: operation references a missing snapshot", ErrCorrupt)
			}
			if err := verifyObjectBytes(context.Background(), filepath.Join(s.objectsDir, record.SHA256+".json"), record.SHA256, record.Bytes); err != nil {
				return CommitResult{}, err
			}
			// A previous attempt may have renamed the manifest but failed to
			// flush its directory. Never acknowledge a retry before durability.
			if err := syncDirectory(s.root); err != nil {
				return CommitResult{}, &CommitUncertainError{OperationID: request.RequestID, Cause: err}
			}
			return resultFromRecords(operation, *record, true, false), nil
		}
	}
	existingSnapshot := findSnapshot(current, request.Snapshot.TenantID, request.Snapshot.SnapshotID)
	if existingSnapshot != nil && existingSnapshot.SHA256 != entry.digest {
		return CommitResult{}, ErrSnapshotConflict
	}
	if len(current.Operations) >= MaxOperations || (existingSnapshot == nil && len(current.Snapshots) >= MaxSnapshots) {
		return CommitResult{}, ErrCapacity
	}
	if existingSnapshot == nil && current.TotalBytes+int64(len(entry.bytes)) > s.maxStoreBytes {
		return CommitResult{}, ErrCapacity
	}

	objectPath := filepath.Join(s.objectsDir, entry.digest+".json")
	if _, err := os.Lstat(objectPath); err == nil {
		if err := verifyObjectBytes(context.Background(), objectPath, entry.digest, int64(len(entry.bytes))); err != nil {
			return CommitResult{}, err
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return CommitResult{}, err
	} else {
		if existingSnapshot != nil {
			return CommitResult{}, fmt.Errorf("%w: manifest references a missing snapshot object", ErrCorrupt)
		}
		if err := s.fault("snapshot.write"); err != nil {
			return CommitResult{}, err
		}
		stage, err := os.CreateTemp(s.stageDir, ".stage-*")
		if err != nil {
			return CommitResult{}, fmt.Errorf("create staged snapshot: %w", err)
		}
		stageName := stage.Name()
		removeStage := true
		defer func() {
			if removeStage {
				_ = os.Remove(stageName)
			}
		}()
		if err := stage.Chmod(0600); err != nil {
			_ = stage.Close()
			return CommitResult{}, fmt.Errorf("secure staged snapshot: %w", err)
		}
		snapshotSplit := len(entry.bytes) / 2
		if err := writeAll(stage, entry.bytes[:snapshotSplit]); err != nil {
			_ = stage.Close()
			return CommitResult{}, fmt.Errorf("write staged snapshot: %w", err)
		}
		if err := s.fault("snapshot.write.partial"); err != nil {
			_ = stage.Close()
			return CommitResult{}, err
		}
		if err := writeAll(stage, entry.bytes[snapshotSplit:]); err != nil {
			_ = stage.Close()
			return CommitResult{}, fmt.Errorf("write staged snapshot: %w", err)
		}
		if err := s.fault("snapshot.sync"); err != nil {
			_ = stage.Close()
			return CommitResult{}, err
		}
		if err := stage.Sync(); err != nil {
			_ = stage.Close()
			return CommitResult{}, fmt.Errorf("sync staged snapshot: %w", err)
		}
		if err := stage.Close(); err != nil {
			return CommitResult{}, fmt.Errorf("close staged snapshot: %w", err)
		}
		if err := os.Rename(stageName, objectPath); err != nil {
			return CommitResult{}, fmt.Errorf("publish immutable snapshot object: %w", err)
		}
		removeStage = false
		if err := s.fault("after_object_publish"); err != nil {
			return CommitResult{}, err
		}
	}
	// An existing object may be an orphan from an interrupted publication.
	// Flush its directory on both paths before referencing it in a manifest.
	if err := syncDirectory(s.objectsDir); err != nil {
		return CommitResult{}, fmt.Errorf("sync snapshot object directory: %w", err)
	}

	now := time.Now().UTC().Format(time.RFC3339Nano)
	revision := current.Revision + 1
	next := cloneManifest(current)
	if existingSnapshot == nil {
		next.Snapshots = append(next.Snapshots, snapshotRecord{
			TenantID: request.Snapshot.TenantID, SnapshotID: request.Snapshot.SnapshotID,
			SHA256: entry.digest, Bytes: int64(len(entry.bytes)), Revision: revision, CommittedAt: now,
		})
		next.TotalBytes += int64(len(entry.bytes))
	}
	next.Revision = revision
	next.Operations = append(next.Operations, operationRecord{
		TenantID: request.Snapshot.TenantID, OperationID: request.RequestID,
		SnapshotID: request.Snapshot.SnapshotID, SnapshotSHA256: entry.digest,
		Revision: revision, CommittedAt: now,
	})
	sortManifest(&next)
	encoded, err := encodeManifest(next)
	if err != nil {
		return CommitResult{}, err
	}
	if int64(len(encoded)) > MaxManifestBytes {
		return CommitResult{}, ErrCapacity
	}
	if err := s.fault("manifest.write"); err != nil {
		return CommitResult{}, err
	}
	temporary, err := os.CreateTemp(s.root, ".manifest-*")
	if err != nil {
		return CommitResult{}, fmt.Errorf("create staged manifest: %w", err)
	}
	temporaryName := temporary.Name()
	manifestPublished := false
	defer func() {
		if !manifestPublished {
			_ = os.Remove(temporaryName)
		}
	}()
	if err := temporary.Chmod(0600); err != nil {
		_ = temporary.Close()
		return CommitResult{}, fmt.Errorf("secure staged manifest: %w", err)
	}
	manifestSplit := len(encoded) / 2
	if err := writeAll(temporary, encoded[:manifestSplit]); err != nil {
		_ = temporary.Close()
		return CommitResult{}, fmt.Errorf("write staged manifest: %w", err)
	}
	if err := s.fault("manifest.write.partial"); err != nil {
		_ = temporary.Close()
		return CommitResult{}, err
	}
	if err := writeAll(temporary, encoded[manifestSplit:]); err != nil {
		_ = temporary.Close()
		return CommitResult{}, fmt.Errorf("write staged manifest: %w", err)
	}
	if err := s.fault("manifest.sync"); err != nil {
		_ = temporary.Close()
		return CommitResult{}, err
	}
	if err := temporary.Sync(); err != nil {
		_ = temporary.Close()
		return CommitResult{}, fmt.Errorf("sync staged manifest: %w", err)
	}
	if err := temporary.Close(); err != nil {
		return CommitResult{}, fmt.Errorf("close staged manifest: %w", err)
	}
	if err := s.fault("before_manifest_rename"); err != nil {
		return CommitResult{}, err
	}
	if err := os.Rename(temporaryName, filepath.Join(s.root, "manifest.json")); err != nil {
		return CommitResult{}, fmt.Errorf("atomically publish manifest: %w", err)
	}
	manifestPublished = true
	s.mu.Lock()
	s.state = next
	s.mu.Unlock()
	if err := s.fault("after_manifest_publish"); err != nil {
		return CommitResult{}, &CommitUncertainError{OperationID: request.RequestID, Cause: err}
	}
	if err := syncDirectory(s.root); err != nil {
		return CommitResult{}, &CommitUncertainError{OperationID: request.RequestID, Cause: err}
	}
	s.mu.Lock()
	s.durableRevision = next.Revision
	s.mu.Unlock()
	operation := next.Operations[len(next.Operations)-1]
	record := findSnapshot(next, request.Snapshot.TenantID, request.Snapshot.SnapshotID)
	if record == nil {
		return CommitResult{}, fmt.Errorf("%w: committed snapshot missing from manifest", ErrCorrupt)
	}
	return resultFromRecords(operation, *record, false, existingSnapshot == nil), nil
}

func (s *FileStore) Load(ctx context.Context, tenantID, snapshotID string) (StoredSnapshot, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return StoredSnapshot{}, err
	}
	if !domainIDPattern.MatchString(tenantID) || !domainIDPattern.MatchString(snapshotID) {
		return StoredSnapshot{}, ErrNotFound
	}
	s.gate.RLock()
	defer s.gate.RUnlock()
	if s.closed {
		return StoredSnapshot{}, ErrClosed
	}
 s.maintenance.RLock();defer s.maintenance.RUnlock()
	s.mu.RLock()
	if s.retentionPending{s.mu.RUnlock();return StoredSnapshot{},retention.ErrPending}
 record := findSnapshot(s.state, tenantID, snapshotID)
 _,expired:=s.retired[retiredKey(tenantID,snapshotID)]
	if expired||record == nil || record.Revision > s.durableRevision {
		s.mu.RUnlock()
		return StoredSnapshot{}, ErrNotFound
	}
	copyRecord := *record
	operation := operationForSnapshot(s.state, copyRecord)
	s.mu.RUnlock()

	path := filepath.Join(s.objectsDir, copyRecord.SHA256+".json")
	snapshot, err := readAndValidateObject(ctx, path, copyRecord.SHA256, copyRecord.Bytes)
	if err != nil {
		return StoredSnapshot{}, err
	}
	if err := ctx.Err(); err != nil {
		return StoredSnapshot{}, err
	}
	return StoredSnapshot{
		Snapshot: snapshot,
		Commit: CommitResult{
			TenantID: copyRecord.TenantID, SnapshotID: copyRecord.SnapshotID,
			Revision: copyRecord.Revision, SnapshotSHA256: "sha256:" + copyRecord.SHA256,
			Bytes: copyRecord.Bytes, CommittedAt: copyRecord.CommittedAt,
			Persisted: true, GraphProjectionCreated: false, Created: true,
			OperationID: operation,
		},
	}, nil
}

func (s *FileStore) Close(ctx context.Context) error {
	if ctx == nil {
		ctx = context.Background()
	}
	s.gate.Lock()
	if !s.closed {
		s.closed = true
		close(s.queue)
	}
	s.gate.Unlock()
	select {
	case <-s.done:
		s.release.Do(func() { s.releaseErr = releaseProcessLock(s.lock) })
		return s.releaseErr
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (s *FileStore) fault(point string) error {
	if s.hook == nil {
		return nil
	}
	return s.hook(point)
}

func (s *FileStore) recover() (manifestPayload, error) {
	if err := cleanupRegularFiles(s.stageDir, ".stage-"); err != nil {
		return manifestPayload{}, err
	}
	if err := cleanupRegularFiles(s.root, ".manifest-"); err != nil {
		return manifestPayload{}, err
	}
	if err:=cleanupRegularFiles(s.root,".retention-");err!=nil{return manifestPayload{},err}
 recoveryContext, cancel := context.WithTimeout(context.Background(), MaxRecoveryDuration)
	defer cancel()
	state, err := readManifest(filepath.Join(s.root, "manifest.json"))
	if err != nil {
		return manifestPayload{}, err
	}
	retired,err:=readRetired(s.root,state);if err!=nil{return manifestPayload{},err}
 s.retired=retired
 // Flush recovered ledger before deleting any retired object or orphan.
 if err:=syncDirectory(s.root);err!=nil{return manifestPayload{},err}
 referenced := make(map[string]struct{}, len(state.Snapshots))
	for _, record := range state.Snapshots {
		if err := recoveryContext.Err(); err != nil {
			return manifestPayload{}, fmt.Errorf("storage recovery exceeded its %s deadline: %w", MaxRecoveryDuration, err)
		}
		if _,expired:=retired[retiredKey(record.TenantID,record.SnapshotID)];expired{continue}
 filename := record.SHA256 + ".json"
		referenced[filename] = struct{}{}
		path := filepath.Join(s.objectsDir, filename)
		if _, err := readAndValidateObject(recoveryContext, path, record.SHA256, record.Bytes); err != nil {
			return manifestPayload{}, err
		}
	}
	entries, err := os.ReadDir(s.objectsDir)
	if err != nil {
		return manifestPayload{}, fmt.Errorf("read object directory: %w", err)
	}
	removed := false
	for _, entry := range entries {
		info, err := os.Lstat(filepath.Join(s.objectsDir, entry.Name()))
		if err != nil {
			return manifestPayload{}, err
		}
		if info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() {
			return manifestPayload{}, fmt.Errorf("%w: unexpected object entry %s", ErrCorrupt, entry.Name())
		}
		if !sha256Pattern.MatchString(strings.TrimSuffix(entry.Name(), ".json")) || !strings.HasSuffix(entry.Name(), ".json") {
			return manifestPayload{}, fmt.Errorf("%w: invalid object filename %s", ErrCorrupt, entry.Name())
		}
		if _, ok := referenced[entry.Name()]; !ok {
			if err := os.Remove(filepath.Join(s.objectsDir, entry.Name())); err != nil {
				return manifestPayload{}, fmt.Errorf("remove orphan object: %w", err)
			}
			removed = true
		}
	}
	if removed {
		if err := syncDirectory(s.objectsDir); err != nil {
			return manifestPayload{}, fmt.Errorf("sync recovered object directory: %w", err)
		}
	}
	// Recovery establishes durability before publishing any recovered state.
	if err := syncDirectory(s.root); err != nil { return manifestPayload{}, fmt.Errorf("sync recovered manifest directory: %w", err) }
	return state, nil
}

func readManifest(path string) (manifestPayload, error) {
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return emptyManifest(), nil
	}
	if err != nil {
		return manifestPayload{}, err
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 || info.Size() > MaxManifestBytes {
		return manifestPayload{}, fmt.Errorf("%w: invalid manifest file", ErrCorrupt)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return manifestPayload{}, err
	}
	var envelope manifestEnvelope
	if err := decodeStrict(raw, &envelope); err != nil {
		return manifestPayload{}, fmt.Errorf("%w: malformed manifest envelope", ErrCorrupt)
	}
	digest := sha256.Sum256(envelope.Payload)
	if envelope.SHA256 != "sha256:"+hex.EncodeToString(digest[:]) {
		return manifestPayload{}, fmt.Errorf("%w: manifest checksum mismatch", ErrCorrupt)
	}
	var state manifestPayload
	if err := decodeStrict(envelope.Payload, &state); err != nil {
		return manifestPayload{}, fmt.Errorf("%w: malformed manifest payload", ErrCorrupt)
	}
	canonicalPayload, err := json.Marshal(state)
	if err != nil || !bytes.Equal(canonicalPayload, envelope.Payload) {
		return manifestPayload{}, fmt.Errorf("%w: manifest payload is not canonical", ErrCorrupt)
	}
	canonicalEnvelope, err := json.Marshal(envelope)
	if err != nil || !bytes.Equal(canonicalEnvelope, raw) {
		return manifestPayload{}, fmt.Errorf("%w: manifest envelope is not canonical", ErrCorrupt)
	}
	if err := validateManifest(state); err != nil {
		return manifestPayload{}, err
	}
	return state, nil
}

func validateManifest(state manifestPayload) error {
	if state.SchemaVersion != SchemaVersion || state.Revision != uint64(len(state.Operations)) ||
		len(state.Operations) > MaxOperations || len(state.Snapshots) > MaxSnapshots ||
		state.TotalBytes < 0 || state.TotalBytes > MaxStoreBytes {
		return fmt.Errorf("%w: manifest version, revision or capacity is invalid", ErrCorrupt)
	}
	snapshots := make(map[string]snapshotRecord, len(state.Snapshots))
	var total int64
	lastSnapshotKey := ""
	for _, record := range state.Snapshots {
		key := record.TenantID + "\x00" + record.SnapshotID
		if lastSnapshotKey != "" && key <= lastSnapshotKey {
			return fmt.Errorf("%w: snapshot manifest records are not canonically ordered", ErrCorrupt)
		}
		lastSnapshotKey = key
		if !domainIDPattern.MatchString(record.TenantID) || !domainIDPattern.MatchString(record.SnapshotID) ||
			!sha256Pattern.MatchString(record.SHA256) || record.Bytes < 1 || record.Bytes > MaxSnapshotBytes ||
			record.Revision < 1 || record.Revision > state.Revision || !validTimestamp(record.CommittedAt) {
			return fmt.Errorf("%w: invalid snapshot manifest record", ErrCorrupt)
		}
		if _, exists := snapshots[key]; exists {
			return fmt.Errorf("%w: duplicate snapshot manifest record", ErrCorrupt)
		}
		snapshots[key] = record
		total += record.Bytes
	}
	if total != state.TotalBytes {
		return fmt.Errorf("%w: manifest byte count mismatch", ErrCorrupt)
	}
	operations := make(map[string]struct{}, len(state.Operations))
	firstOperationBySnapshot := make(map[string]operationRecord, len(state.Snapshots))
	for index, operation := range state.Operations {
		key := operation.TenantID + "\x00" + operation.OperationID
		snapshotKey := operation.TenantID + "\x00" + operation.SnapshotID
		record, exists := snapshots[snapshotKey]
		if !domainIDPattern.MatchString(operation.TenantID) || !operationIDPattern.MatchString(operation.OperationID) ||
			!domainIDPattern.MatchString(operation.SnapshotID) || !sha256Pattern.MatchString(operation.SnapshotSHA256) ||
			operation.Revision != uint64(index+1) || !validTimestamp(operation.CommittedAt) ||
			!exists || record.SHA256 != operation.SnapshotSHA256 || record.Revision > operation.Revision {
			return fmt.Errorf("%w: invalid operation manifest record", ErrCorrupt)
		}
		if _, exists := operations[key]; exists {
			return fmt.Errorf("%w: duplicate operation identifier", ErrCorrupt)
		}
		operations[key] = struct{}{}
		if _, exists := firstOperationBySnapshot[snapshotKey]; !exists {
			firstOperationBySnapshot[snapshotKey] = operation
		}
	}
	if len(firstOperationBySnapshot) != len(snapshots) {
		return fmt.Errorf("%w: snapshot record has no authoritative operation", ErrCorrupt)
	}
	for key, record := range snapshots {
		first, exists := firstOperationBySnapshot[key]
		if !exists || first.Revision != record.Revision || first.CommittedAt != record.CommittedAt {
			return fmt.Errorf("%w: snapshot record does not match its first commit operation", ErrCorrupt)
		}
	}
	return nil
}

func encodeManifest(state manifestPayload) ([]byte, error) {
	payload, err := json.Marshal(state)
	if err != nil {
		return nil, err
	}
	digest := sha256.Sum256(payload)
	envelope := manifestEnvelope{Payload: payload, SHA256: "sha256:" + hex.EncodeToString(digest[:])}
	return json.Marshal(envelope)
}


func validateUniqueJSONKeys(raw []byte) error {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	var parseValue func(int) error
	parseValue = func(depth int) error {
		if depth > MaxJSONDepth {
			return ErrJSONDepthExceeded
		}
		token, err := decoder.Token()
		if err != nil {
			return err
		}
		delimiter, ok := token.(json.Delim)
		if !ok {
			return nil
		}
		switch delimiter {
		case '{':
			seen := make(map[string]struct{})
			for decoder.More() {
				keyToken, err := decoder.Token()
				if err != nil {
					return err
				}
				key, ok := keyToken.(string)
				if !ok {
					return errors.New("JSON object key is not a string")
				}
				if _, exists := seen[key]; exists {
					return fmt.Errorf("%w: %q", ErrDuplicateJSONKey, key)
				}
				seen[key] = struct{}{}
				if err := parseValue(depth + 1); err != nil {
					return err
				}
			}
			end, err := decoder.Token()
			if err != nil || end != json.Delim('}') {
				return errors.New("unterminated JSON object")
			}
		case '[':
			for decoder.More() {
				if err := parseValue(depth + 1); err != nil {
					return err
				}
			}
			end, err := decoder.Token()
			if err != nil || end != json.Delim(']') {
				return errors.New("unterminated JSON array")
			}
		default:
			return errors.New("unexpected JSON delimiter")
		}
		return nil
	}
	if err := parseValue(0); err != nil {
		return err
	}
	if _, err := decoder.Token(); err != io.EOF {
		return errors.New("trailing JSON content")
	}
	return nil
}

func decodeStrict(raw []byte, target any) error {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		return err
	}
	var trailing any
	if err := decoder.Decode(&trailing); err != io.EOF {
		return errors.New("trailing JSON content")
	}
	return nil
}

func readAndValidateObject(ctx context.Context, path, digest string, expectedBytes int64) (contracts.InventorySnapshot, error) {
	info, err := os.Lstat(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return contracts.InventorySnapshot{}, fmt.Errorf("%w: referenced snapshot object is missing", ErrCorrupt)
		}
		return contracts.InventorySnapshot{}, err
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 || info.Size() != expectedBytes || info.Size() > MaxSnapshotBytes {
		return contracts.InventorySnapshot{}, fmt.Errorf("%w: snapshot object metadata mismatch", ErrCorrupt)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return contracts.InventorySnapshot{}, err
	}
	if int64(len(raw)) != expectedBytes {
		return contracts.InventorySnapshot{}, fmt.Errorf("%w: snapshot object length mismatch", ErrCorrupt)
	}
	actual := sha256.Sum256(raw)
	if hex.EncodeToString(actual[:]) != digest {
		return contracts.InventorySnapshot{}, fmt.Errorf("%w: snapshot object checksum mismatch", ErrCorrupt)
	}
	var snapshot contracts.InventorySnapshot
	if err := decodeStrict(raw, &snapshot); err != nil {
		return contracts.InventorySnapshot{}, fmt.Errorf("%w: snapshot object JSON is invalid", ErrCorrupt)
	}
	canonical, err := json.Marshal(snapshot)
	if err != nil || !bytes.Equal(canonical, raw) {
		return contracts.InventorySnapshot{}, fmt.Errorf("%w: snapshot object is not canonical", ErrCorrupt)
	}
	if issues := contracts.ValidateSnapshot(ctx, snapshot); len(issues) > 0 {
		for _, issue := range issues {
			if issue.Code == "REQUEST_DEADLINE_EXCEEDED" {
				return contracts.InventorySnapshot{}, fmt.Errorf("stored snapshot validation deadline exceeded: %w", context.DeadlineExceeded)
			}
			if issue.Code == "REQUEST_CANCELLED" {
				return contracts.InventorySnapshot{}, fmt.Errorf("stored snapshot validation cancelled: %w", context.Canceled)
			}
		}
		return contracts.InventorySnapshot{}, fmt.Errorf("%w: stored snapshot no longer satisfies its domain contract", ErrCorrupt)
	}
	return snapshot, nil
}

func verifyObjectBytes(ctx context.Context, path, digest string, expectedBytes int64) error {
	_, err := readAndValidateObject(ctx, path, digest, expectedBytes)
	return err
}

func (s *FileStore) loadObject(ctx context.Context, record snapshotRecord) (contracts.InventorySnapshot, error) {
	return readAndValidateObject(ctx, filepath.Join(s.objectsDir, record.SHA256+".json"), record.SHA256, record.Bytes)
}

func emptyManifest() manifestPayload {
	return manifestPayload{SchemaVersion: SchemaVersion, Snapshots: []snapshotRecord{}, Operations: []operationRecord{}}
}

func cloneManifest(value manifestPayload) manifestPayload {
	copyValue := value
	// Preserve nil versus non-nil empty slices: JSON null and [] are distinct
	// canonical manifest bytes and must not change during an in-memory clone.
	if value.Snapshots != nil {
		copyValue.Snapshots = append(make([]snapshotRecord, 0, len(value.Snapshots)), value.Snapshots...)
	}
	if value.Operations != nil {
		copyValue.Operations = append(make([]operationRecord, 0, len(value.Operations)), value.Operations...)
	}
	return copyValue
}

func sortManifest(value *manifestPayload) {
	sort.Slice(value.Snapshots, func(i, j int) bool {
		left := value.Snapshots[i].TenantID + "\x00" + value.Snapshots[i].SnapshotID
		right := value.Snapshots[j].TenantID + "\x00" + value.Snapshots[j].SnapshotID
		return left < right
	})
	sort.Slice(value.Operations, func(i, j int) bool { return value.Operations[i].Revision < value.Operations[j].Revision })
}

func findSnapshot(state manifestPayload, tenantID, snapshotID string) *snapshotRecord {
	for index := range state.Snapshots {
		if state.Snapshots[index].TenantID == tenantID && state.Snapshots[index].SnapshotID == snapshotID {
			return &state.Snapshots[index]
		}
	}
	return nil
}

func resultFromRecords(operation operationRecord, snapshot snapshotRecord, replayed, created bool) CommitResult {
	return CommitResult{
		OperationID: operation.OperationID, TenantID: operation.TenantID,
		SnapshotID: operation.SnapshotID, Revision: operation.Revision,
		SnapshotSHA256: "sha256:" + operation.SnapshotSHA256, Bytes: snapshot.Bytes,
		CommittedAt: operation.CommittedAt, Persisted: true,
		GraphProjectionCreated: false, Replayed: replayed, Created: created,
	}
}

func operationForSnapshot(state manifestPayload, snapshot snapshotRecord) string {
	for _, operation := range state.Operations {
		if operation.TenantID == snapshot.TenantID && operation.SnapshotID == snapshot.SnapshotID &&
			operation.SnapshotSHA256 == snapshot.SHA256 {
			return operation.OperationID
		}
	}
	return ""
}

func validTimestamp(value string) bool {
	if !strings.HasSuffix(value, "Z") {
		return false
	}
	_, err := time.Parse(time.RFC3339Nano, value)
	return err == nil
}

func cleanupRegularFiles(directory, prefix string) error {
	entries, err := os.ReadDir(directory)
	if err != nil {
		return err
	}
	removed := false
	for _, entry := range entries {
		if !strings.HasPrefix(entry.Name(), prefix) {
			continue
		}
		path := filepath.Join(directory, entry.Name())
		info, err := os.Lstat(path)
		if err != nil {
			return err
		}
		if info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() {
			return fmt.Errorf("%w: unexpected temporary entry %s", ErrCorrupt, entry.Name())
		}
		if err := os.Remove(path); err != nil {
			return err
		}
		removed = true
	}
	if removed {
		if err := syncDirectory(directory); err != nil {
			return err
		}
	}
	return nil
}

func writeAll(file *os.File, content []byte) error {
	for len(content) > 0 {
		written, err := file.Write(content)
		if err != nil {
			return err
		}
		if written == 0 {
			return io.ErrShortWrite
		}
		content = content[written:]
	}
	return nil
}


func syncDirectory(path string) error {
	directory, err := os.Open(path)
	if err != nil {
		return err
	}
	defer directory.Close()
	return directory.Sync()
}
