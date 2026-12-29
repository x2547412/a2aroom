package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"testing"
	"time"
)

func putConfig(t *testing.T, h *host, path string, value any) {
	t.Helper()
	data, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	res, err := h.send(t.Context(), "PUT", path, h.operator, bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != 204 && res.StatusCode != 200 {
		t.Fatalf("configuration HTTP %d", res.StatusCode)
	}
}

func TestHostSelection(t *testing.T) {
	s, root := setup(t)
	for _, tc := range []struct{ id, host, want string }{{"regular", "", "alpha"}, {"borrowed", "beta", "beta"}} {
		t.Run(tc.id, func(t *testing.T) {
			c, err := root.create(creation{ID: tc.id, Host: tc.host})
			if err != nil {
				t.Fatal(err)
			}
			g, err := c.connect(c.publicPath)
			if err != nil || g.Route.Host != tc.want || g.Account != "demo-owner" {
				t.Fatal("wrong placement", err)
			}
			var byID route
			if err = c.central("GET", c.idPath, &byID); err != nil || byID != g.Route {
				t.Fatal("discovery", err)
			}
			checkStatus(t, c.trusted[c.target], "GET", c.idPath, g.Token, 401)
			for j, viaRelay := range []bool{false, true} {
				p := compose(tc.id)
				if err = p.send(c, g, viaRelay); err != nil || p.sequence != j+1 {
					t.Fatal("post", err)
				}
				r, moved, err := c.read(g, !viaRelay)
				if err != nil || moved != nil || r.Last != j+1 || r.Messages[j].Text != tc.id || r.Roles[g.Account] != "owner" {
					t.Fatal("read", err)
				}
			}
			h := s.hosts[tc.want]
			checkStatus(t, h.endpoint, "PUT", c.stopPath, h.operator, 204)
			pending := compose("pending")
			if err = pending.send(c, g, true); err == nil || pending.state != unsent {
				t.Fatal("stop not enforced")
			}
			checkStatus(t, h.endpoint, "DELETE", c.stopPath, h.operator, 204)
			if err = pending.send(c, g, false); err != nil {
				t.Fatal(err)
			}
			putConfig(t, h, c.evictionPath, departure{Deadline: time.Now().Add(time.Hour), Reason: "設備更新"})
			path := filepath.Join(t.TempDir(), "export")
			if _, err = c.backup(g, path); err != nil {
				t.Fatal(err)
			}
			plan, err := c.restore(path)
			if err != nil {
				t.Fatal(err)
			}
			checkStatus(t, s.central, "POST", plan.approvalPath(), c.owner, 200)
			moved, err := c.reconnect(g)
			if err != nil || moved.Host != c.target || moved.Last != 3 || moved.ID != tc.id || moved.Roles[g.Account] != "owner" {
				t.Fatal("restored incorrectly", err)
			}
		})
	}
	if len(s.feeds.search) != 6 || len(s.feeds.ranking) != 6 {
		t.Fatal("public indexing")
	}
}

func TestAdmissionRefusal(t *testing.T) {
	s, c := setup(t)
	b := s.hosts["beta"]
	checkStatus(t, s.central, "POST", "/rooms", "", 401)
	checkStatus(t, s.central, "POST", "/rooms", b.operator, 401)
	checkStatus(t, b.endpoint, "PUT", "/admission", s.hosts["alpha"].operator, 401)
	checkStatus(t, b.endpoint, "POST", "/admission", c.owner, 401)
	deny := func(spec creation, want rejection) {
		t.Helper()
		_, err := c.create(spec)
		var result *rejection
		if !errors.As(err, &result) || *result != want {
			t.Fatalf("want %v got %v", want, err)
		}
		t.Log(result)
		if s.catalog.lookup(spec.ID) != nil {
			t.Fatal("unwanted registration")
		}
		checkStatus(t, s.central, "GET", "/ids/"+spec.ID, c.owner, 404)
		checkStatus(t, s.central, "GET", "/rooms/"+spec.ID, c.owner, 404)
	}
	putConfig(t, b, "/admission", policy{Refusal: "新規受付を休止中"})
	spec := creation{ID: "retry", Host: "beta"}
	deny(spec, rejection{403, "beta", "policy_refused", "新規受付を休止中"})
	deny(creation{ID: "private", Host: "beta", Visibility: "invite"}, rejection{403, "beta", "policy_refused", "新規受付を休止中"})
	deny(creation{ID: "not-listed", Host: "unknown"}, rejection{404, "unknown", "unknown_host", "未登録のホストです"})
	putConfig(t, b, "/admission", policy{Limit: 1})
	accepted, err := c.create(spec)
	if err != nil {
		t.Fatal(err)
	}
	deny(creation{ID: "overflow", Host: "beta"}, rejection{507, "beta", "capacity_exceeded", "空き容量がありません"})
	putConfig(t, s.hosts["alpha"], "/admission", policy{Refusal: "休止"})
	deny(creation{ID: "default-denied"}, rejection{403, "alpha", "policy_refused", "休止"})
	g, err := accepted.connect(accepted.idPath)
	if err != nil || g.Route.Host != "beta" {
		t.Fatal("existing room changed", err)
	}
	if err = compose("test").send(accepted, g, true); err != nil {
		t.Fatal(err)
	}
	if err = b.server.Close(); err != nil {
		t.Fatal(err)
	}
	deny(creation{ID: "offline", Host: "beta"}, rejection{502, "beta", "host_unavailable", "ホストの受け入れを確認できません"})
}

func TestConcurrentAdmission(t *testing.T) {
	for _, duplicate := range []bool{true, false} {
		s, c := setup(t)
		if !duplicate {
			putConfig(t, s.hosts["beta"], "/admission", policy{Limit: 1})
		}
		results := make(chan error, 8)
		for i := range 8 {
			spec := creation{ID: fmt.Sprintf("room-%d", i), Host: "beta"}
			if duplicate {
				spec.ID = "same"
				if i%2 == 0 {
					spec.Host = ""
				}
			}
			go func() { _, err := c.create(spec); results <- err }()
		}
		accepted := 0
		for range 8 {
			err := <-results
			if err == nil {
				accepted++
				continue
			}
			var denied *rejection
			if !errors.As(err, &denied) || (duplicate && denied.Status != 409) || (!duplicate && denied.Status != 507) {
				t.Fatal("unexpected refusal", err)
			}
		}
		if accepted != 1 {
			t.Fatalf("%d accepted", accepted)
		}
	}
}

func TestRoomIsolation(t *testing.T) {
	s, c := setup(t)
	one, err := c.create(creation{ID: "first"})
	if err != nil {
		t.Fatal(err)
	}
	two, err := c.create(creation{ID: "second"})
	if err != nil {
		t.Fatal(err)
	}
	g1, err := one.connect(one.idPath)
	if err != nil {
		t.Fatal(err)
	}
	g2, err := two.connect(two.idPath)
	if err != nil {
		t.Fatal(err)
	}
	checkStatus(t, c.trusted[official], "GET", two.idPath, g1.Token, 401)
	checkStatus(t, s.relay, "GET", "/alpha"+one.idPath, g2.Token, 401)
	putConfig(t, s.hosts["beta"], "/admission", policy{Refusal: "休止"})
	checkStatus(t, s.central, "POST", one.preparePath, c.owner, 403)
	if err = compose("first").send(one, g1, true); err != nil {
		t.Fatal(err)
	}
	putConfig(t, s.hosts["beta"], "/admission", policy{})
	var plan migration
	if err = one.central("POST", one.preparePath, &plan); err != nil {
		t.Fatal(err)
	}
	checkStatus(t, s.central, "POST", plan.approvalPath(), c.owner, 200)
	if r, err := one.reconnect(g1); err != nil || r.Host != "beta" || r.Last != 1 {
		t.Fatal("migration", err)
	}
	if r := readPublic(t, two, g2); r.Host != "alpha" || r.Last != 0 {
		t.Fatal("other room affected")
	}
}
