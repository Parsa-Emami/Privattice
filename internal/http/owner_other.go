//go:build !linux

package privateapi
import "os"
func ownedByProcess(os.FileInfo)bool{return false}
