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
	"net/http"
	"os"
	"time"
)

// Local enrollment only. Each instance pins its own account issuers at
// bootstrap. Peers cannot add trust anchors by presenting a certificate.
type issuer struct {
	cert   *x509.Certificate
	signer crypto.Signer
}
type accountIdentity struct {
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
	a := &accountIdentity{roots: x509.NewCertPool(), issuers: make(map[tls.SignatureScheme]issuer)}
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
		key, err := signingKey(scheme)
		if err != nil {
			return nil, err
		}
		now := time.Now()
		ca := &x509.Certificate{Subject: pkix.Name{CommonName: accountName}, NotBefore: now.Add(-time.Minute), NotAfter: now.Add(24 * time.Hour),
			BasicConstraintsValid: true, IsCA: true, MaxPathLenZero: true, KeyUsage: x509.KeyUsageCertSign}
		der, err := x509.CreateCertificate(rand.Reader, ca, ca, key.Public(), key)
		if err != nil {
			return nil, err
		}
		cert, err := x509.ParseCertificate(der)
		if err != nil {
			return nil, err
		}
		a.roots.AddCert(cert)
		a.issuers[scheme] = issuer{cert, key}
	}
	return a, nil
}

// X.509 carries the key algorithm in SubjectPublicKeyInfo and the signature
// algorithm in both the signed certificate body and its outer envelope.
func (a *accountIdentity) issue(scheme tls.SignatureScheme, subject pkix.Name) (tls.Certificate, error) {
	ca, ok := a.issuers[scheme]
	if !ok {
		return tls.Certificate{}, errors.New("unregistered issuer")
	}
	key, err := signingKey(scheme)
	if err != nil {
		return tls.Certificate{}, err
	}
	leaf := &x509.Certificate{Subject: subject, NotBefore: ca.cert.NotBefore, NotAfter: ca.cert.NotAfter,
		KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth}}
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
	transport.TLSClientConfig.Certificates = []tls.Certificate{cert}
	client := *e.client
	client.Transport = transport
	return &endpoint{origin: e.origin, publicOrigin: e.publicOrigin, client: &client}, nil
}
