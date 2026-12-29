package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func buildMLS(t *testing.T) {
	t.Helper()
	build := exec.Command("cargo", "build", "--locked", "--manifest-path", "mls/Cargo.toml")
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("OpenMLS build: %v %s", err, out)
	}
}

func TestInviteMLS(t *testing.T) {
	buildMLS(t)
	for _, host := range []string{"", "beta"} {
		label := host
		if label == "" {
			label = "default"
		}
		t.Run(label, func(t *testing.T) { verifyInvite(t, host) })
	}
}
func verifyInvite(t *testing.T, host string) {
	var serverLog bytes.Buffer
	oldLog := log.Writer()
	log.SetOutput(&serverLog)
	t.Cleanup(func() { log.SetOutput(oldLog) })
	s, c := setup(t)
	private, err := c.create(creation{ID: "private-group", Host: host, Visibility: "invite"})
	if err != nil {
		t.Fatal(err)
	}
	expected := host
	if expected == "" {
		expected = "alpha"
	}
	var placement creation
	if err = c.central("GET", private.idPath, &placement); err != nil || placement.Host != expected || placement.Visibility != "invite" {
		t.Fatal("wrong placement", err)
	}
	checkStatus(t, s.central, "GET", private.publicPath, c.owner, 404)
	var i invitation
	if err := c.central("POST", private.idPath+"/invite/session", &i); err != nil || i.ID == "" {
		t.Fatal("invite session", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	var logs []*bytes.Buffer
	var devices []*device
	defer func() {
		for j, d := range devices {
			if err := d.close(); err != nil {
				t.Errorf("device %s: %v", d.name, err)
			}
			if logs[j].Len() != 0 {
				t.Errorf("device %s emitted diagnostics (%d bytes)", d.name, logs[j].Len())
			}
		}
	}()
	root := t.TempDir()
	if err := os.Mkdir(filepath.Join(root, i.ID), 0700); err != nil {
		t.Fatal(err)
	}
	start := func(name string) *device {
		log := new(bytes.Buffer)
		d, err := newDevice(ctx, root, i.ID, name, true, log)
		if err != nil {
			t.Fatal(err)
		}
		logs = append(logs, log)
		devices = append(devices, d)
		return d
	}
	owner, reader, removed, outside := start("owner"), start("reader"), start("removed"), start("outside")
	group := membership{owner: owner, members: make(map[string]*device)}
	call := func(d *device, op string, data []byte) response {
		t.Helper()
		result, err := d.call(op, "", data)
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	change := func(d *device, approve bool, epoch uint64) response {
		t.Helper()
		result, err := group.change(d, approve)
		if err != nil {
			t.Fatal(err)
		}
		if result.Epoch != epoch || result.Suite != "MLS_256_XWING_CHACHA20POLY1305_SHA256_Ed25519" {
			t.Fatalf("epoch %d suite %s", result.Epoch, result.Suite)
		}
		t.Logf("device=%s approved=%t epoch=%d suite=%s", d.name, approve, result.Epoch, result.Suite)
		return result
	}
	request := func(e *endpoint, method, path, auth string, body []byte, want int) []byte {
		t.Helper()
		res, err := e.send(ctx, method, path, auth, bytes.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		if res.StatusCode != want || res.TLS.CurveID != tls.X25519MLKEM768 || res.TLS.Version != tls.VersionTLS13 {
			t.Fatalf("%s HTTP %d TLS %v", method, res.StatusCode, res.TLS.CurveID)
		}
		data, err := io.ReadAll(res.Body)
		if err != nil {
			t.Fatal(err)
		}
		return data
	}
	var frames [][]byte
	send := func(plain []byte) []byte {
		t.Helper()
		wire, err := group.seal(plain)
		if err != nil {
			t.Fatal(err)
		}
		request(s.relay, "POST", i.path(), i.Token, wire, 201)
		data := request(s.relay, "GET", i.path(), i.Token, nil, 200)
		n := len(frames)
		if err := json.Unmarshal(data, &frames); err != nil || len(frames) != n+1 || !bytes.Equal(frames[n], wire) {
			t.Fatal("delivery mismatch", err)
		}
		return frames[n]
	}
	receive := func(d *device, wire, plain []byte, denied string) {
		t.Helper()
		r := call(d, "receive", wire)
		if !bytes.Equal(r.Data, plain) || r.Denied != denied {
			t.Fatalf("%s unexpected receive status %q", d.name, r.Denied)
		}
	}
	first, second, third := []byte(token()), []byte(token()), []byte(token())
	request(s.relay, "GET", i.path(), "", nil, 401)
	request(s.relay, "POST", i.path(), i.Token, first, 400)
	call(outside, "package", nil)
	added := change(reader, true, 1)
	if call(outside, "join", added.Welcome).Denied != "no_matching_key_package" {
		t.Fatal("unauthorized welcome")
	}
	history := send(first)
	receive(reader, history, first, "")
	receive(outside, history, nil, "not_joined")
	change(removed, true, 2)
	receive(removed, history, nil, "different_epoch")
	current := send(second)
	receive(reader, current, second, "")
	receive(removed, current, second, "")
	receive(outside, current, nil, "not_joined")
	removal := change(removed, false, 3)
	next := send(third)
	receive(reader, next, third, "")
	// Attempt with retained epoch-2 keys first, then with the removal applied.
	receive(removed, next, nil, "different_epoch")
	if result := call(removed, "receive", removal.Commit); result.Active || result.Epoch != 3 {
		t.Fatal("removal commit failed")
	}
	receive(removed, next, nil, "removed")
	receive(outside, next, nil, "not_joined")
	request(s.relay, "POST", i.path(), i.Token, current, 409)
	mcpResult := checkLegacyMCP(t, ctx, s, i.ID)
	post(t, c, session(t, c, "alpha"), false, "public-control", http.StatusCreated)
	s.feeds.collect("unknown", third)
	if len(s.feeds.ranking) != 1 || len(s.feeds.search) != 1 || s.feeds.ranking[0] != "public-control" || s.feeds.search[0] != "public-control" {
		t.Fatal("public allowlist")
	}
	entry := s.catalog.lookup(i.ID)
	box := &entry.hosts[expected].inbox
	if len(entry.hosts[private.target].inbox.frames) != 0 {
		t.Fatal("wrong inbox")
	}
	checkStatus(t, c.trusted[private.target], "GET", i.path(), i.Token, 401)
	checkStatus(t, c.trusted[expected], "GET", i.path(), i.Token, 200)
	if len(box.frames) != 3 || len(box.audit) != 3 {
		t.Fatal("unexpected host state")
	}
	state, err := json.Marshal([]any{entry.invite, entry.current, entry.hosts["alpha"].data, entry.hosts["beta"].data, s.current, s.hosts["alpha"].data, s.hosts["beta"].data, box.frames, box.audit, s.feeds.ranking, s.feeds.search})
	if err != nil {
		t.Fatal(err)
	}
	for _, buf := range append(frames, state, mcpResult, serverLog.Bytes()) {
		for _, plain := range [][]byte{first, second, third} {
			if bytes.Contains(buf, plain) || bytes.Contains(buf, []byte(base64.StdEncoding.EncodeToString(plain))) {
				t.Fatal("plaintext marker found")
			}
		}
	}
	t.Log("3 encrypted deliveries, 3 audit records, public-only ranking/search, MCP explicit error")
}

type authTransport struct {
	transport http.RoundTripper
	bearer    string
}

func (a authTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	req := r.Clone(r.Context())
	req.Header.Set("Authorization", "Bearer "+a.bearer)
	return a.transport.RoundTrip(req)
}

func checkLegacyMCP(t *testing.T, ctx context.Context, s *stage, id string) []byte {
	t.Helper()
	hc := *s.central.client
	hc.Transport = authTransport{hc.Transport, s.ownerToken}
	legacy := mcp.NewClient(&mcp.Implementation{Name: "no-mls", Version: "0.1"}, nil)
	session, err := legacy.Connect(ctx, &mcp.StreamableClientTransport{HTTPClient: &hc, Endpoint: s.central.origin + "/mcp", DisableStandaloneSSE: true}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer session.Close()
	reply, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "read_room", Arguments: map[string]string{"room_id": id}})
	if err != nil {
		t.Fatal(err)
	}
	if !reply.IsError || len(reply.Content) != 1 || reply.StructuredContent != nil {
		t.Fatal("expected MCP tool error only")
	}
	msg, ok := reply.Content[0].(*mcp.TextContent)
	if !ok || msg.Text != "暗号化非対応" {
		t.Fatal("missing MCP error")
	}
	data, err := json.Marshal(reply)
	if err != nil {
		t.Fatal(err)
	}
	return data
}
