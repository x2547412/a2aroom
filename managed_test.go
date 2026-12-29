package main

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestAutomaticKeys(t *testing.T) {
	buildMLS(t)
	ctx, cancel := context.WithTimeout(t.Context(), 45*time.Second)
	defer cancel()
	root := t.TempDir()
	const id = "private-keys"
	stage, c := setup(t)
	private, err := c.create(creation{ID: id, Visibility: "invite"})
	if err != nil {
		t.Fatal(err)
	}
	var inbox invitation
	if err = c.central("POST", private.idPath+"/invite/session", &inbox); err != nil || inbox.ID != id {
		t.Fatal("invite session", err)
	}
	decision := func(action, name string, want uint64) {
		t.Helper()
		got, err := deviceDecision(ctx, root, id, action, name)
		if err != nil || got != want {
			t.Fatalf("%s %s epoch=%d %v", action, name, got, err)
		}
		t.Logf("%s %s epoch=%d", action, name, got)
	}
	open := func() *managedGroup {
		t.Helper()
		g, err := openGroup(ctx, root, id, "")
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if err := g.close(); err != nil {
				t.Error(err)
			}
		})
		return g
	}
	stop := func(g *managedGroup) {
		t.Helper()
		if err := g.close(); err != nil {
			t.Fatal(err)
		}
	}
	receive := func(d *device, cipher, plain []byte, denied string) {
		t.Helper()
		msg, err := d.call("receive", "", cipher)
		if err != nil || !bytes.Equal(msg.Data, plain) || msg.Denied != denied {
			t.Fatalf("receive %s %q %v", d.name, msg.Denied, err)
		}
	}
	send := func(g *managedGroup, plain []byte) []byte {
		t.Helper()
		data, err := g.seal(plain)
		if err != nil || len(data) == 0 {
			t.Fatal(err)
		}
		res, err := stage.relay.send(ctx, "POST", inbox.path(), inbox.Token, bytes.NewReader(data))
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		if res.StatusCode != 201 {
			t.Fatal("delivery", res.StatusCode)
		}
		items, err := stage.relay.request(ctx, "GET", inbox.path(), inbox.Token)
		if err != nil {
			t.Fatal(err)
		}
		defer items.Body.Close()
		var frames [][]byte
		if err = json.NewDecoder(items.Body).Decode(&frames); err != nil || len(frames) == 0 || !bytes.Equal(frames[len(frames)-1], data) {
			t.Fatal("frame mismatch", err)
		}
		return frames[len(frames)-1]
	}
	for _, action := range []string{"generate", "export", "import", "rotate", "store", "package", "join", "receive"} {
		if _, err := deviceDecision(ctx, root, id, action, "agent"); err == nil {
			t.Fatal("unexpected owner operation", action)
		}
	}
	decision("approve", "agent", 1)
	g := open()
	status, err := g.owner.call("status", "", nil)
	if err != nil || status.Members["agent"].Public == "" || status.Members["owner"] == status.Members["agent"] {
		t.Fatal("expected distinct signing identities")
	}
	if duplicate, err := openGroup(ctx, root, id, ""); err == nil {
		duplicate.close()
		t.Fatal("concurrent writer")
	}
	plain := []byte(token())
	old := send(g, plain)
	stop(g)
	g = open()
	receive(g.members["agent"], old, plain, "")
	stop(g)
	decision("approve", "tablet", 2)
	g = open()
	current := send(g, plain)
	receive(g.members["agent"], current, plain, "")
	receive(g.members["tablet"], current, plain, "")
	receive(g.members["tablet"], old, nil, "different_epoch")
	stop(g)

	// Simulate the device being completely absent at revocation time.
	path := filepath.Join(root, id, "tablet")
	if err := os.Rename(path, path+".absent"); err != nil {
		t.Fatal(err)
	}
	decision("revoke", "tablet", 3)
	if err := os.Rename(path+".absent", path); err != nil {
		t.Fatal(err)
	}
	g = open()
	if g.epoch != 3 || len(g.members) != 1 || g.members["agent"] == nil {
		t.Fatal("restored wrong membership")
	}
	after, err := g.owner.call("status", "", nil)
	if err != nil || status.Members["agent"] != after.Members["agent"] || status.Members["owner"] != after.Members["owner"] {
		t.Fatal("identity changed on restart")
	}
	stale, previous, err := g.start("tablet", false)
	if err != nil || previous.Epoch != 2 {
		t.Fatal("missing stale device", err)
	}
	next := send(g, plain)
	receive(g.members["agent"], next, plain, "")
	receive(stale, next, nil, "different_epoch")
	stop(g)
	for _, name := range []string{"owner", "agent", "tablet"} {
		for _, file := range []string{"state", "wrapping-key"} {
			path := filepath.Join(root, id, name, file)
			info, err := os.Stat(path)
			if err != nil || info.Mode().Perm() != 0600 {
				t.Fatal("insecure file mode", err)
			}
			data, err := os.ReadFile(path)
			if err != nil || len(data) == 0 || bytes.Contains(data, plain) {
				t.Fatal("invalid local storage")
			}
		}
	}
}

func TestDeviceStorageFailure(t *testing.T) {
	buildMLS(t)
	for _, kind := range []string{"corrupt", "missing-key", "missing-state", "permissions", "wrong-device"} {
		t.Run(kind, func(t *testing.T) {
			root := t.TempDir()
			const id = "private-failure"
			if _, err := deviceDecision(t.Context(), root, id, "approve", "agent"); err != nil {
				t.Fatal(err)
			}
			dir := filepath.Join(root, id, "agent")
			state := filepath.Join(dir, "state")
			var err error
			switch kind {
			case "corrupt":
				b, e := os.ReadFile(state)
				if e != nil {
					t.Fatal(e)
				}
				b[len(b)-1] ^= 1
				err = os.WriteFile(state, b, 0600)
			case "missing-key":
				err = os.Remove(filepath.Join(dir, "wrapping-key"))
			case "missing-state":
				err = os.Remove(state)
			case "permissions":
				err = os.Chmod(state, 0644)
			case "wrong-device":
				for _, file := range []string{"state", "wrapping-key"} {
					data, e := os.ReadFile(filepath.Join(root, id, "owner", file))
					if e != nil {
						t.Fatal(e)
					}
					if e = os.WriteFile(filepath.Join(dir, file), data, 0600); e != nil {
						t.Fatal(e)
					}
				}
			}
			if err != nil {
				t.Fatal(err)
			}
			if g, err := openGroup(t.Context(), root, id, ""); err == nil {
				g.close()
				t.Fatal("invalid storage silently accepted")
			}
		})
	}
}
