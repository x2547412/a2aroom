package main

import (
	"crypto/tls"
	"net"
	"net/http"
	"testing"
)

func setup(t *testing.T) (*stage, client) {
	t.Helper()
	s, err := newStage()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.close)
	return s, s.newClient()
}

func checkStatus(t *testing.T, e *endpoint, method, path, secret string, want int) {
	t.Helper()
	res, err := e.request(t.Context(), method, path, secret)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != want || res.Header.Get("Location") != "" || res.Header.Get("Cache-Control") != "no-store" {
		t.Fatalf("%s %s: expected %d without redirect or caching, got %d", method, path, want, res.StatusCode)
	}
	if res.TLS == nil || res.TLS.Version != tls.VersionTLS13 || res.TLS.CurveID != tls.X25519MLKEM768 || len(res.TLS.VerifiedChains) == 0 {
		t.Fatal("expected verified hybrid TLS")
	}
}

func TestPrivateStage(t *testing.T) {
	s, c := setup(t)
	for _, e := range []*endpoint{s.central, s.relay, c.trusted["alpha"], c.trusted["beta"]} {
		if !e.listener.Addr().(*net.TCPAddr).IP.IsLoopback() {
			t.Fatal("unexpected transport")
		}
		if e != s.relay {
			checkStatus(t, e, "GET", idPath, "", 401)
		}
	}
	checkStatus(t, s.central, "POST", idPath+"/switch/beta", "wrong", 401)
	checkStatus(t, s.central, "GET", "/ids/unknown", c.owner, 404)
	checkStatus(t, s.central, "GET", publicPath, c.owner, 200)
	g, err := c.connect(idPath)
	if err != nil || g.Route.Host != "alpha" {
		t.Fatal("unauthorized switch or missing room", err)
	}
	checkStatus(t, s.relay, "GET", "/alpha"+idPath, "", 401)
	checkStatus(t, s.relay, "GET", "/alpha"+idPath, g.Token, 200)
	checkStatus(t, c.trusted["alpha"], "GET", idPath, c.owner, 401)
	checkStatus(t, c.trusted["alpha"], "GET", idPath, g.Token, 200)
	checkStatus(t, s.central, "POST", idPath+"/switch/beta", g.Token, 401)
}

func TestAddressAndReconnection(t *testing.T) {
	s, c := setup(t)
	resolve := func(name string) grant {
		t.Helper()
		g, err := c.connect(publicPath)
		if err != nil {
			t.Fatal(err)
		}
		var byID route
		if err := c.central("GET", idPath, &byID); err != nil {
			t.Fatal(err)
		}
		if g.Route != byID || byID.Host != name || byID.RoomID != roomID {
			t.Fatal("directory mismatch")
		}
		for _, relay := range []bool{false, true} {
			data, n, err := c.read(g, relay)
			if err != nil || n != nil || data.Host != name || len(data.Messages) != 1 {
				t.Fatal("public room unavailable", err)
			}
		}
		return g
	}
	old := resolve("alpha")
	var plan migration
	if err := c.central("POST", preparePath, &plan); err != nil {
		t.Fatal(err)
	}
	var next route
	if err := c.central("POST", plan.approvalPath(), &next); err != nil {
		t.Fatal(err)
	}
	for _, relay := range []bool{false, true} {
		_, n, err := c.read(old, relay)
		if err != nil || n == nil || n.Current != next || n.Message == "" {
			t.Fatal("legacy guidance missing", err)
		}
	}
	checkStatus(t, c.trusted["alpha"], "GET", idPath, old.Token, http.StatusGone)
	checkStatus(t, s.central, "POST", idPath+"/session/alpha", c.owner, 404)
	result, err := c.reconnect(old)
	if err != nil || result.Host != "beta" {
		t.Fatal("rediscovery failed", err)
	}
	fresh := resolve("beta")
	if fresh.Route != next || fresh.Route.PublicURL != old.Route.PublicURL || fresh.Route.Direct == old.Route.Direct || fresh.Token == old.Token {
		t.Fatal("invalid handover")
	}
	checkStatus(t, c.trusted["beta"], "GET", idPath, old.Token, 401)
	checkStatus(t, s.relay, "GET", "/beta"+idPath, old.Token, 401)
	checkStatus(t, c.trusted["alpha"], "GET", idPath, fresh.Token, 401)
	checkStatus(t, s.central, "POST", idPath+"/switch/beta", c.owner, 409)
}

func TestRejectMisdirectedConnection(t *testing.T) {
	s, c := setup(t)
	g, err := c.connect(publicPath)
	if err != nil {
		t.Fatal(err)
	}
	g.Route.Direct = c.trusted["beta"].origin + idPath
	if _, _, err := c.read(g, false); err == nil {
		t.Fatal("accepted changed endpoint")
	}
	g.Route = s.address("alpha")
	g.Route.Relay = s.relay.origin + "/beta" + idPath
	if _, _, err := c.read(g, true); err == nil {
		t.Fatal("accepted changed relay")
	}
}

func TestIndependentRoutes(t *testing.T) {
	start := func(origin string) *stage {
		t.Helper()
		s, err := newInstance(origin)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(s.close)
		return s
	}
	a := start("http://garden.localhost:8001")
	b := start("http://pond.localhost:8002")
	c := a.newClient()
	g, err := c.connect(publicPath)
	if err != nil || g.Route.PublicURL != "http://garden.localhost:8001"+publicPath {
		t.Fatal("incorrect local address", err)
	}
	if b.newClient().validate(g.Route) == nil {
		t.Fatal("foreign route accepted")
	}
	checkStatus(t, b.central, "GET", publicPath, c.owner, 401)
	checkStatus(t, b.relay, "GET", "/alpha"+idPath, g.Token, 401)
	var otherLogin string
	if err := c.central("POST", "/login", &otherLogin); err != nil {
		t.Fatal(err)
	}
	checkStatus(t, b.central, "GET", idPath, otherLogin, 401)
	// A peer is also on loopback. Even that destination must be rejected
	// before a connection is established, independently of TLS verification.
	transport := a.central.client.Transport.(*http.Transport)
	conn, err := transport.DialContext(t.Context(), "tcp", b.central.listener.Addr().String())
	if err == nil {
		conn.Close()
		t.Fatal("cross-instance dial allowed")
	}
	if err.Error() != "destination outside this instance" {
		t.Fatal(err)
	}
}
