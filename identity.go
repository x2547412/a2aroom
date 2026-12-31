package main

import (
	"crypto"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"sync"
	"time"
)

// Local enrollment only. Each instance pins its own account issuers at
// bootstrap. Peers cannot add trust anchors by presenting a certificate.
type issuer struct {
	cert   *x509.Certificate
	signer crypto.Signer
}
type accountIdentity struct {
	now       func() time.Time
	preferred tls.SignatureScheme
	roots     *x509.CertPool
	issuers   map[tls.SignatureScheme]issuer
}

func signingKey(scheme tls.SignatureScheme) (crypto.Signer, error) {
	switch scheme {
	case tls.Ed25519:
		_, key, err := ed25519.GenerateKey(rand.Reader)
		return key, err
	case tls.ECDSAWithP256AndSHA256:
		return ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	default:
		return nil, errors.New("unsupported identity signature scheme")
	}
}

func newAccountIdentity() (*accountIdentity, error) {
	return accountIdentityAt(time.Now)
}

func accountIdentityAt(now func() time.Time) (*accountIdentity, error) {
	a := &accountIdentity{now: now, roots: x509.NewCertPool(), issuers: make(map[tls.SignatureScheme]issuer)}
	// An operator policy, not a device enrollment step.
	switch os.Getenv("ROOM_IDENTITY_SIGNATURE") {
	case "", "ed25519":
		a.preferred = tls.Ed25519
	case "ecdsa-p256-sha256":
		a.preferred = tls.ECDSAWithP256AndSHA256
	default:
		return nil, errors.New("unsupported identity signature policy")
	}
	for _, scheme := range []tls.SignatureScheme{tls.Ed25519, tls.ECDSAWithP256AndSHA256} {
		ca, err := newLocalIssuer(scheme, accountName, x509.ExtKeyUsageClientAuth)
		if err != nil {
			return nil, err
		}
		a.roots.AddCert(ca.cert)
		a.issuers[scheme] = ca
	}
	return a, nil
}

// A trust anchor lives only in this process. Its key never leaves memory,
// is restricted to direct leaves of one purpose. A restart
// discards all pins. Only short-lived leaves are sent over the wire.
func newLocalIssuer(scheme tls.SignatureScheme, name string, usage x509.ExtKeyUsage) (issuer, error) {
	key, err := signingKey(scheme)
	if err != nil {
		return issuer{}, err
	}
	ca := &x509.Certificate{
		Subject:               pkix.Name{CommonName: name},
		NotBefore:             time.Unix(0, 0).UTC(),
		NotAfter:              time.Date(9999, 12, 31, 23, 59, 59, 0, time.UTC),
		BasicConstraintsValid: true, IsCA: true, MaxPathLenZero: true,
		KeyUsage: x509.KeyUsageCertSign, ExtKeyUsage: []x509.ExtKeyUsage{usage},
	}
	der, err := x509.CreateCertificate(rand.Reader, ca, ca, key.Public(), key)
	if err != nil {
		return issuer{}, err
	}
	cert, err := x509.ParseCertificate(der)
	if err != nil {
		return issuer{}, err
	}
	return issuer{cert, key}, nil
}

func (a *accountIdentity) issue(scheme tls.SignatureScheme, subject pkix.Name) (tls.Certificate, error) {
	ca, ok := a.issuers[scheme]
	if !ok {
		return tls.Certificate{}, errors.New("unregistered issuer")
	}
	return ca.leaf(scheme, subject, a.now())
}

func (ca issuer) leaf(scheme tls.SignatureScheme, subject pkix.Name, now time.Time) (tls.Certificate, error) {
	key, err := signingKey(scheme)
	if err != nil {
		return tls.Certificate{}, err
	}
	leaf := &x509.Certificate{
		Subject: subject, NotBefore: now.Add(-time.Minute), NotAfter: now.Add(24 * time.Hour),
		KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: ca.cert.ExtKeyUsage,
	}
	if ca.cert.ExtKeyUsage[0] == x509.ExtKeyUsageServerAuth {
		leaf.IPAddresses = []net.IP{net.IPv4(127, 0, 0, 1)}
	}
	der, err := x509.CreateCertificate(rand.Reader, leaf, ca.cert, key.Public(), ca.signer)
	if err != nil {
		return tls.Certificate{}, err
	}
	cert, err := x509.ParseCertificate(der)
	if err != nil {
		return tls.Certificate{}, err
	}
	return tls.Certificate{Certificate: [][]byte{der}, Leaf: cert, PrivateKey: key, SupportedSignatureAlgorithms: []tls.SignatureScheme{scheme}}, nil
}

// Only for the built-in endpoints. Select on every new handshake, even
// after suspend. Never mutate a credential already in use by crypto/tls.
func rotatingLeaf(now func() time.Time, issue func() (tls.Certificate, error)) (func() (*tls.Certificate, error), error) {
	initial, err := issue()
	if err != nil {
		return nil, err
	}
	current := &initial
	var mu sync.Mutex
	return func() (*tls.Certificate, error) {
		mu.Lock()
		defer mu.Unlock()
		at := now()
		if at.Before(current.Leaf.NotBefore) || !at.Add(time.Hour).Before(current.Leaf.NotAfter) {
			next, err := issue()
			if err != nil {
				return nil, err
			}
			current = &next
		}
		return current, nil
	}, nil
}

// Bind a fresh TLS credential to an approved MLS identity. Never replace
// the group's signing key when the login signature policy changes.
func (g *managedGroup) relayFor(s *stage, name string, scheme tls.SignatureScheme) (*endpoint, error) {
	d := g.members[name]
	if name == "owner" {
		d = g.owner
	}
	if g.blocked || d == nil || d.cmd == nil {
		return nil, errors.New("inactive device")
	}
	state, err := d.call("status", "", nil)
	if err != nil {
		return nil, err
	}
	member := state.Members[name]
	owner, err := g.owner.call("status", "", nil)
	if err != nil {
		return nil, err
	}
	if !state.Active || !owner.Active || owner.Epoch != state.Epoch || owner.Members[name] != member || member.Algorithm != tls.Ed25519 {
		return nil, errors.New("unverified MLS membership")
	}
	pub, err := base64.StdEncoding.DecodeString(member.Public)
	if err != nil || len(pub) != ed25519.PublicKeySize {
		return nil, errors.New("invalid MLS public key")
	}
	spki, err := x509.MarshalPKIXPublicKey(ed25519.PublicKey(pub))
	if err != nil {
		return nil, err
	}
	subject := pkix.Name{CommonName: name, Organization: []string{accountName}, OrganizationalUnit: []string{g.id}, SerialNumber: fmt.Sprintf("%x", sha256.Sum256(spki))}
	e := s.relay
	cert, err := s.identity.issue(scheme, subject)
	if err != nil {
		return nil, err
	}
	transport := e.client.Transport.(*http.Transport).Clone()
	// The owner callback takes precedence over Certificates. A device must
	// present its own credential and revalidate membership before renewal.
	transport.TLSClientConfig.GetClientCertificate = nil
	transport.TLSClientConfig.Certificates = []tls.Certificate{cert}
	client := *e.client
	client.Transport = transport
	return &endpoint{origin: e.origin, publicOrigin: e.publicOrigin, client: &client}, nil
}
