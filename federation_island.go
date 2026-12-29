//go:build island

package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"maps"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

// This listener is deliberately separate from the trusted local owner UI.
type federation struct {
	guestDefault         bool
	overrides            map[string]bool
	visitors             sync.Map
	central, origin, kid string
	key                  ed25519.PublicKey
	published            func() (map[string]*stage, error)
	mu                   sync.Mutex
	used                 map[string]int64
}

func federationURL(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && u.Hostname() != "" && raw == u.Scheme+"://"+u.Host && (u.Scheme == "https" || (u.Scheme == "http" && u.Hostname() == "127.0.0.1"))
}

func (s *stage) federate(config, origin, list string, port int, guestDefault bool, guestRooms string) (*http.Server, error) {
	var trust struct{ Issuer, Kid, Alg, X string }
	data, err := os.ReadFile(config)
	if err != nil {
		return nil, err
	}
	if json.Unmarshal(data, &trust) != nil || trust.Alg != "EdDSA" || !federationURL(trust.Issuer) || trust.Kid == "" {
		return nil, errors.New("invalid issuer")
	}
	key, err := base64.RawURLEncoding.DecodeString(trust.X)
	if err != nil || len(key) != ed25519.PublicKeySize {
		return nil, errors.New("invalid public key")
	}
	overrides := map[string]bool{}
	if guestRooms != "" {
		for _, item := range strings.Split(guestRooms, ",") {
			id, value, _ := strings.Cut(item, "=")
			if !validID.MatchString(id) || (value != "allow" && value != "deny") {
				return nil, errors.New("invalid guest policy")
			}
			overrides[id] = value == "allow"
		}
	}
	f := &federation{guestDefault: guestDefault, overrides: overrides, central: trust.Issuer, kid: trust.Kid, key: key, used: map[string]int64{}}
	f.published = func() (map[string]*stage, error) {
		ids := list
		rooms := map[string]*stage{}
		if file, ok := strings.CutPrefix(list, "@"); ok {
			data, err := os.ReadFile(file)
			if err != nil {
				return nil, err
			}
			ids = strings.TrimSpace(string(data))
			if ids == "" {
				return rooms, nil
			}
		}
		for _, id := range strings.Split(ids, ",") {
			id = strings.TrimSpace(id)
			entry := s.catalog.lookup(id)
			if entry == nil || !validID.MatchString(id) || entry.invite.ID != "" || len(rooms) >= 64 {
				return nil, errors.New("only local public rooms can be listed")
			}
			entry.mu.RLock()
			h := entry.hosts["self"]
			valid := entry.current == "self" && h != nil && h.data.Visibility == "public"
			entry.mu.RUnlock()
			if !valid {
				return nil, errors.New("only local public rooms can be listed")
			}
			rooms[id] = entry
		}
		return rooms, nil
	}
	if _, err := f.published(); err != nil {
		return nil, err
	}
	client := &http.Client{Timeout: 12 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	if file := os.Getenv("HARBOR_CENTRAL_CA"); file != "" {
		pem, err := os.ReadFile(file)
		roots := x509.NewCertPool()
		if err != nil || !roots.AppendCertsFromPEM(pem) {
			return nil, errors.New("invalid central CA")
		}
		client.Transport = &http.Transport{TLSClientConfig: &tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS12}}
	}
	ln, err := net.Listen("tcp4", fmt.Sprintf("127.0.0.1:%d", port))
	if err != nil {
		return nil, err
	}
	f.origin = "http://" + ln.Addr().String()
	if origin != "" {
		if !federationURL(origin) || !strings.HasPrefix(origin, "https://") {
			ln.Close()
			return nil, errors.New("external origin must use HTTPS")
		}
		f.origin = origin
	}
	srv := &http.Server{Handler: f, ReadTimeout: 10 * time.Second, WriteTimeout: 15 * time.Second}
	ctx, cancel := context.WithCancel(context.Background())
	go func() { defer cancel(); srv.Serve(ln) }()
	go f.announce(ctx, client)
	fmt.Println(f.origin)
	return srv, nil
}

type admissionClaims struct {
	jwt.RegisteredClaims
	Room   string `json:"room"`
	Action string `json:"action"`
}

