package main

import (
	"crypto/subtle"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

const roomID = "demo-001"
const publicPath = "/rooms/demo"
const idPath = "/ids/" + roomID

type route struct {
	RoomID    string `json:"room_id"`
	PublicURL string `json:"public_url"`
	Host      string `json:"host"`
	Direct    string `json:"direct"`
	Relay     string `json:"relay"`
}

type grant struct {
	Route   route  `json:"route"`
	Token   string `json:"token"`
	Account string `json:"account"`
}

type notice struct {
	Code    string `json:"code"`
	Current route  `json:"current"`
	Message string `json:"message"`
}

type host struct {
	local     sync.Map
	admission *admission
	operator  string
	stopped   bool
	departure *departure
	*endpoint
	data       room
	credential string
	inbox      mailbox
}

type localNotices interface {
	api(http.ResponseWriter, *http.Request, *uiSession, string)
	posted(string, string, int, string)
}

type roomArchive interface {
	save(room, map[string]string) error
	memberships() []string
	remember(string) error
}

// Called under the room lock. Commit before acknowledging or sending notifications.
func (s *stage) commitRoom(w http.ResponseWriter, d *room, next room, names map[string]string) bool {
	if s.archive != nil && s.archive.save(next, names) != nil {
		w.WriteHeader(503)
		return false
	}
	*d = next
	s.guestNames = names
	return true
}

type stage struct {
	archive    roomArchive
	guestNames map[string]string
	notices    localNotices
	identity   *accountIdentity
	logins     sync.Map
	scope
	catalog        *catalog
	now            func() time.Time
	checkpoint     *manifest
	restoreToken   string
	tools          http.Handler
	central, relay *endpoint
	hosts          map[string]*host
	ownerToken     string
	mu             sync.RWMutex
	current        string
	pending        *migration
	invite         invitation
	feeds          *publicFeeds
}

func newStage() (*stage, error) { return newInstance("") }

func newInstance(publicOrigin string) (*stage, error) {
	return instanceWithNotices(publicOrigin, nil)
}
func instanceWithNotices(publicOrigin string, notices localNotices) (*stage, error) {
	return instanceWithTLSClock(publicOrigin, notices, time.Now)
}

func instanceWithTLSClock(publicOrigin string, notices localNotices, now func() time.Time) (*stage, error) {
	identity, err := accountIdentityAt(now)
	if err != nil {
		return nil, err
	}
	var nodes []*endpoint
	for range 5 {
		e, err := listenWithIdentity(identity)
		if err != nil {
			for _, n := range nodes {
				n.listener.Close()
			}
			return nil, err
		}
		nodes = append(nodes, e)
	}
	if publicOrigin != "" {
		nodes[0].publicOrigin = publicOrigin
	}
	s := &stage{identity: identity, notices: notices,
		scope:   roomScope(roomID, official),
		catalog: &catalog{rooms: map[string]*stage{}, creating: map[string]bool{}},
		feeds:   &publicFeeds{}, now: time.Now, central: nodes[0], relay: nodes[1],
		hosts: make(map[string]*host), ownerToken: token(), current: official,
	}
	for i, name := range []string{"alpha", "beta", "self"} {
		s.hosts[name] = &host{admission: &admission{name: name, provisioner: token(), accepted: map[string]bool{}}, operator: token(), endpoint: nodes[i+2]}
	}
	s.hosts["alpha"].data = publicFixture()
	// Keep the original staging fixture available alongside newly created rooms.
	s.invite = invitation{ID: token(), Token: token()}
	s.tools = roomTools(func(id string) bool {
		if id == s.invite.ID {
			return true
		}
		entry := s.catalog.lookup(id)
		return entry != nil && entry.invite.ID != ""
	})
	s.central.start(s.withUI(s.central, true, http.HandlerFunc(s.directory)))
	for name, h := range s.hosts {
		handler := http.Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/admission" {
				h.admissionAPI(w, r)
				return
			}
			entry := s
			if name == "self" {
				// A known room is served from the host's own registry even if discovery is down.
				id, _, _ := strings.Cut(strings.TrimPrefix(r.URL.Path, "/ids/"), "/")
				if strings.HasPrefix(r.URL.Path, "/invite/") {
					id = strings.TrimPrefix(r.URL.Path, "/invite/")
				}
				value, ok := h.local.Load(id)
				if !ok {
					w.WriteHeader(404)
					return
				}
				entry = value.(*stage)
			} else {
				entry = s.resolve(r.URL.Path)
			}
			if entry != s && entry.invite.ID != "" && r.URL.Path != entry.invite.path() {
				w.WriteHeader(404)
				return
			}
			entry.serveRoom(entry.hosts[name], w, r)
		}))
		if name == "self" {
			handler = s.withUI(h.endpoint, false, handler)
		}
		h.start(handler)
	}
	s.relay.start(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { s.resolve(r.URL.Path).forward(w, r) }))
	return s, nil
}

