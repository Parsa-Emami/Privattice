//go:build linux

package storage

import (
	"errors"
	"syscall"
)

func IsNoSpace(err error) bool {
	return errors.Is(err, syscall.ENOSPC)
}
