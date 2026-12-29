//go:build !island

package main

import (
	"bytes"
	"os"
	"testing"
)

func TestOfficialUIAssets(t *testing.T) {
	s, _ := setup(t)
	self := s.hosts["self"].endpoint
	for _, file := range []string{"icons/brand-mark.png", "icons/brand-192.png", "icons/brand-512.png", "icons/favicon-32.png", "icons/apple-touch-icon.png", "icons/brand-motion.webp", "default-avatar.webp", "stickers/calico.webp"} {
		original, err := os.ReadFile(assetDir + file)
		if err != nil || !bytes.Equal(original, uiFile(t, self, file)) || !bytes.Equal(original, uiFile(t, s.central, file)) {
			t.Fatal(file, err)
		}
	}
	if !bytes.Contains(uiFile(t, self, ""), []byte(`data-appearance="dark"`)) {
		t.Fatal("missing dark theme")
	}
}

func TestDirectoryPreview(t *testing.T) {
	s, _ := setup(t)
	if err := s.seedUI(); err != nil {
		t.Fatal(err)
	}
	self := s.hosts["self"].endpoint
	uiCall(t, self, "", "directory", "", 401, nil)
	var sid string
	uiCall(t, self, "", "login", "", 200, &sid)
	for n := 1; n <= 2; n++ {
		var rows []struct {
			ID           string
			Last, People int
		}
		uiCall(t, self, sid, "directory", "", 200, &rows)
		if len(rows) != 3 || rows[0].ID != "studio" || rows[0].Last != n || rows[0].People != 1 {
			t.Fatal(rows)
		}
		uiCall(t, self, sid, "read/ideas", "", 403, nil)
		uiCall(t, self, sid, "post/studio", `{"ID":"post1","Text":"展示会の写真"}`, 200, nil)
	}
	if err := s.stopCentral(); err != nil {
		t.Fatal(err)
	}
	uiCall(t, self, sid, "directory", "", 503, nil)
	var r room
	uiCall(t, self, sid, "read/studio", "", 200, &r)
	if r.Last != 2 || r.Messages[1].Text != "展示会の写真" {
		t.Fatal("unexpected local history")
	}
}