func (f *federation) authorize(r *http.Request, id, action string) (string, bool) {
	raw, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !ok || len(raw) > 4096 {
		return "", false
	}
	var c admissionClaims
	t, err := jwt.ParseWithClaims(raw, &c, func(t *jwt.Token) (any, error) {
		if t.Header["kid"] != f.kid || t.Header["typ"] != "room+jwt" {
			return nil, errors.New("unexpected key or type")
		}
		return f.key, nil
	}, jwt.WithValidMethods([]string{"EdDSA"}), jwt.WithIssuer(f.central), jwt.WithAudience(f.origin), jwt.WithExpirationRequired(), jwt.WithIssuedAt())
	if err != nil || !t.Valid || c.Room != id || c.Action != action || c.Subject == "" || c.ID == "" || c.IssuedAt == nil || c.ExpiresAt.Unix()-c.IssuedAt.Unix() > 60 {
		return "", false
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	for k, until := range f.used {
		if until <= time.Now().Unix() {
			delete(f.used, k)
		}
	}
	if _, exists := f.used[c.ID]; exists {
		return "", false
	}
	f.used[c.ID] = c.ExpiresAt.Unix()
	return "remote:" + c.Subject, true
}

func (f *federation) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Host != strings.SplitN(f.origin, "://", 2)[1] {
		w.WriteHeader(403)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Access-Control-Allow-Origin", f.central)
	w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type")
	w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
	if o := r.Header.Get("Origin"); o != "" && o != f.central {
		w.WriteHeader(403)
		return
	}
	if r.Method == "OPTIONS" {
		w.WriteHeader(204)
		return
	}
	rooms, err := f.published()
	if err != nil {
		w.WriteHeader(503)
		return
	}
	if r.URL.Path == "/.well-known/room-directory" && r.Method == "GET" {
		rows := []map[string]any{}
		for id, entry := range rooms {
			entry.mu.RLock()
			h := entry.hosts["self"]
			if entry.current == "self" && h.data.Visibility == "public" && !h.unavailable(entry.now()) {
				rows = append(rows, map[string]any{"id": id, "name": id, "kind": "public", "people": len(h.data.Roles), "count": h.data.Last, "lastPostAt": h.data.LastPostAt, "hostGuests": f.guestDefault, "guests": f.allows(id)})
			}
			entry.mu.RUnlock()
		}
		respond(w, 200, map[string]any{"issuer": f.central, "origin": f.origin, "rooms": rows})
		return
	}
	parts := strings.Split(r.URL.Path, "/")
	if len(parts) != 4 || parts[1] != "federation" {
		w.WriteHeader(404)
		return
	}
	id, action := parts[2], parts[3]
	entry := rooms[id]
	if entry == nil {
		w.WriteHeader(404)
		return
	}
	entry.mu.Lock()
	defer entry.mu.Unlock()
	h := entry.hosts["self"]
	d := &h.data
	if entry.current != "self" || d.Visibility != "public" || h.unavailable(entry.now()) {
		w.WriteHeader(404)
		return
	}
	if action == "messages" && r.Method == "GET" {
		rows := make([]map[string]any, 0, len(d.Messages))
		for _, e := range d.Messages {
			row := map[string]any{"sequence": e.Sequence, "postedAt": e.PostedAt, "text": e.Text, "guestName": e.GuestName}
			if e.ReplyTo != 0 {
				row["replyTo"] = e.ReplyTo
			}
			if len(d.Reactions[e.Sequence]) > 0 {
				counts := map[string]int{}
				for _, mark := range d.Reactions[e.Sequence] {
					counts[mark]++
				}
				row["reactions"] = counts
			}
			rows = append(rows, row)
		}
		respond(w, 200, map[string]any{"messages": rows, "people": len(d.Roles), "supportsMembership": true, "supportsReactions": true, "hostGuests": f.guestDefault, "guests": f.allows(id)})
		return
	}
	if r.Method == "POST" && (action == "guest-join" || action == "guest-post" || action == "guest-react") {
		if !f.allows(id) || entry.pending != nil {
			w.WriteHeader(403)
			return
		}
		f.visit(w, r, entry, d, id, strings.TrimPrefix(action, "guest-"))
		return
	}
	if r.Method != "POST" || (action != "join" && action != "post" && action != "react" && action != "membership" && action != "leave") {
		w.WriteHeader(405)
		return
	}
	who, ok := f.authorize(r, id, action)
	if !ok {
		w.WriteHeader(401)
		return
	}
	joined := d.Roles[who] == "writer"
	if action == "membership" {
		// Only the authenticated participant can query their own role.
		respond(w, 200, map[string]bool{"joined": joined})
		return
	}
	if entry.pending != nil {
		w.WriteHeader(423)
		return
	}
	if action == "join" || action == "leave" {
		want := action == "join"
		if joined != want {
			next := *d
			next.Roles = maps.Clone(d.Roles)
			if want {
				next.Roles[who] = "writer"
			} else {
				delete(next.Roles, who)
			}
			if !entry.commitRoom(w, d, next, entry.guestNames) {
				return
			}
		}
		respond(w, 200, map[string]bool{"joined": want})
		return
	}
	if !joined {
		w.WriteHeader(403)
		return
	}
	if action == "react" {
		var reaction reactionRequest
		if !decodePost(w, r, &reaction) {
			w.WriteHeader(400)
			return
		}
		entry.react(w, d, who, reaction)
		return
	}
	var msg struct {
		ID, Text string
		ReplyTo  int
	}
	if !decodePost(w, r, &msg) || msg.ReplyTo < 0 || msg.ReplyTo > d.Last || len(msg.ID) > 96 || msg.ID == "" || strings.TrimSpace(msg.Text) == "" || len(msg.Text) > 8192 {
		w.WriteHeader(400)
		return
	}
	for _, e := range d.Messages {
		if e.Author == who && e.PostID == msg.ID {
			if e.Text != msg.Text || e.ReplyTo != msg.ReplyTo {
				w.WriteHeader(409)
				return
			}
			respond(w, 200, e.Sequence)
			return
		}
	}
	entry.checkpoint = nil
	entry.restoreToken = ""
	next := *d
	next.Last++
	next.LastPostAt = entry.now().UnixMilli()
	next.Messages = append(next.Messages, event{ReplyTo: msg.ReplyTo, PostedAt: next.LastPostAt, PostID: msg.ID, Author: who, Text: msg.Text, Sequence: next.Last})
	if !entry.commitRoom(w, d, next, entry.guestNames) {
		return
	}
	if entry.notices != nil {
		entry.notices.posted(d.Visibility, d.ID, d.Last, msg.Text)
	}
	respond(w, 201, d.Last)
}

// Notify only the configured issuer. Never follow redirects to a login page.
func (f *federation) announce(ctx context.Context, client *http.Client) {
	defer client.CloseIdleConnections()
	body, _ := json.Marshal(map[string]string{"origin": f.origin})
	for delay := time.Minute; ; {
		req, err := http.NewRequestWithContext(ctx, "POST", f.central+"/federation/register", bytes.NewReader(body))
		if err != nil {
			return
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", f.central)
		req.Header.Set("X-Room-UI", "1")
		if os.Getenv("HARBOR_ACCESS_ORIGIN") == f.central && strings.HasPrefix(f.central, "https://") {
			if token := os.Getenv("HARBOR_ACCESS_TOKEN"); token != "" {
				req.AddCookie(&http.Cookie{Name: "CF_Authorization", Value: token})
			}
		}
		resp, err := client.Do(req)
		if ctx.Err() != nil {
			if resp != nil {
				resp.Body.Close()
			}
			return
		}
		if err == nil {
			var accepted bool
			ok := resp.StatusCode == 200 && json.NewDecoder(http.MaxBytesReader(nil, resp.Body, 256)).Decode(&accepted) == nil && accepted
			resp.Body.Close()
			if ok {
				log.Print("federation registered")
				return
			}
			log.Printf("federation registration refused (%d)", resp.StatusCode)
			if resp.StatusCode < 400 || resp.StatusCode == 400 || resp.StatusCode == 401 || resp.StatusCode == 403 {
				return
			}
		}
		log.Printf("federation registration pending, retry in %s", delay)
		select {
		case <-ctx.Done():
			return
		case <-time.After(delay):
		}
		delay = min(delay*2, 15*time.Minute)
	}
}

type reactionRequest struct {
	Mine     bool    `json:"mine"`
	Sequence int     `json:"sequence"`
	Mark     *string `json:"mark"`
}

// Only the authenticated member may read their selections. The public
// history contains totals, never the participant keys used by the archive.
func (entry *stage) react(w http.ResponseWriter, d *room, who string, req reactionRequest) {
	if req.Mine {
		mine := map[int]string{}
		for _, e := range d.Messages {
			if mark := d.Reactions[e.Sequence][who]; mark != "" {
				mine[e.Sequence] = mark
			}
		}
		respond(w, 200, mine)
		return
	}
	if req.Sequence < 1 || req.Sequence > len(d.Messages) || req.Mark == nil {
		w.WriteHeader(400)
		return
	}
	mark := *req.Mark
	switch mark {
	case "", "👍", "❤️", "😄", "🎉", "🙏":
	default:
		w.WriteHeader(400)
		return
	}
	if d.Reactions[req.Sequence][who] != mark {
		next := *d
		next.Reactions = maps.Clone(d.Reactions)
		if next.Reactions == nil {
			next.Reactions = map[int]map[string]string{}
		}
		selections := maps.Clone(next.Reactions[req.Sequence])
		if selections == nil {
			selections = map[string]string{}
		}
		if mark == "" {
			delete(selections, who)
		} else {
			selections[who] = mark
		}
		if len(selections) == 0 {
			delete(next.Reactions, req.Sequence)
		} else {
			next.Reactions[req.Sequence] = selections
		}
		if !entry.commitRoom(w, d, next, entry.guestNames) {
			return
		}
		entry.checkpoint = nil
		entry.restoreToken = ""
	}
	respond(w, 200, true)
}
