package graph

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"sync"
	"time"

	"github.com/Parsa-Emami/Privattice/internal/contracts"
	"github.com/Parsa-Emami/Privattice/internal/inventory"
)

const RebuildTicketTTL = 60 * time.Second
const MaxRebuildTickets = 64

var (
	ErrRebuildScope = errors.New("GRAPH_REBUILD_SCOPE_INVALID")
	ErrRebuildTicket = errors.New("GRAPH_REBUILD_TICKET_INVALID")
	ErrRebuildUnavailable = errors.New("GRAPH_REBUILD_UNAVAILABLE")
)

type RebuildScope struct {
	TenantID string
	SnapshotID string
	SnapshotSHA256 string
	EdgeSetHash string
}
func ScopeFromSummary(s Summary) RebuildScope {
	return RebuildScope{s.TenantID,s.SnapshotID,s.SnapshotSHA256,s.EdgeSetHash}
}

type ticketRecord struct {
	scope RebuildScope
	expires time.Time
}
// Tickets provide one-use local process capabilities. They are not user
// authentication, tenant authorization or a production identity provider.
type Tickets struct {
	mu sync.Mutex
	records map[[32]byte]ticketRecord
	now func() time.Time
	ttl time.Duration
}
func NewTickets() *Tickets {
	return &Tickets{records:make(map[[32]byte]ticketRecord),now:time.Now,ttl:RebuildTicketTTL}
}
func (t *Tickets) Issue(scope RebuildScope)(string,error){
	if t==nil{return "",ErrRebuildUnavailable}
	t.mu.Lock();defer t.mu.Unlock()
	if t.records==nil||t.now==nil||t.ttl<=0{return "",ErrRebuildUnavailable}
	now:=t.now()
	for key,record:=range t.records{if !now.Before(record.expires){delete(t.records,key)}}
	if len(t.records)>=MaxRebuildTickets{return "",ErrRebuildUnavailable}
	var token [32]byte
	if _,err:=rand.Read(token[:]);err!=nil{return "",ErrRebuildUnavailable}
	key:=sha256.Sum256(token[:])
	if _,ok:=t.records[key];ok{return "",ErrRebuildUnavailable}
	t.records[key]=ticketRecord{scope,now.Add(t.ttl)}
	return hex.EncodeToString(token[:]),nil
}
func (t *Tickets) Consume(token string,scope RebuildScope)error{
	if t==nil{return ErrRebuildUnavailable}
	if len(token)!=64{return ErrRebuildTicket}
	raw,err:=hex.DecodeString(token);if err!=nil{return ErrRebuildTicket}
	key:=sha256.Sum256(raw)
	t.mu.Lock();defer t.mu.Unlock()
	if t.records==nil||t.now==nil{return ErrRebuildUnavailable}
	record,ok:=t.records[key]
	if !ok{return ErrRebuildTicket}
	if !t.now().Before(record.expires){delete(t.records,key);return ErrRebuildTicket}
	if record.scope!=scope{return ErrRebuildScope}
	delete(t.records,key)
	return nil
}

// Rebuild always reads fresh authoritative bytes. No previous projection or
// cache entry is needed or trusted. The expected semantic hash is mandatory.
func Rebuild(ctx context.Context,repository inventory.Repository,scope RebuildScope)(*Projection,error){
	if repository==nil{return nil,ErrRebuildUnavailable}
	if ctx==nil{ctx=context.Background()}
	ctx,cancel:=context.WithTimeout(ctx,contracts.MaxValidationDuration);defer cancel()
	if ctx.Err()!=nil{return nil,interrupted(ctx)}
	stored,err:=repository.Load(ctx,scope.TenantID,scope.SnapshotID)
	if err!=nil{return nil,err}
	if stored.Commit.TenantID!=scope.TenantID||stored.Commit.SnapshotID!=scope.SnapshotID||stored.Commit.SnapshotSHA256!=scope.SnapshotSHA256{return nil,ErrRebuildScope}
	p,err:=Build(ctx,stored,DefaultLimits())
	if err!=nil{return nil,err}
	if p.Summary().EdgeSetHash!=scope.EdgeSetHash{return nil,ErrRebuildScope}
	return p,nil
}
