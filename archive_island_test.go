//go:build island

package main

import (
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestArchiveFailure(t *testing.T) {
	dir := t.TempDir()
	a, err := openArchive(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer a.lock.Close()
	if other, err := openArchive(dir); err == nil {
		other.lock.Close()
		t.Fatal("concurrent writer accepted")
	}
	d := room{ID: "notes", Host: "self", Visibility: "public", Roles: map[string]string{accountName: "owner"}}
	if err = a.save(d, nil); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "notes.json")
	if info, err := os.Stat(path); err != nil || info.Mode().Perm() != 0600 {
		t.Fatal("private mode required")
	}
	if err = os.WriteFile(path, []byte("{"), 0600); err != nil {
		t.Fatal(err)
	}
	if err = a.restore(&stage{}); err == nil {
		t.Fatal("accepted damaged file")
	}
	a.dir = filepath.Join(dir, "missing")
	s := stage{archive: a}
	w := httptest.NewRecorder()
	next := d
	next.Last = 1
	if s.commitRoom(w, &d, next, nil) || w.Code != 503 || d.Last != 0 {
		t.Fatal("uncommitted post visible")
	}
	if err = a.remember("notes"); err == nil || len(a.memberships()) != 0 {
		t.Fatal("uncommitted membership visible")
	}
}
