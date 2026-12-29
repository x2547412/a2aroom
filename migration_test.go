package main

import (
	"reflect"
	"strings"
	"testing"
)

func session(t *testing.T, c client, name string) grant {
	t.Helper()
	g, err := c.connect(idPath)
	if err != nil || g.Route.Host != name {
		t.Fatalf("expected %s: %v", name, err)
	}
	return g
}

func readPublic(t *testing.T, c client, g grant) room {
	t.Helper()
	r, n, err := c.read(g, true)
	if err != nil || n != nil {
		t.Fatalf("read %s: %v, moved=%v", g.Route.Host, err, n != nil)
	}
	return r
}

func prepareMove(t *testing.T, c client) migration {
	t.Helper()
	var plan migration
	if err := c.central("POST", preparePath, &plan); err != nil || plan.ID == "" {
		t.Fatal("prepare", err)
	}
	return plan
}

func writeStatus(t *testing.T, c client, g grant, relay bool, text string) int {
	t.Helper()
	e, path := c.trusted[g.Route.Host], idPath
	if relay {
		e, path = c.relay, "/"+g.Route.Host+idPath
	}
	res, err := e.send(t.Context(), "POST", path, g.Token, strings.NewReader(text))
	if err != nil {
		t.Error(err)
		return 0
	}
	defer res.Body.Close()
	return res.StatusCode
}

func post(t *testing.T, c client, g grant, relay bool, text string, want int) {
	t.Helper()
	if got := writeStatus(t, c, g, relay, text); got != want {
		t.Fatalf("post to %s relay=%v: got %d want %d", g.Route.Host, relay, got, want)
	}
}

func TestPublicMigration(t *testing.T) {
	s, c := setup(t)
	old := session(t, c, "alpha")
	post(t, c, old, false, "移行直前", 201)
	before := readPublic(t, c, old)
	if before.Last != 2 || len(before.Attachments) != 1 || len(before.Roles) != 3 {
		t.Fatal("incomplete source")
	}
	checkStatus(t, s.central, "POST", preparePath, old.Token, 401)
	checkStatus(t, s.central, "POST", idPath+"/switch/beta", c.owner, 409)
	plan := prepareMove(t, c)
	checkStatus(t, s.central, "POST", plan.approvalPath(), old.Token, 401)
	checkStatus(t, s.central, "POST", idPath+"/session/beta", c.owner, 404)
	post(t, c, old, true, "承認待ち", 423)
	checkStatus(t, s.central, "POST", plan.approvalPath(), c.owner, 200)
	fresh := session(t, c, "beta")
	after := readPublic(t, c, fresh)
	got, err := inspect(after, "beta", roomID)
	if err != nil || !plan.Before.equal(got) {
		t.Fatal("manifest mismatch", err)
	}
	before.Host = "beta"
	if !reflect.DeepEqual(before, after) {
		t.Fatal("transferred content changed")
	}
	t.Logf("last=%d events=%v attachments=%v roles=%v", got.Last, got.Events, got.Files, got.Roles)
	for _, relay := range []bool{false, true} {
		post(t, c, old, relay, "旧側への誤送信", 410)
		post(t, c, fresh, relay, "切替後", 201)
	}
	checkStatus(t, s.central, "POST", idPath+"/switch/alpha", c.owner, 409)
	checkStatus(t, s.central, "POST", preparePath, c.owner, 409)
	checkStatus(t, s.central, "POST", plan.approvalPath(), c.owner, 409)
	checkStatus(t, s.central, "DELETE", preparePath+"/"+plan.ID, c.owner, 404)
	r := readPublic(t, c, session(t, c, "beta"))
	if r.Last != 4 || len(r.Messages) != 4 || r.Messages[2].Text != "切替後" || r.Messages[3].Text != "切替後" {
		t.Fatal("lost beta posts")
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	if s.hosts["alpha"].data.Last != 2 {
		t.Fatal("old host changed")
	}
}

func TestResumeOnMismatch(t *testing.T) {
	for name, damage := range map[string]func(*room){
		"last":       func(r *room) { r.Last++ },
		"truncation": func(r *room) { r.Last--; r.Messages = r.Messages[:r.Last] },
		"sequence":   func(r *room) { r.Messages[0].Sequence++ },
		"event":      func(r *room) { r.Messages[0].Text += "!" },
		"attachment": func(r *room) { r.Attachments["sample.txt"][0]++ },
		"missing":    func(r *room) { delete(r.Attachments, "sample.txt") },
		"role":       func(r *room) { r.Roles["guest"] = "writer" },
	} {
		t.Run(name, func(t *testing.T) {
			s, c := setup(t)
			old := session(t, c, "alpha")
			before := readPublic(t, c, old)
			plan := prepareMove(t, c)
			s.mu.Lock()
			damage(&s.hosts["beta"].data)
			s.mu.Unlock()
			checkStatus(t, s.central, "POST", plan.approvalPath(), c.owner, 409)
			if !reflect.DeepEqual(before, readPublic(t, c, session(t, c, "alpha"))) {
				t.Fatal("source changed")
			}
			post(t, c, old, true, "再開", 201)
			retry := prepareMove(t, c)
			checkStatus(t, s.central, "POST", plan.approvalPath(), c.owner, 409)
			checkStatus(t, s.central, "POST", retry.approvalPath(), c.owner, 200)
			r := readPublic(t, c, session(t, c, "beta"))
			if r.Last != 2 || r.Messages[1].Text != "再開" {
				t.Fatal("retry lost resumed write")
			}
		})
	}
}

func TestConcurrentCutover(t *testing.T) {
	s, c := setup(t)
	old := session(t, c, "alpha")
	plan := prepareMove(t, c)
	start := make(chan struct{})
	results := make(chan int, 12)
	for i := range 12 {
		go func() { <-start; results <- writeStatus(t, c, old, i%2 == 0, "競合") }()
	}
	close(start)
	checkStatus(t, s.central, "POST", plan.approvalPath(), c.owner, 200)
	for range 12 {
		if status := <-results; status != 423 && status != 410 {
			t.Errorf("unexpected old write status %d", status)
		}
	}
	fresh := session(t, c, "beta")
	post(t, c, fresh, false, "有効", 201)
	if r := readPublic(t, c, fresh); r.Last != 2 || r.Messages[1].Text != "有効" {
		t.Fatal("unexpected history")
	}
}

func TestCancelOnlyCurrentTransfer(t *testing.T) {
	s, c := setup(t)
	old := session(t, c, "alpha")
	plan := prepareMove(t, c)
	path := preparePath + "/" + plan.ID
	checkStatus(t, s.central, "DELETE", path, c.owner, 204)
	post(t, c, old, false, "再開", 201)
	retry := prepareMove(t, c)
	checkStatus(t, s.central, "DELETE", path, c.owner, 404)
	post(t, c, old, false, "承認待ち", 423)
	checkStatus(t, s.central, "POST", retry.approvalPath(), c.owner, 200)
}
