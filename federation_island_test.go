//go:build island

package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"fmt"
	"os"
	"testing"
)

// Island's run() normally initializes these before the server starts.
// Shared host and MLS tests run without the CLI entry point.
func TestMain(m *testing.M) {
	accountName = "demo-owner"
	mlsBin = "./mls/target/debug/room-mls"
	os.Exit(m.Run())
}

func TestFederationRejectsInvite(t *testing.T) {
	original := accountName
	t.Cleanup(func() { accountName = original })
	accountName = "owner@harbor.localhost"
	s, c := setup(t)
	if _, err := c.create(creation{ID: "private-room", Host: "self", Visibility: "invite"}); err != nil {
		t.Fatal(err)
	}
	key, _, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	config := t.TempDir() + "/trust"
	data := fmt.Sprintf(`{"issuer":"https://central.example","alg":"EdDSA","kid":"test","x":"%s"}`, base64.RawURLEncoding.EncodeToString(key))
	if err = os.WriteFile(config, []byte(data), 0600); err != nil {
		t.Fatal(err)
	}
	if srv, err := s.federate(config, "", "private-room", 0, false, ""); err == nil {
		srv.Close()
		t.Fatal("invite advertised")
	} else if err.Error() != "only local public rooms can be listed" {
		t.Fatal(err)
	}
}

func TestFederationGuestHostPriority(t *testing.T) {
	f := federation{overrides: map[string]bool{"studio": true, "notes": false}}
	if f.allows("studio") || f.allows("notes") || f.allows("other") {
		t.Fatal("disabled host allowed a guest")
	}
	f.guestDefault = true
	if !f.allows("studio") || f.allows("notes") || !f.allows("other") {
		t.Fatal("room preference lost")
	}
}