func (s *stage) close() {
	for _, e := range []*endpoint{s.central, s.relay, s.hosts["alpha"].endpoint, s.hosts["beta"].endpoint, s.hosts["self"].endpoint} {
		e.server.Close()
		e.client.CloseIdleConnections()
	}
}

func (s *stage) address(name string) route {
	return route{s.roomID, s.central.publicOrigin + s.publicPath, name, s.hosts[name].origin + s.idPath, s.relay.origin + "/" + name + s.idPath}
}

func authenticated(r *http.Request, secret string) bool {
	return secret != "" && subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+secret)) == 1
}

func respond(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(data); err != nil {
		panic(http.ErrAbortHandler)
	}
}

func (s *stage) directory(w http.ResponseWriter, r *http.Request) {
	if r.Method == "GET" && r.URL.Path == "/health" {
		w.WriteHeader(204)
		return
	}
	if authenticated(r, s.ownerToken) && r.Method == "POST" && r.URL.Path == "/login" {
		key := token()
		s.logins.Store(key, true)
		respond(w, 200, key)
		return
	}
	if !authenticated(r, s.ownerToken) {
		key, bearer := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		_, logged := s.logins.Load(key)
		id, suffix, _ := strings.Cut(strings.TrimPrefix(r.URL.Path, "/ids/"), "/")
		lookup := r.Method == "GET" && r.URL.Path == "/ids/"+id
		join := r.Method == "POST" && suffix == "session/self"
		if !bearer || !logged || !strings.HasPrefix(r.URL.Path, "/ids/") || !validID.MatchString(id) || !(lookup || join) {
			w.WriteHeader(401)
			return
		}
	}
	if r.URL.Path == "/mcp" {
		s.tools.ServeHTTP(w, r)
		return
	}
	if r.Method == "POST" && r.URL.Path == "/rooms" {
		s.createRoom(w, r)
		return
	}
	if r.Method == "POST" && r.URL.Path == "/invite/session" {
		respond(w, 200, s.invite)
		return
	}
	entry := s.resolve(r.URL.Path)
	if entry != s && entry.invite.ID != "" {
		switch {
		case r.Method == "POST" && r.URL.Path == entry.idPath+"/invite/session":
			respond(w, 200, entry.invite)
		case r.Method == "GET" && r.URL.Path == entry.idPath:
			respond(w, 200, creation{entry.roomID, entry.current, "invite"})
		default:
			w.WriteHeader(404)
		}
		return
	}
	s = entry
	s.mu.Lock()
	defer s.mu.Unlock()
	current := s.address(s.current)
	switch {
	case r.Method == "GET" && (r.URL.Path == s.publicPath || r.URL.Path == s.idPath):
		respond(w, 200, current)
	case r.Method == "POST" && r.URL.Path == s.idPath+"/session/"+s.current:
		h := s.hosts[s.current]
		if h.credential == "" {
			h.credential = token()
		}
		respond(w, 200, grant{current, h.credential, accountName})
	case r.Method == "POST" && r.URL.Path == s.restorePath:
		if s.current != s.source || s.pending != nil || s.checkpoint == nil {
			w.WriteHeader(409)
			return
		}
		s.restoreToken = token()
		respond(w, 200, grant{s.address(s.target), s.restoreToken, accountName})
	case r.Method == "POST" && r.URL.Path == s.preparePath:
		s.prepare(w)
	case r.Method == "POST" && s.pending != nil && r.URL.Path == s.pending.approvalPath():
		s.approve(w)
	case r.Method == "DELETE" && s.pending != nil && r.URL.Path == s.preparePath+"/"+s.pending.ID:
		s.abort()
		w.WriteHeader(204)
	case r.Method == "POST" && (strings.HasPrefix(r.URL.Path, s.idPath+"/switch/") || strings.HasPrefix(r.URL.Path, s.preparePath+"/")):
		w.WriteHeader(409)
	default:
		http.NotFound(w, r)
	}
}

