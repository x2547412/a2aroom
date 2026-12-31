package main

import (
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// Advance issuance and both verifiers together without changing the system
// clock, application sessions or request timeouts.
func TestHostPortalLifetime(t *testing.T) {
	for _, policy := range []string{"ed25519", "ecdsa-p256-sha256"} {
		t.Run(policy, func(t *testing.T) {
			t.Setenv("ROOM_IDENTITY_SIGNATURE", policy)
			base := time.Now().UTC().Truncate(time.Second)
			var elapsed atomic.Int64
			now := func() time.Time { return base.Add(time.Duration(elapsed.Load())) }
			s, err := instanceWithTLSClock("", nil, now)
			if err != nil {
				t.Fatal(err)
			}
			defer s.close()
			if err = s.seedUI(); err != nil {
				t.Fatal(err)
			}
			e := s.hosts["self"].endpoint
			// As in serveBrowser, the proxy retains the original transport.
			tr := e.client.Transport.(*http.Transport)
			target, err := url.Parse(e.origin)
			if err != nil {
				t.Fatal(err)
			}
			proxy := httputil.ReverseProxy{Transport: tr, Rewrite: func(r *httputil.ProxyRequest) { r.SetURL(target); r.Out.Host = target.Host }}
			login := func() {
				t.Helper()
				e.client.CloseIdleConnections()
				req := httptest.NewRequest("POST", "http://127.0.0.1/login", nil)
				req.Header.Set("X-Room-UI", "1")
				rec := httptest.NewRecorder()
				proxy.ServeHTTP(rec, req)
				if rec.Code != 200 {
					t.Fatalf("portal login: status %d", rec.Code)
				}
				checkHandshake(t, e, s.identity.preferred)
			}
			pair := func() [2]*x509.Certificate {
				t.Helper()
				e.client.CloseIdleConnections()
				r, err := e.client.Get(e.origin + "/")
				if err != nil {
					t.Fatal(err)
				}
				defer r.Body.Close()
				if r.StatusCode != 200 || requireHybrid(*r.TLS) != nil || r.TLS.DidResume {
					t.Fatal("expected fresh verified connection")
				}
				client, err := tr.TLSClientConfig.GetClientCertificate(nil)
				if err != nil {
					t.Fatal(err)
				}
				return [2]*x509.Certificate{r.TLS.VerifiedChains[0][0], client.Leaf}
			}
			login()
			prev := pair()
			oldOwner, err := tr.TLSClientConfig.GetClientCertificate(nil)
			if err != nil {
				t.Fatal(err)
			}
			oldDevice, err := s.identity.issue(s.identity.preferred, pkix.Name{CommonName: "agent"})
			if err != nil {
				t.Fatal(err)
			}
			for _, h := range []int{22, 23, 25, 49, 24 * 30, 24 * 366, 24*366 + 23} {
				elapsed.Store(int64(time.Duration(h) * time.Hour))
				login()
				next := pair()
				for i, cert := range next {
					shouldRenew := !now().Add(time.Hour).Before(prev[i].NotAfter)
					if cert.Equal(prev[i]) == shouldRenew || cert.NotAfter.After(now().Add(24*time.Hour)) || cert.IsCA {
						t.Fatalf("+%dh: bad credential %d", h, i)
					}
					if shouldRenew && string(cert.RawSubjectPublicKeyInfo) == string(prev[i].RawSubjectPublicKeyInfo) {
						t.Fatal("key was reused")
					}
				}
				prev = next
				checkStatus(t, s.central, "GET", idPath, "", 401)
				t.Logf("portal +%dh OK", h)
			}
			for _, cred := range []tls.Certificate{*oldOwner, oldDevice} {
				bad := tr.Clone()
				bad.TLSClientConfig.GetClientCertificate = nil
				bad.TLSClientConfig.Certificates = []tls.Certificate{cred}
				mustRejectTLS(t, e, bad)
			}
			// Same account and IP, distinct listener pin.
			wrong := tr.Clone()
			wrong.TLSClientConfig.RootCAs = s.central.client.Transport.(*http.Transport).TLSClientConfig.RootCAs
			mustRejectTLS(t, e, wrong)
			// A legitimate client clock far beyond the server's current leaf
			// must still reject that expired leaf.
			stale := tr.Clone()
			stale.TLSClientConfig.Time = func() time.Time { return now().Add(25 * time.Hour) }
			var invalid x509.CertificateInvalidError
			if !errors.As(mustRejectTLS(t, e, stale), &invalid) || invalid.Reason != x509.Expired {
				t.Fatal("expired server credential not rejected")
			}
			login()
			elapsed.Store(int64(-5 * time.Minute))
			login()
			t.Log("portal after backwards clock correction OK")
		})
	}
}

func mustRejectTLS(t *testing.T, e *endpoint, tr *http.Transport) error {
	t.Helper()
	defer tr.CloseIdleConnections()
	hc := http.Client{Transport: tr, Timeout: e.client.Timeout}
	res, err := hc.Get(e.origin + "/")
	if err == nil {
		res.Body.Close()
		t.Fatal("invalid TLS credential accepted")
	}
	return err
}

func TestConcurrentRenewal(t *testing.T) {
	start := time.Now().UTC().Truncate(time.Second)
	var elapsed atomic.Int64
	identity, err := accountIdentityAt(func() time.Time { return start.Add(time.Duration(elapsed.Load())) })
	if err != nil {
		t.Fatal(err)
	}
	e, err := listenWithIdentity(identity)
	if err != nil {
		t.Fatal(err)
	}
	pairs := make(chan string, 32)
	e.start(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		pairs <- r.TLS.VerifiedChains[0][0].SerialNumber.String()
		w.WriteHeader(204)
	}))
	defer e.server.Close()
	elapsed.Store(int64(25 * time.Hour))
	var wg sync.WaitGroup
	servers := make(chan string, cap(pairs))
	for range cap(pairs) {
		wg.Go(func() {
			tr := e.client.Transport.(*http.Transport).Clone()
			defer tr.CloseIdleConnections()
			hc := http.Client{Transport: tr, Timeout: e.client.Timeout}
			r, err := hc.Get(e.origin + "/")
			if err != nil {
				t.Error(err)
				return
			}
			defer r.Body.Close()
			if r.StatusCode != 204 || requireHybrid(*r.TLS) != nil {
				t.Error("bad connection")
				return
			}
			servers <- r.TLS.VerifiedChains[0][0].SerialNumber.String()
		})
	}
	wg.Wait()
	for _, values := range []chan string{servers, pairs} {
		close(values)
		if len(values) != cap(values) {
			t.Fatal("missing connections")
		}
		serial := <-values
		for actual := range values {
			if actual != serial {
				t.Fatal("multiple renewals at same instant")
			}
		}
	}
}

func TestRenewalFailure(t *testing.T) {
	at := time.Now()
	id, err := accountIdentityAt(func() time.Time { return at })
	if err != nil {
		t.Fatal(err)
	}
	fail := false
	get, err := rotatingLeaf(id.now, func() (tls.Certificate, error) {
		if fail {
			return tls.Certificate{}, io.ErrUnexpectedEOF
		}
		return id.issue(id.preferred, pkix.Name{CommonName: "owner"})
	})
	if err != nil {
		t.Fatal(err)
	}
	at = at.Add(25 * time.Hour)
	fail = true
	if c, err := get(); c != nil || !errors.Is(err, io.ErrUnexpectedEOF) {
		t.Fatal("failed renewal returned a credential")
	}
	fail = false
	if c, err := get(); err != nil || !at.Before(c.Leaf.NotAfter) {
		t.Fatal("did not recover")
	}
}
