package inventory

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"

	"github.com/Parsa-Emami/Privattice/internal/contracts"
)

// Repository is the authoritative revision port. A snapshot and its operation
// receipt are one transaction; projections never implement this interface.
type CommitRequest struct {
	SchemaVersion int                        `json:"schema_version"`
	APIVersion    string                     `json:"api_version"`
	RequestID     string                     `json:"request_id"`
	Snapshot      contracts.InventorySnapshot `json:"snapshot"`
}

type CommitResult struct {
	OperationID           string `json:"operation_id"`
	TenantID              string `json:"tenant_id"`
	SnapshotID            string `json:"snapshot_id"`
	Revision              uint64 `json:"revision"`
	SnapshotSHA256        string `json:"snapshot_sha256"`
	Bytes                 int64  `json:"bytes"`
	CommittedAt           string `json:"committed_at"`
	Persisted              bool   `json:"persisted"`
	GraphProjectionCreated bool   `json:"graph_projection_created"`
	Replayed               bool   `json:"replayed"`
	Created                bool   `json:"created"`
}

type StoredSnapshot struct {
	Snapshot contracts.InventorySnapshot `json:"snapshot"`
	Commit   CommitResult                `json:"commit"`
}

type Repository interface {
	Commit(context.Context, CommitRequest) (CommitResult, error)
	Load(context.Context, string, string) (StoredSnapshot, error)
	Health() error
	Close(context.Context) error
}


// ErrInvalidCommitReceipt means the outcome must not be acknowledged as
// successful. A client may resolve it by retrying the identical operation ID.
var ErrInvalidCommitReceipt = errors.New("invalid authoritative commit receipt")

// CommitRevision routes the actual application commit through the repository
// and checks the acknowledgement against the exact typed source bytes.
func CommitRevision(ctx context.Context, repository Repository, request CommitRequest) (CommitResult, error) {
	if ctx == nil { ctx = context.Background() }
	if err := ctx.Err(); err != nil { return CommitResult{}, err }
	if repository == nil { return CommitResult{}, ErrInvalidCommitReceipt }
	result, err := repository.Commit(ctx, request)
	if err != nil { return CommitResult{}, err }
	raw, err := json.Marshal(request.Snapshot)
	if err != nil { return CommitResult{}, ErrInvalidCommitReceipt }
	sum := sha256.Sum256(raw)
	if !result.Persisted || result.GraphProjectionCreated || result.Revision == 0 ||
		result.OperationID != request.RequestID || result.TenantID != request.Snapshot.TenantID ||
		result.SnapshotID != request.Snapshot.SnapshotID || result.Bytes != int64(len(raw)) ||
		result.SnapshotSHA256 != "sha256:"+hex.EncodeToString(sum[:]) ||
		(result.Replayed && result.Created) {
		return CommitResult{}, ErrInvalidCommitReceipt
	}
	return result, nil
}
