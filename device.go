package main

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
)

type device struct {
	name   string
	cmd    *exec.Cmd
	stdin  io.WriteCloser
	output *json.Decoder
}

type memberKey struct {
	Algorithm tls.SignatureScheme
	Public    string
}

type response struct {
	SignatureAlgorithm    tls.SignatureScheme `json:"signature_algorithm"`
	Data, Commit, Welcome []byte
	Members               map[string]memberKey
	Epoch                 uint64
	Active, Joined        bool
	Denied, Suite         string
}

func newDevice(ctx context.Context, root, id, name string, initialize bool, diagnostics io.Writer) (*device, error) {
	if !validID.MatchString(name) || !validID.MatchString(id) {
		return nil, errors.New("invalid device or group ID")
	}
	dir := filepath.Join(root, id, name)
	args := []string{name, id, dir}
	if initialize {
		if err := os.Mkdir(dir, 0700); err != nil {
			return nil, err
		}
		args = append(args, "initialize")
	}
	cmd := exec.CommandContext(ctx, mlsBin, args...)
	cmd.Stderr = diagnostics
	in, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err = cmd.Start(); err != nil {
		return nil, err
	}
	return &device{name, cmd, in, json.NewDecoder(out)}, nil
}

func (d *device) close() error {
	if err := d.stdin.Close(); err != nil {
		d.cmd.Process.Kill()
		d.cmd.Wait()
		return err
	}
	return d.cmd.Wait()
}

// These messages travel over private child-process pipes, never the network.
func (d *device) call(op, target string, data []byte) (response, error) {
	var reply response
	if err := json.NewEncoder(d.stdin).Encode(map[string]any{"op": op, "device": target, "data": data}); err != nil {
		return reply, err
	}
	if err := d.output.Decode(&reply); err != nil {
		return reply, fmt.Errorf("%s %s: %w", d.name, op, err)
	}
	if reply.SignatureAlgorithm != tls.Ed25519 {
		return response{}, errors.New("unexpected MLS signature scheme")
	}
	return reply, nil
}

// Local owner controller. A failed commit delivery stops sending until the
// staging group is recreated. Never continue with an ambiguous membership.
type membership struct {
	owner   *device
	members map[string]*device
	blocked bool
}

func (m *membership) change(target *device, approve bool) (response, error) {
	var result response
	if m.blocked || target.name == "owner" || approve == (m.members[target.name] != nil) {
		return result, errors.New("invalid membership transition")
	}
	m.blocked = true
	op := "revoke"
	var pkg []byte
	if approve {
		op = "approve"
		keys, err := target.call("package", "", nil)
		if err != nil {
			return result, err
		}
		pkg = keys.Data
	}
	result, err := m.owner.call(op, target.name, pkg)
	if err != nil {
		return result, err
	}
	for name, member := range m.members {
		// Removal cannot require the revoked device to be online.
		if name == target.name {
			continue
		}
		update, err := member.call("receive", "", result.Commit)
		if err != nil {
			return result, err
		}
		if !update.Active || update.Epoch != result.Epoch {
			return result, errors.New("commit not applied")
		}
	}
	if approve {
		join, err := target.call("join", "", result.Welcome)
		if err != nil {
			return result, err
		}
		if !join.Joined || join.Epoch != result.Epoch {
			return result, errors.New("join failed")
		}
		m.members[target.name] = target
	} else {
		delete(m.members, target.name)
	}
	m.blocked = false
	return result, nil
}

func (m *membership) seal(text []byte) ([]byte, error) {
	if m.blocked {
		return nil, errors.New("membership incomplete")
	}
	reply, err := m.owner.call("seal", "", text)
	return reply.Data, err
}
