package main

import (
	"bytes"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"maps"
	"net/http"
	"testing"
)

func checkHandshake(t *testing.T, e *endpoint, scheme tls.SignatureScheme) {
	t.Helper()
	actual := e.negotiated.Load()
	expected := negotiatedTLS{tls.VersionTLS13, tls.X25519MLKEM768, x509.Ed25519, x509.PureEd25519}
	if scheme == tls.ECDSAWithP256AndSHA256 {
		expected.Key = x509.ECDSA
		expected.Signature = x509.ECDSAWithSHA256
	}
	if actual == nil || *actual != expected {
		t.Fatalf("negotiated %+v want %+v", actual, expected)
	}
	t.Logf("TLS 1.3 %s key=%s signature=%s", actual.Group, actual.Key, actual.Signature)
}

func TestHybridLinks(t *testing.T) {
	for policy, scheme := range map[string]tls.SignatureScheme{"ed25519": tls.Ed25519, "ecdsa-p256-sha256": tls.ECDSAWithP256AndSHA256} {
		t.Run(policy, func(t *testing.T) {
			t.Setenv("ROOM_IDENTITY_SIGNATURE", policy)
			s, c := setup(t)
			g := session(t, c, "alpha")
			checkHandshake(t, s.central, scheme)
			checkStatus(t, s.relay, "GET", "/alpha"+idPath, g.Token, 200)
			checkHandshake(t, s.relay, scheme)
			checkHandshake(t, s.hosts["alpha"].endpoint, scheme)
			for _, name := range []string{"beta", "self"} {
				other, err := c.create(creation{ID: "room-" + name, Host: name})
				if err != nil {
					t.Fatal(err)
				}
				grant, err := other.connect(other.idPath)
				if err != nil {
					t.Fatal(err)
				}
				if _, _, err = other.read(grant, true); err != nil {
					t.Fatal(err)
				}
				checkHandshake(t, s.hosts[name].endpoint, scheme)
			}
		})
	}
}

func TestRejectIncompatibleTLS(t *testing.T) {
	s, _ := setup(t)
	other, _ := setup(t)
	for _, kind := range []string{"classical-only", "missing-client", "foreign-account"} {
		t.Run(kind, func(t *testing.T) {
			tr := s.central.client.Transport.(*http.Transport).Clone()
			defer tr.CloseIdleConnections()
			cfg := tr.TLSClientConfig
			switch kind {
			case "classical-only":
				cfg.CurvePreferences = []tls.CurveID{tls.X25519}
				cfg.VerifyConnection = nil // Exercise the server's own hybrid requirement.
			case "missing-client":
				cfg.GetClientCertificate = nil
				cfg.Certificates = nil
			case "foreign-account":
				cfg.GetClientCertificate = other.central.client.Transport.(*http.Transport).TLSClientConfig.GetClientCertificate
			}
			hc := http.Client{Transport: tr, Timeout: s.central.client.Timeout}
			if res, err := hc.Get(s.central.origin + "/health"); err == nil {
				res.Body.Close()
				t.Fatal("incompatible TLS accepted")
			}
		})
	}
	t.Setenv("ROOM_IDENTITY_SIGNATURE", "unsupported")
	if _, err := newAccountIdentity(); err == nil {
		t.Fatal("unknown policy accepted")
	}
}

