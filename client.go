package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
)

var errNotFound = errors.New("room not found")

type client struct {
	scope
	directory, relay *endpoint
	owner            string
	trusted          map[string]*endpoint
}

func (s *stage) newClient() client {
	return client{s.scope, s.central, s.relay, s.ownerToken, map[string]*endpoint{"alpha": s.hosts["alpha"].endpoint, "beta": s.hosts["beta"].endpoint, "self": s.hosts["self"].endpoint}}
}

func (c client) central(method, path string, out any) error {
	res, err := c.directory.request(context.Background(), method, path, c.owner)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode == 404 {
		return errNotFound
	}
	if res.StatusCode != 200 {
		return fmt.Errorf("directory HTTP %d", res.StatusCode)
	}
	return json.NewDecoder(res.Body).Decode(out)
}

func (c client) validate(r route) error {
	target, ok := c.trusted[r.Host]
	if !ok || r.RoomID != c.roomID || r.PublicURL != c.directory.publicOrigin+c.publicPath ||
		r.Direct != target.origin+c.idPath || r.Relay != c.relay.origin+"/"+r.Host+c.idPath {
		return errors.New("unexpected room or endpoint")
	}
	return nil
}

func (c client) connect(path string) (grant, error) {
	var r route
	if err := c.central("GET", path, &r); err != nil {
		return grant{}, err
	}
	if err := c.validate(r); err != nil {
		return grant{}, err
	}
	var g grant
	if err := c.central("POST", c.idPath+"/session/"+r.Host, &g); err != nil {
		return grant{}, err
	}
	if g.Route != r || g.Token == "" || g.Account != accountName {
		return grant{}, errors.New("invalid host session")
	}
	return g, nil
}

func (c client) read(g grant, viaRelay bool) (room, *notice, error) {
	if err := c.validate(g.Route); err != nil {
		return room{}, nil, err
	}
	e, path := c.trusted[g.Route.Host], c.idPath
	if viaRelay {
		e, path = c.relay, "/"+g.Route.Host+c.idPath
	}
	res, err := e.request(context.Background(), "GET", path, g.Token)
	if err != nil {
		return room{}, nil, err
	}
	defer res.Body.Close()
	dec := json.NewDecoder(res.Body)
	switch res.StatusCode {
	case http.StatusGone:
		var n notice
		if err := dec.Decode(&n); err != nil {
			return room{}, nil, err
		}
		if n.Code != "room_moved" || n.Current.RoomID != c.roomID || n.Message == "" {
			return room{}, nil, errors.New("invalid move notice")
		}
		return room{}, &n, nil
	case http.StatusOK:
		var result room
		if err := dec.Decode(&result); err != nil {
			return room{}, nil, err
		}
		if result.ID != c.roomID || result.Host != g.Route.Host || result.Visibility != "public" {
			return room{}, nil, errors.New("unexpected room")
		}
		return result, nil, nil
	default:
		return room{}, nil, fmt.Errorf("host HTTP %d", res.StatusCode)
	}
}

// Never use an old host's suggestion as authority. Rediscover once.
func (c client) reconnect(cached grant) (room, error) {
	result, moved, err := c.read(cached, true)
	if err != nil || moved == nil {
		return result, err
	}
	fresh, err := c.connect(c.idPath)
	if err != nil {
		return room{}, err
	}
	if fresh.Route.Host == cached.Route.Host || fresh.Token == cached.Token {
		return room{}, errors.New("host session not renewed")
	}
	result, moved, err = c.read(fresh, true)
	if moved != nil {
		return room{}, errors.New("room moved again")
	}
	return result, err
}
