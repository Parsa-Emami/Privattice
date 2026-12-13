//go:build linux

package storage_test

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)
func c22Read(t *testing.T,name string)[]byte{
	t.Helper();b,err:=os.ReadFile(filepath.Join(repositoryRoot(t),"tests/fixtures/privattice/C22",name));if err!=nil{t.Fatal(err)};return b
}
func TestC22FixtureHashes(t *testing.T){
	var m fixtureManifest;if err:=json.Unmarshal(c22Read(t,"manifest.json"),&m);err!=nil{t.Fatal(err)}
	if m.SchemaVersion!=1||m.License!="Apache-2.0"||m.Provenance.ContainsRealCustomerData||len(m.Fixtures)!=4{t.Fatal("manifest")}
	for _,f:=range m.Fixtures{d:=sha256.Sum256(c22Read(t,filepath.Base(f.Path)));if f.SHA256!="sha256:"+hex.EncodeToString(d[:])||f.License!="Apache-2.0"{t.Fatal("fixture digest")}}
}
