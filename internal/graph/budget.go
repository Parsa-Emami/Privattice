package graph

import (
	"context"
	"errors"
)

const MaxReportedCycleEdges = 256

// A single budget owns traversal work and the first terminal reason.
type traversalBudget struct {
	ctx context.Context
	query PathQuery
	out *PathResult
	stopped bool
	cycles map[string]bool
}
func newTraversalBudget(ctx context.Context,q PathQuery,out *PathResult)*traversalBudget{
	return &traversalBudget{ctx:ctx,query:q,out:out,cycles:make(map[string]bool)}
}
func (b *traversalBudget) partial(reason string,halt bool){
	if b.stopped{return}
	b.out.Status="partial";b.out.Truncated=true
	if b.out.TruncationReason==""||halt{b.out.TruncationReason=reason}
	if halt{b.stopped=true}
}
func (b *traversalBudget) check()bool{
	if b.stopped{return false}
	if err:=b.ctx.Err();err!=nil{
		reason:="CANCELLED";if errors.Is(err,context.DeadlineExceeded){reason="DEADLINE_EXCEEDED"}
		b.partial(reason,true)
	}
	return !b.stopped
}
func (b *traversalBudget) expand()bool{
	if !b.check(){return false}
	if b.out.ExpandedVertices>=b.query.MaxExpandedVertices{b.partial("EXPANSION_LIMIT",true);return false}
	b.out.ExpandedVertices++;return true
}
func (b *traversalBudget) examine()bool{
	if !b.check(){return false}
	if b.out.ExaminedEdges>=MaxExaminedEdges{b.partial("EDGE_LIMIT",true);return false}
	b.out.ExaminedEdges++;return true
}
func (b *traversalBudget) depth(current int)bool{
	if current>=b.query.MaxDepth{b.partial("DEPTH_LIMIT",false);return false}
	return true
}
func (b *traversalBudget) path()bool{
	if !b.check(){return false}
	if len(b.out.Paths)>=b.query.MaxPaths{b.partial("PATH_LIMIT",true);return false}
	return true
}
func (b *traversalBudget) cycle(id string){
	if b.cycles[id]{return}
	if len(b.cycles)>=MaxReportedCycleEdges{b.out.CycleReportTruncated=true;return}
	b.cycles[id]=true
}
