package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"
)

const official = "alpha"

type scope struct {
	roomID, publicPath, idPath                                   string
	preparePath, restorePath, evictionPath, exportPath, stopPath string
	source, target                                               string
}

func roomScope(id, source string) scope {
	target := "beta"
	if source != official {
		target = official
	}
	base := "/ids/" + id
	public := "/rooms/" + id
	if id == roomID {
		public = publicPath
	}
	return scope{roomID: id, publicPath: public, idPath: base, source: source, target: target,
		preparePath: base + "/migrations/" + target, restorePath: base + "/restore/" + target,
		evictionPath: base + "/eviction", exportPath: base + "/export", stopPath: base + "/stop"}
}

type creation struct {
	ID         string `json:"room_id"`
	Host       string `json:"host,omitempty"`
	Visibility string `json:"visibility,omitempty"`
}

type rejection struct {
	Status int    `json:"-"`
	Host   string `json:"host"`
	Code   string `json:"code"`
	Reason string `json:"reason"`
}

func (e *rejection) Error() string {
	return fmt.Sprintf("%s HTTP %d %s: %s", e.Host, e.Status, e.Code, e.Reason)
}

type policy struct {
	Refusal string `json:"refusal"`
	Limit   int    `json:"limit"`
}

// Admission belongs to the host. Closing admission does not stop existing rooms.
type admission struct {
	mu                sync.Mutex
	name, provisioner string
	policy            policy
	accepted          map[string]bool
}

func (a *admission) reserve(id string) *rejection {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.accepted[id] {
		return nil
	}
	if a.policy.Refusal != "" {
		return &rejection{403, a.name, "policy_refused", a.policy.Refusal}
	}
	if a.policy.Limit > 0 && len(a.accepted) >= a.policy.Limit {
		return &rejection{507, a.name, "capacity_exceeded", "空き容量がありません"}
	}
	a.accepted[id] = true
	return nil
}

func (a *admission) release(id string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	delete(a.accepted, id)
}

func decodeRequest(w http.ResponseWriter, r *http.Request, v any) bool {
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	d.DisallowUnknownFields()
	return d.Decode(v) == nil && d.Decode(new(any)) == io.EOF
}

func (h *host) admissionAPI(w http.ResponseWriter, r *http.Request) {
	a := h.admission
	switch r.Method {
	case "PUT":
		if !authenticated(r, h.operator) {
			w.WriteHeader(401)
			return
		}
		var p policy
		if !decodeRequest(w, r, &p) || p.Limit < 0 {
			w.WriteHeader(400)
			return
		}
		a.mu.Lock()
		a.policy = p
		a.mu.Unlock()
		w.WriteHeader(204)
	case "POST":
		if !authenticated(r, a.provisioner) {
			w.WriteHeader(401)
			return
		}
		var spec creation
		if !decodeRequest(w, r, &spec) || spec.Host != a.name || !spec.valid() {
			w.WriteHeader(400)
			return
		}
		if denied := a.reserve(spec.ID); denied != nil {
			respond(w, denied.Status, denied)
			return
		}
		w.WriteHeader(204)
	default:
		w.WriteHeader(405)
	}
}

var validID = regexp.MustCompile("^[a-z0-9][a-z0-9-]{0,62}$")

func (spec creation) valid() bool {
	return validID.MatchString(spec.ID) && spec.ID != "demo" && spec.ID != roomID && (spec.Visibility == "public" || spec.Visibility == "invite")
}

type catalog struct {
	mu       sync.RWMutex
	rooms    map[string]*stage
	creating map[string]bool
}

func (spec creation) defaults() creation {
	if spec.Host == "" {
		spec.Host = official
	}
	if spec.Visibility == "" {
		spec.Visibility = "public"
	}
	return spec
}

