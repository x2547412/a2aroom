package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"
)

func announce(t *testing.T, s *stage, deadline time.Time) {
	t.Helper()
	a := s.hosts["alpha"]
	data, err := json.Marshal(departure{Reason: "設備更新", Deadline: deadline, Export: "https://invalid.example/"})
	if err != nil {
		t.Fatal(err)
	}
	res, err := a.send(t.Context(), "PUT", evictionPath, a.operator, bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		t.Fatalf("announcement HTTP %d", res.StatusCode)
	}
}

func TestDeparture(t *testing.T) {
	s, c := setup(t)
	a, b := s.hosts["alpha"], s.hosts["beta"]
	old := session(t, c, "alpha")
	deadline := time.Now().UTC().Add(time.Hour)
	announce(t, s, deadline)
	p := compose("最終投稿")
	retry := *p
	if err := p.send(c, old, true); err != nil {
		t.Fatal(err)
	}
	before := readPublic(t, c, old)
	path := filepath.Join(t.TempDir(), "backup.json")
	n, err := c.backup(old, path)
	if err != nil || n.Reason != "設備更新" || !n.Deadline.Equal(deadline) || n.Export != exportPath {
		t.Fatal("departure details", err)
	}
	t.Logf("reason=%s deadline=%s export=%s", n.Reason, n.Deadline.Format(time.RFC3339), n.Export)
	checkStatus(t, a.endpoint, "GET", exportPath, a.operator, 401)
	checkStatus(t, b.endpoint, "PUT", stopPath, a.operator, 401)
	checkStatus(t, a.endpoint, "PUT", stopPath, old.Token, 401)
	checkStatus(t, s.central, "POST", restorePath, a.operator, 401)
	s.mu.Lock()
	s.now = func() time.Time { return deadline }
	s.mu.Unlock()
	checkStatus(t, a.endpoint, "GET", idPath, old.Token, 503)
	post(t, c, old, true, "期限後", 503)
	checkStatus(t, s.central, "POST", preparePath, c.owner, 503)
	// Simulate total loss of the old store. No old history is available to approve.
	s.mu.Lock()
	a.data = room{}
	s.mu.Unlock()
	plan, err := c.restore(path)
	if err != nil || !plan.Restoring {
		t.Fatal("restore", err)
	}
	checkStatus(t, s.central, "POST", plan.approvalPath(), a.operator, 401)
	checkStatus(t, s.central, "POST", plan.approvalPath(), b.operator, 401)
	checkStatus(t, s.central, "POST", plan.approvalPath(), c.owner, 200)
	fresh := session(t, c, "beta")
	if fresh.Route.PublicURL != old.Route.PublicURL || fresh.Account != old.Account || fresh.Token == old.Token {
		t.Fatal("identity or session changed incorrectly")
	}
	checkStatus(t, a.endpoint, "PUT", stopPath, a.operator, 204)
	checkStatus(t, b.endpoint, "PUT", stopPath, a.operator, 401)
	if err := retry.send(c, fresh, false); err != nil || retry.sequence != p.sequence {
		t.Fatal("retry after restore", err)
	}
	after := readPublic(t, c, fresh)
	before.Host = "beta"
	if !reflect.DeepEqual(before, after) || after.Roles[fresh.Account] != "owner" {
		t.Fatal("history or ownership changed")
	}
	post(t, c, fresh, true, "再公開後", 201)
}