func TestSignatureTransition(t *testing.T) {
	buildMLS(t)
	s, c := setup(t)
	root := t.TempDir()
	const id = "transition"
	private, err := c.create(creation{ID: id, Visibility: "invite"})
	if err != nil {
		t.Fatal(err)
	}
	var inbox invitation
	if err = c.central("POST", private.idPath+"/invite/session", &inbox); err != nil {
		t.Fatal(err)
	}
	if epoch, err := deviceDecision(t.Context(), root, id, "approve", "agent"); err != nil || epoch != 1 {
		t.Fatal(epoch, err)
	}
	reopen := func() *managedGroup {
		t.Helper()
		g, err := openGroup(t.Context(), root, id, "")
		if err != nil {
			t.Fatal(err)
		}
		return g
	}
	g := reopen()
	defer func() {
		if g != nil {
			if err := g.close(); err != nil {
				t.Error(err)
			}
		}
	}()
	before, err := g.owner.call("status", "", nil)
	if err != nil || before.Members["agent"].Algorithm != tls.Ed25519 || before.Members["owner"].Algorithm != tls.Ed25519 {
		t.Fatal("missing MLS identity scheme", err)
	}
	t.Logf("MLS suite=%s signer=0x%04x epoch=%d", before.Suite, uint16(before.SignatureAlgorithm), before.Epoch)
	if _, err = g.relayFor(s, "agent", 0); err == nil {
		t.Fatal("unknown scheme accepted")
	}
	if _, err = g.relayFor(s, "outsider", tls.Ed25519); err == nil {
		t.Fatal("outsider enrolled")
	}
	var subject string
	issue := func(scheme tls.SignatureScheme) *endpoint {
		t.Helper()
		e, err := g.relayFor(s, "agent", scheme)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(e.client.CloseIdleConnections)
		cfg := e.client.Transport.(*http.Transport).TLSClientConfig
		if cfg.GetClientCertificate != nil {
			t.Fatal("device inherited automatic owner credential")
		}
		cred := cfg.Certificates[0]
		cert, err := x509.ParseCertificate(cred.Certificate[0])
		if err != nil {
			t.Fatal(err)
		}
		ca := s.identity.issuers[scheme].cert
		if err := cert.CheckSignatureFrom(ca); err != nil {
			t.Fatal(err)
		}
		if err := ca.CheckSignatureFrom(ca); err != nil {
			t.Fatal(err)
		}
		if cert.PublicKeyAlgorithm != ca.PublicKeyAlgorithm || cert.SignatureAlgorithm != ca.SignatureAlgorithm || cert.Subject.CommonName != "agent" || cert.Subject.SerialNumber == "" || ca.Subject.CommonName != accountName {
			t.Fatal("unexpected credential")
		}
		if subject != "" && subject != cert.Subject.String() {
			t.Fatal("identity changed")
		}
		subject = cert.Subject.String()
		return e
	}
	exchange := func(e *endpoint, scheme tls.SignatureScheme, text string) {
		t.Helper()
		// Force a fresh handshake even when returning to the old credential.
		e.client.CloseIdleConnections()
		sealed, err := g.members["agent"].call("seal", "", []byte(text))
		if err != nil {
			t.Fatal(err)
		}
		res, err := e.send(t.Context(), "POST", inbox.path(), inbox.Token, bytes.NewReader(sealed.Data))
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		if res.StatusCode != 201 {
			t.Fatal(res.StatusCode)
		}
		checkHandshake(t, s.relay, scheme)
		frames, err := s.relay.request(t.Context(), "GET", inbox.path(), inbox.Token)
		if err != nil {
			t.Fatal(err)
		}
		defer frames.Body.Close()
		var data [][]byte
		if err = json.NewDecoder(frames.Body).Decode(&data); err != nil || len(data) == 0 {
			t.Fatal("no frames", err)
		}
		received, err := g.owner.call("receive", "", data[len(data)-1])
		if err != nil || string(received.Data) != text || received.Epoch != 1 {
			t.Fatal("delivery failure", err)
		}
	}
	old := issue(tls.Ed25519)
	exchange(old, tls.Ed25519, "before")
	if err = g.close(); err != nil {
		t.Fatal(err)
	}
	g = reopen()
	next := issue(tls.ECDSAWithP256AndSHA256)
	exchange(next, tls.ECDSAWithP256AndSHA256, "after")
	exchange(old, tls.Ed25519, "original credential")
	after, err := g.owner.call("status", "", nil)
	if err != nil || !maps.Equal(before.Members, after.Members) || before.Suite != after.Suite || before.Epoch != after.Epoch {
		t.Fatal("membership changed", err)
	}
	if err = g.close(); err != nil {
		t.Fatal(err)
	}
	if epoch, err := deviceDecision(t.Context(), root, id, "revoke", "agent"); err != nil || epoch != 2 {
		t.Fatal(epoch, err)
	}
	g = reopen()
	if _, err = g.relayFor(s, "agent", tls.ECDSAWithP256AndSHA256); err == nil {
		t.Fatal("revoked device re-enrolled")
	}
}