func (s *stage) createRoom(w http.ResponseWriter, r *http.Request) {
	var spec creation
	if !decodeRequest(w, r, &spec) {
		w.WriteHeader(400)
		return
	}
	spec = spec.defaults()
	if !spec.valid() {
		respond(w, 400, rejection{400, spec.Host, "invalid_room", "ルームIDまたは公開範囲が不正です"})
		return
	}
	h, ok := s.hosts[spec.Host]
	if !ok {
		respond(w, 404, rejection{404, spec.Host, "unknown_host", "未登録のホストです"})
		return
	}
	cat := s.catalog
	cat.mu.Lock()
	if cat.rooms[spec.ID] != nil || cat.creating[spec.ID] {
		cat.mu.Unlock()
		respond(w, 409, rejection{409, spec.Host, "duplicate_room", "ルームIDは使用中です"})
		return
	}
	cat.creating[spec.ID] = true
	cat.mu.Unlock()
	defer func() { cat.mu.Lock(); delete(cat.creating, spec.ID); cat.mu.Unlock() }()

	// Never send the account token or a user-supplied URL to a host.
	data, err := json.Marshal(spec)
	if err != nil {
		w.WriteHeader(500)
		return
	}
	res, err := h.send(r.Context(), "POST", "/admission", h.admission.provisioner, bytes.NewReader(data))
	if err == nil {
		defer res.Body.Close()
		if res.StatusCode == 403 || res.StatusCode == 507 {
			var denied rejection
			if json.NewDecoder(res.Body).Decode(&denied) == nil && denied.Host == spec.Host && denied.Code != "" && denied.Reason != "" {
				respond(w, res.StatusCode, denied)
				return
			}
		}
	}
	if err != nil || res.StatusCode != 204 {
		h.admission.release(spec.ID)
		respond(w, 502, rejection{502, spec.Host, "host_unavailable", "ホストの受け入れを確認できません"})
		return
	}
	roomStage := &stage{notices: s.notices, scope: roomScope(spec.ID, spec.Host), central: s.central, relay: s.relay, ownerToken: s.ownerToken,
		current: spec.Host, now: time.Now, hosts: make(map[string]*host), feeds: s.feeds}
	for name, node := range s.hosts {
		roomStage.hosts[name] = &host{endpoint: node.endpoint, operator: node.operator, admission: node.admission}
	}
	if spec.Visibility == "invite" {
		roomStage.invite = invitation{ID: spec.ID, Token: token()}
	} else {
		roomStage.hosts[spec.Host].data = room{ID: spec.ID, Host: spec.Host, Visibility: "public", Roles: map[string]string{accountName: "owner"}, Attachments: map[string][]byte{}, Messages: []event{}}
	}
	cat.mu.Lock()
	if spec.Host == "self" {
		h.local.Store(spec.ID, roomStage)
	}
	cat.rooms[spec.ID] = roomStage
	cat.mu.Unlock()
	respond(w, 201, spec)
}

func (cat *catalog) lookup(id string) *stage {
	cat.mu.RLock()
	defer cat.mu.RUnlock()
	return cat.rooms[id]
}

// Only the top-level dispatcher owns listeners. Each room has independent
// sessions, migration state, permissions and storage on those same endpoints.
func (s *stage) resolve(path string) *stage {
	for _, prefix := range []string{"/ids/", "/rooms/", "/invite/", "/alpha/ids/", "/beta/ids/", "/self/ids/"} {
		if tail, ok := strings.CutPrefix(path, prefix); ok {
			id, _, _ := strings.Cut(tail, "/")
			if room := s.catalog.lookup(id); room != nil {
				return room
			}
			break
		}
	}
	return s
}

func (c client) create(spec creation) (client, error) {
	body, err := json.Marshal(spec)
	if err != nil {
		return client{}, err
	}
	res, err := c.directory.send(context.Background(), "POST", "/rooms", c.owner, bytes.NewReader(body))
	if err != nil {
		return client{}, err
	}
	defer res.Body.Close()
	if res.StatusCode != 201 {
		denied := &rejection{Status: res.StatusCode}
		if json.NewDecoder(res.Body).Decode(denied) != nil {
			return client{}, fmt.Errorf("creation HTTP %d", res.StatusCode)
		}
		return client{}, denied
	}
	var created creation
	if err = json.NewDecoder(res.Body).Decode(&created); err != nil {
		return client{}, err
	}
	spec = spec.defaults()
	if created != spec || c.trusted[created.Host] == nil {
		return client{}, errors.New("unexpected room placement")
	}
	c.scope = roomScope(created.ID, created.Host)
	return c, nil
}