func (s *stage) serveRoom(h *host, w http.ResponseWriter, r *http.Request) {
	if s.invite.ID != "" && h == s.hosts[s.source] && r.URL.Path == s.invite.path() {
		s.deliver(w, r)
		return
	}
	if r.URL.Path == s.stopPath || (r.URL.Path == s.evictionPath && r.Method == "PUT") {
		s.operate(h, w, r)
		return
	}
	if h == s.hosts[s.target] && r.Method == "POST" && r.URL.Path == s.restorePath {
		s.importBackup(w, r)
		return
	}
	var body []byte
	if r.Method == "POST" {
		var err error
		body, err = io.ReadAll(http.MaxBytesReader(w, r.Body, 8192))
		if err != nil || !utf8.Valid(body) || strings.TrimSpace(string(body)) == "" {
			w.WriteHeader(400)
			return
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if !authenticated(r, h.credential) {
		w.WriteHeader(401)
		return
	}
	if h.unavailable(s.now()) {
		w.WriteHeader(503)
		return
	}
	if r.URL.Path != s.idPath && !(r.Method == "GET" && (r.URL.Path == s.evictionPath || r.URL.Path == s.exportPath)) {
		http.NotFound(w, r)
		return
	}
	if h.data.Host != s.current {
		respond(w, 410, notice{"room_moved", s.address(s.current), "接続先が変わりました。公開URLから再接続し、新しいホスト用の認証を取得してください。"})
		return
	}
	if r.URL.Path == s.evictionPath {
		if h.departure == nil {
			w.WriteHeader(404)
			return
		}
		respond(w, 200, h.departure)
		return
	}
	if r.URL.Path == s.exportPath {
		s.export(w, h)
		return
	}
	if r.Method == "POST" {
		if s.pending != nil {
			w.WriteHeader(423)
			return
		}
		if h.data.Roles[accountName] != "owner" {
			w.WriteHeader(403)
			return
		}
		key := r.Header.Get("Idempotency-Key")
		if key != "" {
			if len(key) > 128 {
				w.WriteHeader(400)
				return
			}
			for _, previous := range h.data.Messages {
				if previous.PostID == key && previous.Author == accountName {
					if previous.Text != string(body) {
						w.WriteHeader(409)
						return
					}
					respond(w, 200, previous)
					return
				}
			}
		}
		s.checkpoint = nil
		s.restoreToken = ""
		next := h.data
		next.Last++
		next.LastPostAt = s.now().UnixMilli()
		e := event{PostedAt: next.LastPostAt, PostID: key, Sequence: next.Last, Author: accountName, Text: string(body)}
		next.Messages = append(next.Messages, e)
		if !s.commitRoom(w, &h.data, next, s.guestNames) {
			return
		}
		s.feeds.collect(h.data.Visibility, body)
		if s.notices != nil {
			s.notices.posted(h.data.Visibility, h.data.ID, h.data.Last, e.Text)
		}
		respond(w, 201, e)
		return
	}
	if r.Method != "GET" {
		w.WriteHeader(405)
		return
	}
	respond(w, 200, h.data)
}

// Only fixed upstreams are routable. Never follow redirects or forward cookies.
func (s *stage) forward(w http.ResponseWriter, r *http.Request) {
	if s.invite.ID != "" && r.URL.Path == s.invite.path() {
		s.relayInvite(w, r)
		return
	}
	for name, h := range s.hosts {
		if (r.Method != "GET" && r.Method != "POST") || r.URL.Path != "/"+name+s.idPath {
			continue
		}
		s.mu.RLock()
		ok := authenticated(r, h.credential)
		credential := h.credential
		s.mu.RUnlock()
		if !ok {
			w.WriteHeader(401)
			return
		}
		res, err := h.sendPostID(r.Context(), r.Method, s.idPath, credential, r.Body, r.Header.Get("Idempotency-Key"))
		if err != nil {
			w.WriteHeader(502)
			return
		}
		defer res.Body.Close()
		w.Header().Set("Content-Type", res.Header.Get("Content-Type"))
		w.WriteHeader(res.StatusCode)
		if _, err = io.Copy(w, res.Body); err != nil && r.Context().Err() == nil {
			panic(http.ErrAbortHandler)
		}
		return
	}
	http.NotFound(w, r)
}
