// Package retention defines explicit, bounded offline expiry plans.
package retention

import (
 "crypto/sha256"
 "encoding/hex"
 "encoding/json"
 "errors"
 "regexp"
 "time"
)
const MaxBatch=16
const Version="privattice-retention-v1"
var ErrInvalid=errors.New("RETENTION_INVALID_REQUEST")
var ErrStale=errors.New("RETENTION_PLAN_STALE")
var ErrPending=errors.New("RETENTION_CLEANUP_PENDING_REOPEN_STORE")
var ErrExpired=errors.New("SNAPSHOT_EXPIRED")
var tenantID=regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$`)
type Request struct{
 TenantID string `json:"tenant_id"`
 Before string `json:"committed_before"`
}
type Entry struct{
 TenantID string `json:"tenant_id"`
 SnapshotID string `json:"snapshot_id"`
 SHA256 string `json:"sha256"`
 Revision uint64 `json:"revision"`
 Bytes int64 `json:"bytes"`
 CommittedAt string `json:"committed_at"`
}
type Plan struct{
 SchemaVersion int `json:"schema_version"`
 Version string `json:"version"`
 Request Request `json:"request"`
 ManifestRevision uint64 `json:"manifest_revision"`
 ManifestSHA256 string `json:"manifest_sha256"`
 LedgerSHA256 string `json:"ledger_sha256"`
 Entries []Entry `json:"entries"`
 More bool `json:"more"`
 PlanSHA256 string `json:"plan_sha256"`
}
type Result struct{
 SchemaVersion int `json:"schema_version"`
 PlanSHA256 string `json:"plan_sha256"`
 Expired int `json:"expired"`
 ObjectsRemoved int `json:"objects_removed"`
 GraphCurrent bool `json:"graph_current"`
}
func(q Request)Validate(now time.Time)(time.Time,error){
 before,err:=time.Parse(time.RFC3339Nano,q.Before)
 if err!=nil||!tenantID.MatchString(q.TenantID)||before.After(now)||before.UTC().Format(time.RFC3339Nano)!=q.Before{return time.Time{},ErrInvalid}
 return before,nil
}
func Digest(raw []byte)string{h:=sha256.Sum256(raw);return "sha256:"+hex.EncodeToString(h[:])}
func(p Plan)Hash()(string,error){p.PlanSHA256="";raw,err:=json.Marshal(p);if err!=nil{return "",err};return Digest(raw),nil}
