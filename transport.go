package main

import (
	"context"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"errors"
	"io"
	"net"
	"net/http"
	"sync/atomic"
	"time"
)

func token() string {
	b := make([]byte, 32)
	rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

func requireHybrid(cs tls.ConnectionState) error {
	if cs.Version != tls.VersionTLS13 || cs.CurveID != tls.X25519MLKEM768 || len(cs.VerifiedChains) == 0 {
		return errors.New("verified hybrid TLS required")
	}
	return nil
}
func hybrid() *tls.Config {
	return &tls.Config{MinVersion: tls.VersionTLS13, VerifyConnection: requireHybrid, CurvePreferences: []tls.CurveID{tls.X25519MLKEM768}}
}

// Each local listener has a separate trust anchor for this run only.
type negotiatedTLS struct {
	Version   uint16
	Group     tls.CurveID
	Key       x509.PublicKeyAlgorithm
	Signature x509.SignatureAlgorithm
}
type endpoint struct {
	negotiated           *atomic.Pointer[negotiatedTLS]
	origin, publicOrigin string
	listener             net.Listener
	server               *http.Server
	client               *http.Client
}

func listen() (*endpoint, error) {
	identity, err := newAccountIdentity()
	if err != nil {
		return nil, err
	}
	return listenWithIdentity(identity)
}

func listenWithIdentity(identity *accountIdentity) (*endpoint, error) {
	now := identity.now
	ca, err := newLocalIssuer(tls.Ed25519, "loopback", x509.ExtKeyUsageServerAuth)
	if err != nil {
		return nil, err
	}
	server, err := rotatingLeaf(now, func() (tls.Certificate, error) {
		return ca.leaf(tls.Ed25519, pkix.Name{}, now())
	})
	if err != nil {
		return nil, err
	}
	subject := pkix.Name{CommonName: "owner", Organization: []string{accountName}}
	owner, err := rotatingLeaf(now, func() (tls.Certificate, error) {
		return identity.issue(identity.preferred, subject)
	})
	if err != nil {
		return nil, err
	}
	serverTLS, clientTLS := hybrid(), hybrid()
	serverTLS.Time, clientTLS.Time = now, now
	// An IP address sends no SNI. Leave Certificates empty so the
	// server consults the callback on each new connection.
	serverTLS.GetCertificate = func(*tls.ClientHelloInfo) (*tls.Certificate, error) { return server() }
	clientTLS.GetClientCertificate = func(*tls.CertificateRequestInfo) (*tls.Certificate, error) { return owner() }
	serverTLS.ClientAuth = tls.RequireAndVerifyClientCert
	serverTLS.ClientCAs = identity.roots
	negotiated := new(atomic.Pointer[negotiatedTLS])
	serverTLS.VerifyConnection = func(cs tls.ConnectionState) error {
		if err := requireHybrid(cs); err != nil {
			return err
		}
		leaf := cs.VerifiedChains[0][0]
		negotiated.Store(&negotiatedTLS{cs.Version, cs.CurveID, leaf.PublicKeyAlgorithm, leaf.SignatureAlgorithm})
		return nil
	}
	clientTLS.RootCAs = x509.NewCertPool()
	clientTLS.RootCAs.AddCert(ca.cert)
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	return &endpoint{negotiated: negotiated,
		origin: "https://" + ln.Addr().String(), publicOrigin: "https://" + ln.Addr().String(),
		listener: tls.NewListener(ln, serverTLS),
		server:   &http.Server{ReadTimeout: 5 * time.Second, WriteTimeout: 10 * time.Second, IdleTimeout: 30 * time.Second},
		client: &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{TLSClientConfig: clientTLS,
			DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
				if address != ln.Addr().String() {
					return nil, errors.New("destination outside this instance")
				}
				return (&net.Dialer{}).DialContext(ctx, "tcp4", address)
			}},
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
	}, nil
}

func (e *endpoint) start(handler http.Handler) {
	e.server.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		handler.ServeHTTP(w, r)
	})
	go func() {
		if err := e.server.Serve(e.listener); err != nil && err != http.ErrServerClosed {
			panic(err)
		}
	}()
}

func (e *endpoint) request(ctx context.Context, method, path, bearer string) (*http.Response, error) {
	return e.send(ctx, method, path, bearer, nil)
}
func (e *endpoint) send(ctx context.Context, method, path, bearer string, body io.Reader) (*http.Response, error) {
	return e.sendPostID(ctx, method, path, bearer, body, "")
}
func (e *endpoint) sendPostID(ctx context.Context, method, path, bearer string, body io.Reader, key string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, method, e.origin+path, body)
	if err != nil {
		return nil, err
	}
	if key != "" {
		req.Header.Set("Idempotency-Key", key)
	}
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	return e.client.Do(req)
}
