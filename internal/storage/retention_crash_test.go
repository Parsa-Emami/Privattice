//go:build linux

package storage
import(
 "context"
 "errors"
 "os"
 "os/exec"
 "path/filepath"
 "syscall"
 "testing"
 "time"
 "github.com/Parsa-Emami/Privattice/internal/inventory"
 "github.com/Parsa-Emami/Privattice/internal/retention"
)
func TestC24KillRetentionHelper(t *testing.T){
 if os.Getenv("PRIVATTICE_C24_TEST_HELPER")!="1"{return}
 root,point:=os.Getenv("PRIVATTICE_C24_TEST_ROOT"),os.Getenv("PRIVATTICE_C24_TEST_POINT")
 store,err:=openFileStore(root,2,func(current string)error{if current==point{if err:=syscall.Kill(os.Getpid(),syscall.SIGKILL);err!=nil{os.Exit(80)}};return nil})
 if err!=nil{t.Fatal(err)}
 q:=retention.Request{TenantID:"tenant:demo",Before:time.Now().UTC().Format(time.RFC3339Nano)}
 p,err:=store.PlanRetention(context.Background(),q);if err!=nil||len(p.Entries)!=1{t.Fatal("plan",err)}
 _,_=store.ApplyRetention(context.Background(),q,p.PlanSHA256);t.Fatal("crash point not reached")
}
func TestC24KillRetentionRecovery(t *testing.T){
 ctx:=context.Background()
 for _,point:=range []string{"retention.before_publish","retention.after_publish","retention.after_sync"}{t.Run(point,func(t *testing.T){
  root:=filepath.Join(t.TempDir(),"data");store,err:=OpenFileStore(root);if err!=nil{t.Fatal(err)}
  req:=fixtureCommitRequest(t);c,err:=inventory.CommitRevision(ctx,store,req);if err!=nil{t.Fatal(err)}
  if err:=store.Close(ctx);err!=nil{t.Fatal(err)}
  command:=exec.Command(os.Args[0],"-test.run=^TestC24KillRetentionHelper$")
  command.Env=append(os.Environ(),"PRIVATTICE_C24_TEST_HELPER=1","PRIVATTICE_C24_TEST_ROOT="+root,"PRIVATTICE_C24_TEST_POINT="+point)
  err=command.Run();var exit *exec.ExitError;if !errors.As(err,&exit){t.Fatal("child not killed",err)};status,ok:=exit.Sys().(syscall.WaitStatus);if !ok||status.Signal()!=syscall.SIGKILL{t.Fatal("unexpected exit")}
  store,err=OpenFileStore(root);if err!=nil{t.Fatal(err)};defer store.Close(ctx)
  _,err=store.Load(ctx,req.Snapshot.TenantID,req.Snapshot.SnapshotID)
  if point=="retention.before_publish"{if err!=nil{t.Fatal("prior source lost")};return}
  if !errors.Is(err,ErrNotFound){t.Fatal("expired visible")}
  if _,err:=os.Stat(filepath.Join(root,"objects",c.SnapshotSHA256[7:]+".json"));!errors.Is(err,os.ErrNotExist){t.Fatal("orphan remains")}
  if _,err:=inventory.CommitRevision(ctx,store,req);!errors.Is(err,retention.ErrExpired){t.Fatal("replay resurrected")}
 })}
}

func TestC24UncertainRetirementRequiresReopen(t *testing.T){
 ctx:=context.Background();root:=filepath.Join(t.TempDir(),"data")
 store,err:=openFileStore(root,2,func(point string)error{if point=="retention.after_publish"{return syscall.ENOSPC};return nil});if err!=nil{t.Fatal(err)}
 req:=fixtureCommitRequest(t);if _,err:=inventory.CommitRevision(ctx,store,req);err!=nil{t.Fatal(err)}
 q:=retention.Request{TenantID:req.Snapshot.TenantID,Before:time.Now().UTC().Format(time.RFC3339Nano)}
 p,err:=store.PlanRetention(ctx,q);if err!=nil{t.Fatal(err)}
 if _,err:=store.ApplyRetention(ctx,q,p.PlanSHA256);!errors.Is(err,retention.ErrPending){t.Fatal("missing uncertainty",err)}
 if _,err:=store.PlanRetention(ctx,q);!errors.Is(err,retention.ErrPending){t.Fatal("uncertain plan accepted",err)}
 if _,err:=store.Load(ctx,req.Snapshot.TenantID,req.Snapshot.SnapshotID);!errors.Is(err,retention.ErrPending){t.Fatal("uncertain load accepted",err)}
 if _,err:=inventory.CommitRevision(ctx,store,req);!errors.Is(err,retention.ErrPending){t.Fatal("uncertain commit accepted",err)}
 if err:=store.Close(ctx);err!=nil{t.Fatal(err)};store,err=OpenFileStore(root);if err!=nil{t.Fatal(err)};defer store.Close(ctx)
 if _,err:=store.Load(ctx,req.Snapshot.TenantID,req.Snapshot.SnapshotID);!errors.Is(err,ErrNotFound){t.Fatal("expired source visible",err)}
}
