//go:build !linux

package storage

func IsNoSpace(error) bool {
	return false
}
