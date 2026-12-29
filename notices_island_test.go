//go:build island

package main

import (
	"bytes"
	"crypto/ecdh"
	"crypto/rand"
	"encoding/base64"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	webpush "github.com/SherClockHolmes/webpush-go"
)

func TestIndependentDeliveryIsolation(t *testing.T) {
	for _, mode := range []string{"unset", "rejected", "blocked"} {
		t.Run(mode, func(t *testing.T) {
			n, err := openNotices(filepath.Join(t.TempDir(), "config"), "aki", "garden.localhost")
			if err != nil {
				t.Fatal(err)
			}
			got := make(chan string, 10)
			release := make(chan struct{})
			server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				b, err := io.ReadAll(r.Body)
				if err != nil || bytes.Contains(b, []byte("sensitive")) {
					t.Error("unexpected body")
				}
				switch r.URL.Path {
				case "/mail":
					got <- "mail"
					if mode == "blocked" {
						<-release
					}
					w.WriteHeader(503)
				case "/webhook":
					if !bytes.Contains(b, []byte(`"event":"mention"`)) {
						t.Error("missing metadata")
					}
					got <- "webhook"
				case "/push":
					if r.Method != "POST" || r.Header.Get("Content-Encoding") != "aes128gcm" || !strings.HasPrefix(r.Header.Get("Authorization"), "vapid ") || len(b) < 100 || bytes.Contains(b, []byte("mention")) {
						t.Error("expected encrypted Web Push")
					}
					got <- "push"
					w.WriteHeader(201)
				default:
					t.Error("unexpected path")
				}
			}))
			defer server.Close()
			defer close(release)
			n.client.Transport = server.Client().Transport
			subkey, err := ecdh.P256().GenerateKey(rand.Reader)
			if err != nil {
				t.Fatal(err)
			}
			enc := base64.RawURLEncoding.EncodeToString
			n.subscription = &webpush.Subscription{Endpoint: server.URL + "/push", Keys: webpush.Keys{P256dh: enc(subkey.PublicKey().Bytes()), Auth: enc([]byte(token())[:16])}}
			cfg := deliverySettings{Webhook: server.URL + "/webhook"}
			if mode != "unset" {
				cfg.Recipient = "me@example.invalid"
				cfg.API = apiSettings{server.URL + "/mail", token(), "from@example.invalid"}
			}
			if err = n.save(cfg); err != nil {
				t.Fatal(err)
			}
			s, err := instanceWithNotices("http://garden.localhost", n)
			if err != nil {
				t.Fatal(err)
			}
			defer s.close()
			if err = s.seedUI(); err != nil {
				t.Fatal(err)
			}
			c := s.newClient()
			c.scope = roomScope("studio", "self")
			g, err := c.connect(c.idPath)
			if err != nil {
				t.Fatal(err)
			}
			done := make(chan error, 1)
			go func() { out := compose("@aki sensitive"); done <- out.send(c, g, true) }()
			select {
			case err := <-done:
				if err != nil {
					t.Fatal(err)
				}
			case <-time.After(3 * time.Second):
				t.Fatal("posting stalled")
			}
			seen := map[string]bool{}
			for !seen["webhook"] || !seen["push"] || (mode != "unset" && !seen["mail"]) {
				select {
				case name := <-got:
					seen[name] = true
				case <-time.After(3 * time.Second):
					t.Fatal("missing delivery", seen)
				}
			}
			n.mu.Lock()
			defer n.mu.Unlock()
			if seen["mail"] == (mode == "unset") || len(n.items) != 1 || n.items[0].Sequence != 2 {
				t.Fatal("channel mismatch")
			}
			t.Log("PASS posted, in-app mention, encrypted push and webhook received")
		})
	}
}

func TestIslandNoticePrivacy(t *testing.T) {
	n, err := openNotices(filepath.Join(t.TempDir(), "config"), "aki", "garden.localhost")
	if err != nil {
		t.Fatal(err)
	}
	for _, kind := range []string{"invite", "dm", "sealed", "unknown"} {
		n.posted(kind, "studio", 1, "@aki sensitive")
	}
	for _, text := range []string{"@akiko", "other@aki", "@aki@elsewhere.localhost"} {
		n.posted("public", "studio", 1, text)
	}
	if len(n.items) != 0 {
		t.Fatal("unexpected notice")
	}
	n.posted("public", "studio", 1, "@aki@garden.localhost hello")
	if len(n.items) != 1 {
		t.Fatal("qualified mention missing")
	}
	for _, endpoint := range []string{"http://example.invalid", "https://user@example.invalid", "https://example.invalid/?key=1"} {
		if (deliverySettings{Recipient: "to@example.invalid", API: apiSettings{endpoint, token(), "from@example.invalid"}}).valid() {
			t.Fatal("unsafe endpoint")
		}
	}
	a := smtpSettings{Host: "localhost", Port: 587, Encryption: "starttls", Username: "operator", Password: token(), From: "from@example.invalid"}
	c := deliverySettings{Recipient: "to@example.invalid", SMTP: a}
	if !c.valid() {
		t.Fatal("valid configuration")
	}
	c.SMTP.Password = ""
	c.SMTP.Host = "changed.invalid"
	c.retain(deliverySettings{SMTP: a})
	if c.valid() || c.SMTP.Password != "" {
		t.Fatal("password reused across hosts")
	}
}
