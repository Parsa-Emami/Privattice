//go:build !linux

package storage

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestFileStoreFailsClosedWithoutCreatingDataOnUnsupportedPlatforms(t *testing.T) {
	root := filepath.Join(t.TempDir(), "unsupported-store")
	if _, err := OpenFileStore(root); !errors.Is(err, ErrUnsupportedPlatform) {
		t.Fatalf("OpenFileStore error = %v, want ErrUnsupportedPlatform", err)
	}
	if _, err := os.Stat(root); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("unsupported platform created a storage directory: %v", err)
	}
	if _, err := DefaultDataDir(); !errors.Is(err, ErrUnsupportedPlatform) {
		t.Fatalf("DefaultDataDir error = %v, want ErrUnsupportedPlatform", err)
	}
}