func TestRejectInvalidBackup(t *testing.T) {
	s, c := setup(t)
	old := session(t, c, "alpha")
	announce(t, s, time.Now().Add(time.Hour))
	dir := t.TempDir()
	path := filepath.Join(dir, "first")
	if _, err := c.backup(old, path); err != nil {
		t.Fatal(err)
	}
	post(t, c, old, false, "更新", 201)
	checkStatus(t, s.central, "POST", restorePath, c.owner, 409)
	if _, err := c.backup(old, filepath.Join(dir, "latest")); err != nil {
		t.Fatal(err)
	}
	if _, err := c.restore(path); err == nil {
		t.Fatal("stale export accepted")
	}
	bad := readPublic(t, c, old)
	bad.Roles["operator"] = "owner"
	data, err := json.Marshal(bad)
	if err != nil {
		t.Fatal(err)
	}
	tampered := filepath.Join(dir, "changed")
	if err = os.WriteFile(tampered, data, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = c.restore(tampered); err == nil {
		t.Fatal("ownership modified")
	}
	post(t, c, old, false, "引き続き投稿", 201)
}

// Drop the receipt only after the real HTTPS server has accepted the post.
type lostReceipt struct{ http.RoundTripper }

func (l lostReceipt) RoundTrip(req *http.Request) (*http.Response, error) {
	res, err := l.RoundTripper.RoundTrip(req)
	if err != nil {
		return nil, err
	}
	if res.StatusCode != 201 {
		return res, nil
	}
	res.Body.Close()
	return nil, io.ErrUnexpectedEOF
}

func TestHostRecovery(t *testing.T) {
	s, c := setup(t)
	a := s.hosts["alpha"]
	g := session(t, c, "alpha")
	checkStatus(t, a.endpoint, "PUT", stopPath, a.operator, 204)
	first := compose("同じ本文")
	if err := first.send(c, g, true); err == nil || first.state != "未送信" {
		t.Fatal("missing unsent status")
	}
	checkStatus(t, a.endpoint, "DELETE", stopPath, a.operator, 204)
	if r := readPublic(t, c, g); r.Last != 1 {
		t.Fatal("accepted while stopped")
	}
	if err := first.send(c, g, false); err != nil || first.state != "送信済み" || first.sequence != 2 {
		t.Fatal("resume", err)
	}
	second := compose("同じ本文")
	// Isolate the fault to this client's transport.
	transport := *c.relay.client
	transport.Transport = lostReceipt{transport.Transport}
	broken := c
	broken.relay = &endpoint{origin: c.relay.origin, client: &transport}
	if err := second.send(broken, g, true); err == nil || second.state != "未送信（受領未確認）" {
		t.Fatal("missing uncertain status")
	}
	checkStatus(t, a.endpoint, "PUT", stopPath, a.operator, 204)
	if err := second.send(c, g, false); err == nil || second.state != uncertain {
		t.Fatal("lost pending state")
	}
	checkStatus(t, a.endpoint, "DELETE", stopPath, a.operator, 204)
	if err := second.send(c, g, false); err != nil || second.sequence != 3 {
		t.Fatal("lost acknowledgement retry", err)
	}
	conflict := compose("異なる本文")
	conflict.id = second.id
	if err := conflict.send(c, g, true); err == nil || err.Error() != "post HTTP 409" {
		t.Fatal("id reused with different payload", err)
	}
	r := readPublic(t, c, g)
	if r.Last != 3 || len(r.Messages) != 3 || len(s.feeds.ranking) != 2 || len(s.feeds.search) != 2 || r.Roles["demo-owner"] != "owner" {
		t.Fatal("duplicate post or changed owner")
	}
}

// Stop the actual HTTPS listener. Keep the host store, then provision a fresh
// endpoint and trust anchor just as the local staging bootstrap does.
func TestListenerRecovery(t *testing.T) {
	s, c := setup(t)
	a := s.hosts["alpha"]
	old := session(t, c, "alpha")
	if err := a.server.Close(); err != nil {
		t.Fatal(err)
	}
	a.client.CloseIdleConnections()
	pending := compose("接続断")
	if err := pending.send(c, old, true); err == nil || pending.state != uncertain {
		t.Fatal("relay outage not visible")
	}
	if err := pending.send(c, old, false); err == nil || pending.state != uncertain {
		t.Fatal("direct outage not visible")
	}
	replacement, err := listen()
	if err != nil {
		t.Fatal(err)
	}
	s.mu.Lock()
	a.endpoint = replacement
	a.credential = ""
	s.mu.Unlock()
	replacement.start(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { s.serveRoom(a, w, r) }))
	c = s.newClient()
	fresh := session(t, c, "alpha")
	if old.Token == fresh.Token {
		t.Fatal("stale credential")
	}
	const count = 8
	results := make(chan error, count)
	for j := range count {
		go func() {
			copyOfPost := *pending
			err := copyOfPost.send(c, fresh, j%2 == 0)
			if err == nil && (copyOfPost.sequence != 2 || copyOfPost.state != sent) {
				err = io.ErrUnexpectedEOF
			}
			results <- err
		}()
	}
	for range count {
		if err := <-results; err != nil {
			t.Error(err)
		}
	}
	r := readPublic(t, c, fresh)
	if r.Last != 2 || len(r.Messages) != 2 || r.Messages[1].PostID != pending.id || len(s.feeds.ranking) != 1 || len(s.feeds.search) != 1 {
		t.Fatal("duplicate concurrent retry")
	}
}
