package graph

import (
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)
func TestC12TicketExpiryReplayScopeAndUnavailable(t *testing.T){
	now:=time.Unix(100,0)
	tickets:=NewTickets();tickets.now=func()time.Time{return now}
	scope:=RebuildScope{"tenant:a","snapshot:a","digest","edge"}
	token,err:=tickets.Issue(scope);if err!=nil{t.Fatal(err)}
	if err:=tickets.Consume("",scope);!errors.Is(err,ErrRebuildTicket){t.Fatal("missing ticket")}
	other:=scope;other.TenantID="tenant:b"
	if err:=tickets.Consume(token,other);!errors.Is(err,ErrRebuildScope){t.Fatal("widened scope")}
	if err:=tickets.Consume(token,scope);err!=nil{t.Fatal(err)}
	if err:=tickets.Consume(token,scope);!errors.Is(err,ErrRebuildTicket){t.Fatal("replayed ticket")}
	token,err=tickets.Issue(scope);if err!=nil{t.Fatal(err)}
	now=now.Add(RebuildTicketTTL)
	if err:=tickets.Consume(token,scope);!errors.Is(err,ErrRebuildTicket){t.Fatal("expired ticket")}
	var unavailable *Tickets
	if err:=unavailable.Consume(token,scope);!errors.Is(err,ErrRebuildUnavailable){t.Fatal("missing provider")}
	token,err=tickets.Issue(scope);if err!=nil{t.Fatal(err)}
	if err:=NewTickets().Consume(token,scope);!errors.Is(err,ErrRebuildTicket){t.Fatal("previous process ticket accepted")}
	var count atomic.Int32;var wg sync.WaitGroup
	for i:=0;i<8;i++{wg.Add(1);go func(){defer wg.Done();if tickets.Consume(token,scope)==nil{count.Add(1)}}()}
	wg.Wait();if count.Load()!=1{t.Fatal("ticket used more than once")}
	for i:=0;i<MaxRebuildTickets;i++{if _,err:=tickets.Issue(scope);err!=nil{t.Fatal(err)}}
	if _,err:=tickets.Issue(scope);!errors.Is(err,ErrRebuildUnavailable){t.Fatal("unbounded tickets")}
}
