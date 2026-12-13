//go:build !linux

package storage

import "os"

func acquireProcessLock(string) (*os.File, error) {
	return nil, ErrUnsupportedPlatform
}

func releaseProcessLock(*os.File) error {
	return ErrUnsupportedPlatform
}
