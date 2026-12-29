package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"
)

func uiCall(t *testing.T, e *endpoint, sid, path, body string, want int, out any) {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), "POST", e.origin+"/"+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("X-Room-UI", "1")
	req.Header.Set("X-Room-Session", sid)
	res, err := e.client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != want {
		t.Fatalf("%s got %d, want %d", path, res.StatusCode, want)
	}
	if out != nil {
		if err := json.NewDecoder(res.Body).Decode(out); err != nil {
			t.Fatal(path, err)
		}
	}
}

func uiFile(t *testing.T, e *endpoint, file string) []byte {
	t.Helper()
	res, err := e.request(t.Context(), "GET", "/"+file, "")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	data, err := io.ReadAll(res.Body)
	if err != nil || res.StatusCode != 200 || len(data) == 0 {
		t.Fatal(file, res.StatusCode, err)
	}
	return data
}

func TestSharedUI(t *testing.T) {
	s, _ := setup(t)
	if err := s.seedUI(); err != nil {
		t.Fatal(err)
	}
	self := s.hosts["self"].endpoint
	for _, file := range []string{"", "app.js", "app.css"} {
		if !bytes.Equal(uiFile(t, self, file), uiFile(t, s.central, file)) {
			t.Fatal("different UI", file)
		}
	}
	var web string
	uiCall(t, s.central, "", "login", "", 200, &web)
	uiCall(t, self, web, "read/studio", "", 401, nil)
	uiCall(t, s.central, web, "read/studio", "", 200, nil)
	if err := s.relay.server.Close(); err != nil {
		t.Fatal(err)
	}
	uiCall(t, s.central, web, "read/studio", "", 502, nil)
}

func TestLocalUIOutage(t *testing.T) {
	s, c := setup(t)
	if err := s.seedUI(); err != nil {
		t.Fatal(err)
	}
	self := s.hosts["self"].endpoint
	c.scope = roomScope("studio", "self")
	g, err := c.connect(c.idPath)
	if err != nil {
		t.Fatal(err)
	}
	var first, second string
	var status struct{ Online, Web bool }
	uiCall(t, self, "", "status", "", 200, &status)
	if !status.Online || status.Web {
		t.Fatal("expected local UI online")
	}
	uiCall(t, self, "", "login", "", 200, &first)
	uiCall(t, self, "", "login", "", 200, &second)
	uiCall(t, self, first, "discover/ideas", "", 204, nil)
	uiCall(t, self, second, "read/ideas", "", 403, nil)
	uiCall(t, self, second, "discover/absent", "", 404, nil)
	if err := s.stopCentral(); err != nil {
		t.Fatal(err)
	}
	for _, e := range []*endpoint{s.central, s.relay} {
		if res, err := e.request(t.Context(), "GET", "/health", ""); err == nil {
			res.Body.Close()
			t.Fatal("listener still up")
		}
	}
	// Any accidental lookup in the central catalog must now fail too.
	s.catalog.mu.Lock()
	clear(s.catalog.rooms)
	s.catalog.mu.Unlock()
	for _, file := range []string{"", "app.js", "app.css"} {
		uiFile(t, self, file)
	}
	uiCall(t, self, "", "status", "", 200, &status)
	if status.Online || status.Web {
		t.Fatal("expected local UI offline")
	}
	uiCall(t, self, "", "login", "", 503, nil)
	uiCall(t, self, "", "read/studio", "", 401, nil)
	uiCall(t, self, second, "discover/ideas", "", 503, nil)
	uiCall(t, self, second, "read/ideas", "", 403, nil)
	uiCall(t, self, second, "post/ideas", `{"ID":"no","Text":"no"}`, 403, nil)
	var ids []string
	uiCall(t, self, second, "rooms", "", 200, &ids)
	if !slices.Equal(ids, []string{"notes", "studio"}) {
		t.Fatal(ids)
	}
	uiCall(t, self, first, "read/ideas", "", 200, nil)
	uiCall(t, self, second, "read/notes", "", 200, nil)
	var before, after room
	uiCall(t, self, second, "read/studio", "", 200, &before)
	if before.Host != "self" || before.Last != 1 || len(before.Messages) != 1 {
		t.Fatal("initial history")
	}
	for range 2 {
		var seq int
		uiCall(t, self, second, "post/studio", `{"ID":"local-2","Text":"中央停止中の投稿"}`, 200, &seq)
		if seq != 2 {
			t.Fatal("unexpected sequence", seq)
		}
	}
	uiCall(t, self, first, "read/studio", "", 200, &after)
	direct, moved, err := c.read(g, false)
	if err != nil || moved != nil || direct.Last != 2 || after.Last != 2 || len(after.Messages) != 2 || !slices.Equal(direct.Messages, after.Messages) || after.Messages[0] != before.Messages[0] || after.Messages[1].Text != "中央停止中の投稿" {
		t.Fatal("host history mismatch", err)
	}
}
