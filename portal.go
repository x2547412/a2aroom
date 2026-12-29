package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

type uiSession struct {
	operator atomic.Bool
	mu       sync.Mutex
	client   client
	rooms    map[string]grant
}

type portal struct {
	instance *stage
	notices  localNotices
	web      bool
	client   client
	sessions sync.Map
}

func retiredPath(path string) bool {
	return path == "/ui" || path == "/lp" || strings.HasPrefix(path, "/ui/") || strings.HasPrefix(path, "/lp/")
}

// Keep native host endpoints separate from browser requests at the shared root.
func browserRequest(r *http.Request) bool {
	if r.Method == "POST" {
		return r.Header.Get("X-Room-UI") == "1"
	}
	if r.Method != "GET" {
		return false
	}
	if r.URL.Path == "/" {
		return true
	}
	file := strings.TrimPrefix(r.URL.Path, "/")
	if !fs.ValidPath(file) {
		return false
	}
	info, err := fs.Stat(assets, assetDir+file)
	return err == nil && !info.IsDir()
}

func (s *stage) withUI(e *endpoint, web bool, next http.Handler) http.Handler {
	p := &portal{instance: s, notices: s.notices, web: web, client: s.newClient()}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if retiredPath(r.URL.Path) {
			http.NotFound(w, r)
			return
		}
		if !browserRequest(r) {
			next.ServeHTTP(w, r)
			return
		}
		if "https://"+r.Host != e.origin {
			w.WriteHeader(403)
			return
		}
		w.Header().Set("Content-Security-Policy", "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; style-src 'self' 'unsafe-inline'")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if r.Method == "GET" {
			file := strings.TrimPrefix(r.URL.Path, "/")
			if file == "" {
				file = "index.html"
			}
			data, err := assets.ReadFile(assetDir + file)
			if err != nil {
				http.NotFound(w, r)
				return
			}
			if file == "index.html" {
				data = []byte(strings.ReplaceAll(string(data), "{{Product}}", productName))
			}
			http.ServeContent(w, r, file, time.Time{}, bytes.NewReader(data))
			return
		}
		if r.Method != "POST" || r.Header.Get("X-Room-UI") != "1" {
			w.WriteHeader(403)
			return
		}
		p.api(w, r)
	})
}

func decodePost(w http.ResponseWriter, r *http.Request, data any) bool {
	return json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(data) == nil
}
func (p *portal) api(w http.ResponseWriter, r *http.Request) {
	path := strings.TrimPrefix(r.URL.Path, "/")
	if path == "status" {
		res, err := p.client.directory.request(r.Context(), "GET", "/health", "")
		if err == nil {
			defer res.Body.Close()
		}
		respond(w, 200, map[string]bool{"online": err == nil && res.StatusCode == 204, "web": p.web, "independent": p.client.directory.publicOrigin != p.client.directory.origin})
		return
	}
	if path == "login" {
		// Local staging identity. The browser never receives the owner credential.
		c := p.client
		var key string
		if err := c.central("POST", "/login", &key); err != nil || key == "" {
			w.WriteHeader(503)
			return
		}
		c.owner = key
		sess := &uiSession{client: c, rooms: map[string]grant{}}
		ids := []string{"studio", "notes"}
		if p.instance.archive != nil {
			ids = append(ids, p.instance.archive.memberships()...)
		}
		for _, id := range ids {
			if err := sess.discover(id); err != nil {
				w.WriteHeader(503)
				return
			}
		}
		sid := token()
		p.sessions.Store(sid, sess)
		respond(w, 200, sid)
		return
	}
	v, ok := p.sessions.Load(r.Header.Get("X-Room-Session"))
	if !ok {
		w.WriteHeader(401)
		return
	}
	if path == "logout" {
		p.sessions.Delete(r.Header.Get("X-Room-Session"))
		w.WriteHeader(http.StatusNoContent)
		return
	}
	sess := v.(*uiSession)
	action, id, _ := strings.Cut(path, "/")
	if action == "notices" && p.notices != nil {
		w.Header().Set("Cache-Control", "no-store")
		p.notices.api(w, r, sess, id)
		return
	}
	sess.mu.Lock()
	defer sess.mu.Unlock()
	if path == "rooms" {
		ids := make([]string, 0, len(sess.rooms))
		for id := range sess.rooms {
			ids = append(ids, id)
		}
		sort.Strings(ids)
		respond(w, 200, ids)
		return
	}
	// Preview only the public demo rooms. Discovery must not join a room.
	if path == "directory" {
		previews := make([]map[string]any, 0)
		probe := uiSession{client: sess.client, rooms: map[string]grant{}}
		for _, name := range demoRooms {
			if err := probe.discover(name); err != nil {
				w.WriteHeader(503)
				return
			}
			c := probe.client
			c.scope = roomScope(name, "self")
			data, notice, err := c.read(probe.rooms[name], p.web)
			if err != nil || notice != nil || data.Visibility != "public" {
				continue
			}
			previews = append(previews, map[string]any{"id": name, "people": len(data.Roles), "last": data.Last})
		}
		respond(w, 200, previews)
		return
	}
	if !validID.MatchString(id) {
		w.WriteHeader(400)
		return
	}
	if action == "discover" {
		_, known := sess.rooms[id]
		if err := sess.discover(id); err != nil {
			if errors.Is(err, errNotFound) {
				w.WriteHeader(404)
			} else {
				w.WriteHeader(503)
			}
			return
		}
		if p.instance.archive != nil && p.instance.archive.remember(id) != nil {
			if !known {
				delete(sess.rooms, id)
			}
			w.WriteHeader(503)
			return
		}
		w.WriteHeader(204)
		return
	}
	g, ok := sess.rooms[id]
	if !ok {
		w.WriteHeader(403)
		return
	}
	// No directory lookup or relay fallback for a local read or write.
	c := sess.client
	c.scope = roomScope(id, g.Route.Host)
	switch action {
	case "read":
		data, n, err := c.read(g, p.web)
		if n != nil {
			w.WriteHeader(410)
			return
		}
		if err != nil {
			w.WriteHeader(502)
			return
		}
		respond(w, 200, data)
	case "post":
		var req struct{ ID, Text string }
		if !decodePost(w, r, &req) || req.ID == "" || len(req.ID) > 128 || len(req.Text) > 8192 || strings.TrimSpace(req.Text) == "" {
			w.WriteHeader(400)
			return
		}
		out := outgoing{id: req.ID, text: req.Text, state: unsent}
		if err := out.send(c, g, p.web); err != nil {
			respond(w, 502, out.state)
			return
		}
		respond(w, 200, out.sequence)
	default:
		w.WriteHeader(404)
	}
}

