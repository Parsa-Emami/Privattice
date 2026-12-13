//go:build linux

package privateapi

import ("os";"syscall")
func ownedByProcess(info os.FileInfo)bool{
 s,ok:=info.Sys().(*syscall.Stat_t);return ok&&s.Uid==uint32(os.Geteuid())
}
