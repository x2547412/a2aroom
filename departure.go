package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"
)

const (
	evictionPath = idPath + "/eviction"
	exportPath   = idPath + "/export"
	restorePath  = idPath + "/restore/beta"
	stopPath     = idPath + "/stop"
)

type departure struct {
	Reason   string    `json:"reason"`
	Deadline time.Time `json:"deadline"`
	Export   string    `json:"export"`
}

func (h *host) unavailable(now time.Time) bool {
	return h.stopped || (h.departure != nil && !now.Before(h.departure.Deadline))
}

// Each operator capability belongs to just one host and cannot authorize a
// directory operation, read the owner's export or select another host.
func (s *stage) operate(h *host, w http.ResponseWriter, r *http.Request) {
	if !authenticated(r, h.operator) {
		w.WriteHeader(401)
		return
	}
	if r.URL.Path == s.stopPath {
		if r.Method != "PUT" && r.Method != "DELETE" {
			w.WriteHeader(405)
			return
		}
		s.mu.Lock()
		h.stopped = r.Method == "PUT"
		s.mu.Unlock()
		w.WriteHeader(204)
		return
	}
	var n departure
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&n); err != nil || strings.TrimSpace(n.Reason) == "" {
		w.WriteHeader(400)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if h != s.hosts[s.current] || h.departure != nil || !n.Deadline.After(s.now()) {
		w.WriteHeader(409)
		return
	}
	n.Export = s.exportPath
	h.departure = &n
	respond(w, 200, n)
}

// Only the manifest is retained for verification after alpha disappears.
// A later append invalidates it under the same lock.
func (s *stage) export(w http.ResponseWriter, h *host) {
	m, err := inspect(h.data, s.current, s.roomID)
	if err != nil {
		w.WriteHeader(409)
		return
	}
	s.checkpoint = &m
	respond(w, 200, h.data)
}

func (s *stage) importBackup(w http.ResponseWriter, r *http.Request) {
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 16<<20))
	var candidate room
	if err != nil || json.Unmarshal(data, &candidate) != nil {
		w.WriteHeader(400)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if !authenticated(r, s.restoreToken) {
		w.WriteHeader(401)
		return
	}
	if s.current != s.source || s.pending != nil || s.checkpoint == nil || s.hosts[s.target].unavailable(s.now()) {
		w.WriteHeader(409)
		return
	}
	actual, err := inspect(candidate, s.source, s.roomID)
	if err != nil || !s.checkpoint.equal(actual) {
		w.WriteHeader(409)
		return
	}
	if denied := s.hosts[s.target].admission.reserve(s.roomID); denied != nil {
		respond(w, denied.Status, denied)
		return
	}
	s.restoreToken = ""
	candidate.Host = s.target
	s.hosts[s.target].data = candidate
	s.pending = &migration{Path: s.preparePath, ID: token(), Before: actual, Restoring: true}
	respond(w, 200, s.pending)
}

func (c client) backup(g grant, path string) (departure, error) {
	var n departure
	if err := c.validate(g.Route); err != nil {
		return n, err
	}
	e := c.trusted[g.Route.Host]
	get := func(url string, out any) error {
		res, err := e.request(context.Background(), "GET", url, g.Token)
		if err != nil {
			return err
		}
		defer res.Body.Close()
		if res.StatusCode != 200 {
			return fmt.Errorf("export HTTP %d", res.StatusCode)
		}
		return json.NewDecoder(res.Body).Decode(out)
	}
	if err := get(c.evictionPath, &n); err != nil {
		return n, err
	}
	if n.Export != c.exportPath || n.Reason == "" || n.Deadline.IsZero() {
		return n, errors.New("invalid departure notice")
	}
	var data room
	if err := get(n.Export, &data); err != nil {
		return n, err
	}
	if _, err := inspect(data, g.Route.Host, c.roomID); err != nil {
		return n, err
	}
	file, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return n, err
	}
	err = json.NewEncoder(file).Encode(data)
	return n, errors.Join(err, file.Close())
}

func (c client) restore(path string) (migration, error) {
	var plan migration
	data, err := os.ReadFile(path)
	if err != nil {
		return plan, err
	}
	var permission grant
	if err = c.central("POST", c.restorePath, &permission); err != nil {
		return plan, err
	}
	if c.validate(permission.Route) != nil || permission.Route.Host != c.target || permission.Token == "" {
		return plan, errors.New("invalid restore destination")
	}
	res, err := c.trusted[c.target].send(context.Background(), "POST", c.restorePath, permission.Token, bytes.NewReader(data))
	if err != nil {
		return plan, err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return plan, fmt.Errorf("restore HTTP %d", res.StatusCode)
	}
	err = json.NewDecoder(res.Body).Decode(&plan)
	return plan, err
}