func (sess *uiSession) discover(id string) error {
	c := sess.client
	c.scope = roomScope(id, "self")
	g, err := c.connect(c.idPath)
	if err != nil {
		return err
	}
	if g.Route.Host != "self" {
		return errNotFound
	}
	sess.rooms[id] = g
	return nil
}

var demoRooms = []string{"studio", "notes", "ideas"}

func (s *stage) seedUI() error {
	for _, id := range demoRooms {
		if s.catalog.lookup(id) != nil {
			continue
		}
		c, err := s.newClient().create(creation{ID: id, Host: "self"})
		if err != nil {
			return err
		}
		g, err := c.connect(c.idPath)
		if err != nil {
			return err
		}
		text := map[string]string{"studio": "次の展示に向けて、候補の写真をここに集めましょう。", "notes": "打ち合わせのメモを残す場所です。", "ideas": "展示タイトルの候補を持ち寄りましょう。"}[id]
		if err = compose(text).send(c, g, false); err != nil {
			return err
		}
	}
	return nil
}

func (s *stage) stopCentral() error {
	return errors.Join(s.central.server.Close(), s.relay.server.Close())
}

func (s *stage) runUI() error {
	if err := s.seedUI(); err != nil {
		return err
	}
	// Browser bridge on loopback only. Keep the temporary CA out of the OS keychain.
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return err
	}
	return s.serveBrowser(ln, ln.Addr().String(), s.hosts["self"].endpoint)
}

func (s *stage) serveBrowser(ln net.Listener, address string, self *endpoint) error {
	target, err := url.Parse(self.origin)
	if err != nil {
		ln.Close()
		return err
	}
	proxy := &httputil.ReverseProxy{Transport: self.client.Transport, Rewrite: func(req *httputil.ProxyRequest) {
		req.SetURL(target)
		req.Out.Host = target.Host
		req.Out.Header.Del("Cookie")
		req.Out.Header.Del("Authorization")
	}}
	origin := "http://" + address
	server := &http.Server{ReadTimeout: 10 * time.Second, WriteTimeout: 15 * time.Second, Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != address || (r.Method != "GET" && r.Header.Get("Origin") != origin) {
			w.WriteHeader(403)
			return
		}
		if id, ok := strings.CutPrefix(r.URL.Path, "/rooms/"); ok && r.Method == "GET" && self == s.central {
			if !validID.MatchString(id) || s.catalog.lookup(id) == nil {
				http.NotFound(w, r)
				return
			}
			http.Redirect(w, r, "/?room="+id, http.StatusFound)
			return
		}
		if retiredPath(r.URL.Path) {
			http.NotFound(w, r)
			return
		}
		if !browserRequest(r) {
			w.WriteHeader(403)
			return
		}
		proxy.ServeHTTP(w, r)
	})}
	defer server.Close()
	go func() {
		if err := server.Serve(ln); err != nil && err != http.ErrServerClosed {
			panic(err)
		}
	}()
	fmt.Println(origin + "/")
	input := bufio.NewScanner(os.Stdin)
	for input.Scan() {
		switch input.Text() {
		case "stop":
			if self == s.central {
				continue
			}
			if err := s.stopCentral(); err != nil {
				return err
			}
			fmt.Println("中央・リレー停止")
		case "quit":
			return nil
		}
	}
	return input.Err()
}
