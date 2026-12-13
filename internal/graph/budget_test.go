//go:build linux

package graph

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/Parsa-Emami/Privattice/internal/contracts"
	"github.com/Parsa-Emami/Privattice/internal/inventory"
	"github.com/Parsa-Emami/Privattice/internal/storage"
)
type checkpointContext struct{
	context.Context
	cancel context.CancelFunc
	checks int
	at int
}
func(c *checkpointContext)Err()error{
	c.checks++;if c.checks==c.at{c.cancel()}
	return c.Context.Err()
}
func TestC14ActiveTraversalCancellationAndDeadline(t *testing.T){
	ctx:=context.Background()
	raw,err:=os.ReadFile("../../tests/fixtures/privattice/C14/snapshot-branching.json");if err!=nil{t.Fatal(err)}
	var s contracts.InventorySnapshot;if err:=json.Unmarshal(raw,&s);err!=nil{t.Fatal(err)}
	store,err:=storage.OpenFileStore(filepath.Join(t.TempDir(),"data"));if err!=nil{t.Fatal(err)};defer store.Close(ctx)
	if _,err:=inventory.CommitRevision(ctx,store,inventory.CommitRequest{SchemaVersion:1,APIVersion:"v1",RequestID:"c14-active-cancel",Snapshot:s});err!=nil{t.Fatal(err)}
	stored,err:=store.Load(ctx,s.TenantID,s.SnapshotID);if err!=nil{t.Fatal(err)}
	p,err:=Build(ctx,stored,DefaultLimits());if err!=nil{t.Fatal(err)}
	edges:=make(map[string]*contracts.Relationship);for i:=range stored.Snapshot.Relationships{e:=&stored.Snapshot.Relationships[i];edges[e.ID]=e}
	start,target:=-1,-1
	for i,id:=range p.vertices{if id=="principal:brancher"{start=i};if id=="resource:branch-target"{target=i}}
	if start<0||target<0{t.Fatal("missing endpoints")}
	q:=PathQuery{SourceEntityID:"principal:brancher",TargetEntityID:"resource:branch-target",MaxDepth:6,MaxPaths:100,MaxExpandedVertices:10000,DeadlineMS:2000}
	base:=PathResult{Status:"complete",Paths:make([]AccessPath,0),CycleEdgesIgnored:make([]string,0)}
	c,cancel:=context.WithCancel(ctx);defer cancel()
	checkpoint:=&checkpointContext{Context:c,cancel:cancel,at:6}
	got:=enumeratePrepared(checkpoint,p,edges,start,target,q,base)
	if got.Status!="partial"||got.TruncationReason!="CANCELLED"||got.ExaminedEdges==0||got.ExpandedVertices==0{t.Fatalf("active cancel %#v",got)}
	expired,stop:=context.WithDeadline(ctx,time.Now().Add(-time.Second));defer stop()
	got=enumeratePrepared(expired,p,edges,start,target,q,base)
	if got.Status!="partial"||got.TruncationReason!="DEADLINE_EXCEEDED"||got.ExaminedEdges!=0{t.Fatalf("deadline %#v",got)}
}
func TestC14CycleEvidenceBound(t *testing.T){
	out:=PathResult{Status:"complete"};b:=newTraversalBudget(context.Background(),PathQuery{},&out)
	for i:=0;i<MaxReportedCycleEdges+1;i++{b.cycle(string(rune(i+1)))}
	if len(b.cycles)!=MaxReportedCycleEdges||!out.CycleReportTruncated||out.Truncated{t.Fatal("cycle evidence cap")}
}
