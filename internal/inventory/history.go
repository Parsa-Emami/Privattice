package inventory

import "context"

const HistoryVersion="privattice-inventory-history-v1"
const MaxHistoryPage=5

type HistoryRequest struct {
 SchemaVersion int `json:"schema_version"`
 TenantID string `json:"tenant_id"`
 BeforeRevision int `json:"before_revision"`
 Limit int `json:"limit"`
}
type HistoryEntry struct {
 OperationID string `json:"operation_id"`
 Revision uint64 `json:"revision"`
 CommittedAt string `json:"committed_at"`
 SnapshotID string `json:"snapshot_id"`
 SnapshotSHA256 string `json:"snapshot_sha256"`
 SnapshotRevision uint64 `json:"snapshot_revision"`
 SourceID string `json:"source_id"`
 SourceType string `json:"source_type"`
 RecordSetID string `json:"record_set_id"`
 ObservedAt string `json:"observed_at"`
 EntityCount int `json:"entity_count"`
 RelationshipCount int `json:"relationship_count"`
 ResourceCount int `json:"resource_count"`
 GrantCount int `json:"grant_count"`
 MissingContext []string `json:"missing_context"`
}
type HistoryPage struct {
 SchemaVersion int `json:"schema_version"`
 HistoryVersion string `json:"history_version"`
 TenantID string `json:"tenant_id"`
 Entries []HistoryEntry `json:"entries"`
 NextBeforeRevision uint64 `json:"next_before_revision"`
 FailedAttemptsPersisted bool `json:"failed_attempts_persisted"`
 AuthorizationDecision bool `json:"authorization_decision"`
}
type HistoryReader interface {
 History(context.Context,HistoryRequest)(HistoryPage,error)
}
func(q HistoryRequest)Valid()bool{
 return q.SchemaVersion==1&&resolveID.MatchString(q.TenantID)&&q.BeforeRevision>=0&&q.BeforeRevision<=10001&&q.Limit>=1&&q.Limit<=MaxHistoryPage
}
