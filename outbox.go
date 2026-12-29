package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

const (
	unsent    = "未送信"
	uncertain = "未送信（受領未確認）"
	sent      = "送信済み"
)

// Keep the same ID and payload until a matching acknowledgement arrives.
type outgoing struct {
	id, text string
	state    string
	sequence int
}

func compose(text string) *outgoing {
	return &outgoing{id: token(), text: text, state: unsent}
}

func (p *outgoing) send(c client, g grant, relay bool) error {
	if p.state == sent {
		return nil
	}
	if err := c.validate(g.Route); err != nil {
		return err
	}
	e, path := c.trusted[g.Route.Host], c.idPath
	if relay {
		e, path = c.relay, "/"+g.Route.Host+c.idPath
	}
	res, err := e.sendPostID(context.Background(), "POST", path, g.Token, strings.NewReader(p.text), p.id)
	if err != nil {
		p.state = uncertain
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 && res.StatusCode != 201 {
		if res.StatusCode == 502 || res.StatusCode == 504 {
			p.state = uncertain
		}
		return fmt.Errorf("post HTTP %d", res.StatusCode)
	}
	p.state = uncertain
	var receipt event
	if err := json.NewDecoder(res.Body).Decode(&receipt); err != nil {
		return err
	}
	if receipt.PostID != p.id || receipt.Text != p.text || receipt.Author != g.Account || receipt.Sequence < 1 {
		return errors.New("invalid acknowledgement")
	}
	p.state = sent
	p.sequence = receipt.Sequence
	return nil
}

// Reproducible console demonstration using only the isolated staging room.
func recoveryDemo(s *stage, c client) error {
	g, err := c.connect(c.idPath)
	if err != nil {
		return err
	}
	h := s.hosts[g.Route.Host]
	control := func(method string) error {
		res, err := h.request(context.Background(), method, c.stopPath, h.operator)
		if err != nil {
			return err
		}
		defer res.Body.Close()
		if res.StatusCode != 204 {
			return fmt.Errorf("operator HTTP %d", res.StatusCode)
		}
		return nil
	}
	if err = control("PUT"); err != nil {
		return err
	}
	p := compose("復旧テスト")
	if err = p.send(c, g, true); err == nil || p.state != unsent {
		return errors.New("expected host outage")
	}
	fmt.Printf("%s　%s (%v)\n", p.text, p.state, err)
	if err = control("DELETE"); err != nil {
		return err
	}
	if err = p.send(c, g, true); err != nil {
		return err
	}
	fmt.Printf("%s　%s (連番 %d)\n", p.text, p.state, p.sequence)
	return nil
}
