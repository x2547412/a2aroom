package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"time"
)

// A local client instance. Rebuild membership from the owner's persisted MLS
// tree, never from the list of device folders (which includes revoked devices).
type managedGroup struct {
	membership
	root, id string
	ctx      context.Context
	devices  []*device
	epoch    uint64
}

func (g *managedGroup) start(name string, fresh bool) (*device, response, error) {
	d, err := newDevice(g.ctx, g.root, g.id, name, fresh, io.Discard)
	if err != nil {
		return nil, response{}, err
	}
	g.devices = append(g.devices, d)
	status, err := d.call("status", "", nil)
	return d, status, err
}

func (g *managedGroup) close() error {
	var err error
	for _, d := range g.devices {
		err = errors.Join(err, d.close())
	}
	g.devices = nil
	return err
}

func openGroup(ctx context.Context, root, id, revoking string) (*managedGroup, error) {
	if !validID.MatchString(id) {
		return nil, errors.New("invalid group")
	}
	if _, err := exec.LookPath(mlsBin); err != nil {
		return nil, err
	}
	dir := filepath.Join(root, id)
	err := os.Mkdir(dir, 0700)
	fresh := err == nil
	if !fresh && !errors.Is(err, os.ErrExist) {
		return nil, err
	}
	info, err := os.Lstat(dir)
	if err != nil || !info.IsDir() || info.Mode().Perm()&0077 != 0 {
		return nil, errors.New("unsafe group directory")
	}
	g := &managedGroup{root: root, id: id, ctx: ctx}
	ready := false
	defer func() {
		if !ready {
			g.close()
		}
	}()
	owner, state, err := g.start("owner", fresh)
	if err != nil {
		return nil, err
	}
	if !state.Active || state.Members["owner"].Public == "" {
		return nil, errors.New("owner state unavailable")
	}
	g.owner = owner
	g.epoch = state.Epoch
	g.members = make(map[string]*device)
	for name := range state.Members {
		if name == "owner" {
			continue
		}
		if name == revoking {
			// The controller only needs the name to remove an offline member.
			g.members[name] = &device{name: name}
			continue
		}
		d, status, err := g.start(name, false)
		if err != nil {
			return nil, err
		}
		if !status.Active || status.Epoch != state.Epoch || !maps.Equal(status.Members, state.Members) {
			return nil, errors.New("membership out of sync")
		}
		g.members[name] = d
	}
	ready = true
	return g, nil
}

// The only owner decisions exposed by the local client. No key material,
// storage commands, or MLS protocol messages are accepted or returned.
func deviceDecision(ctx context.Context, root, id, action, name string) (uint64, error) {
	if !validID.MatchString(name) || name == "owner" || (action != "approve" && action != "revoke") {
		return 0, errors.New("expected approve or revoke and a device ID")
	}
	revoking := ""
	if action == "revoke" {
		revoking = name
	}
	g, err := openGroup(ctx, root, id, revoking)
	if err != nil {
		return 0, err
	}
	defer g.close()
	target := g.members[name]
	if action == "approve" {
		if target != nil {
			return 0, errors.New("already approved")
		}
		target, _, err = g.start(name, true)
		if err != nil {
			return 0, err
		}
	} else if target == nil {
		return 0, errors.New("not a member")
	}
	result, err := g.change(target, action == "approve")
	if err != nil {
		return 0, err
	}
	if result.Epoch != g.epoch+1 {
		return 0, errors.New("unexpected group epoch")
	}
	return result.Epoch, nil
}

func deviceCLI(args []string) error {
	if len(args) != 2 {
		return errors.New("-devices approve|revoke DEVICE")
	}
	base, err := os.UserConfigDir()
	if err != nil {
		return err
	}
	root := filepath.Join(base, deviceFolder)
	if err = os.MkdirAll(root, 0700); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	epoch, err := deviceDecision(ctx, root, "local-invite", args[0], args[1])
	if err != nil {
		return err
	}
	fmt.Printf("%s %s epoch=%d\n", args[0], args[1], epoch)
	return nil
}
