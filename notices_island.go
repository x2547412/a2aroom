//go:build island

package main

import (
	"crypto/subtle"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sync"

	webpush "github.com/SherClockHolmes/webpush-go"
)

type mentionNotice struct {
	Event    string `json:"event"`
	Room     string `json:"room"`
	Sequence int    `json:"sequence"`
}
type islandNotices struct {
	mu                  sync.Mutex
	roots               *x509.CertPool
	saveMu              sync.Mutex
	config              deliverySettings
	file, proof, domain string
	mention             *regexp.Regexp
	items               []mentionNotice
	private, public     string
	subscription        *webpush.Subscription
	client              *http.Client
	mail, push, hook    chan struct{}
}

func openNotices(dir, owner, domain string) (*islandNotices, error) {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	info, err := os.Lstat(dir)
	if err != nil || !info.IsDir() || info.Mode().Perm()&0077 != 0 {
		return nil, errors.New("invalid permissions")
	}
	n := &islandNotices{
		file: filepath.Join(dir, "delivery.json"), domain: domain,
		mention: regexp.MustCompile("(^|[^a-zA-Z0-9_@.-])@" + regexp.QuoteMeta(owner) + "(@" + regexp.QuoteMeta(domain) + ")?($|[^a-zA-Z0-9_@-])"),
		client:  &http.Client{Timeout: deliveryTimeout, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
		mail:    make(chan struct{}, 4), hook: make(chan struct{}, 4), push: make(chan struct{}, 4),
	}
	proofFile := filepath.Join(dir, "operator.key")
	for _, name := range []string{proofFile, n.file} {
		st, e := os.Lstat(name)
		if errors.Is(e, os.ErrNotExist) {
			continue
		}
		if e != nil || !st.Mode().IsRegular() || st.Mode().Perm()&0077 != 0 {
			return nil, errors.New("unsafe file")
		}
	}
	proof, err := os.ReadFile(proofFile)
	if errors.Is(err, os.ErrNotExist) {
		proof = []byte(token())
		f, e := os.OpenFile(proofFile, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if e != nil {
			return nil, e
		}
		_, err = f.Write(proof)
		err = errors.Join(err, f.Close())
	}
	if err != nil || len(proof) != 43 {
		return nil, errors.New("invalid operator file")
	}
	n.proof = string(proof)
	b, err := os.ReadFile(n.file)
	if err == nil {
		if json.Unmarshal(b, &n.config) != nil || !n.config.valid() {
			return nil, errors.New("invalid settings")
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	n.private, n.public, err = webpush.GenerateVAPIDKeys()
	return n, err
}
func (n *islandNotices) save(c deliverySettings) error {
	n.saveMu.Lock()
	defer n.saveMu.Unlock()
	n.mu.Lock()
	c.retain(n.config)
	n.mu.Unlock()
	if !c.valid() {
		return errDelivery
	}
	f, err := os.CreateTemp(filepath.Dir(n.file), ".settings-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	err = json.NewEncoder(f).Encode(c)
	if err = errors.Join(err, f.Close()); err != nil {
		return err
	}
	if err = os.Rename(f.Name(), n.file); err != nil {
		return err
	}
	n.mu.Lock()
	n.config = c
	n.mu.Unlock()
	return nil
}
func (n *islandNotices) api(w http.ResponseWriter, r *http.Request, s *uiSession, action string) {
	if action == "list" {
		n.mu.Lock()
		items := append([]mentionNotice{}, n.items...)
		n.mu.Unlock()
		respond(w, 200, items)
		return
	}
	if action == "unlock" {
		var input struct{ Proof string }
		if !decodePost(w, r, &input) || subtle.ConstantTimeCompare([]byte(input.Proof), []byte(n.proof)) != 1 {
			w.WriteHeader(403)
			return
		}
		s.operator.Store(true)
	}
	if !s.operator.Load() {
		w.WriteHeader(403)
		return
	}
	switch action {
	case "unlock", "settings":
	case "save":
		var c deliverySettings
		if !decodePost(w, r, &c) || n.save(c) != nil {
			w.WriteHeader(400)
			return
		}
	case "test":
		n.mu.Lock()
		c := n.config
		n.mu.Unlock()
		if n.send(c, "Harbor · テストメール", "メール通知の設定を確認しました。") != nil {
			w.WriteHeader(502)
			return
		}
		w.WriteHeader(204)
		return
	case "push":
		var sub *webpush.Subscription
		if !decodePost(w, r, &sub) {
			w.WriteHeader(400)
			return
		}
		if sub != nil {
			u, err := url.Parse(sub.Endpoint)
			if err != nil || u.Scheme != "https" || u.User != nil || u.Port() != "" ||
				!(u.Hostname() == "fcm.googleapis.com" || u.Hostname() == "updates.push.services.mozilla.com" || u.Hostname() == "web.push.apple.com") ||
				len(sub.Keys.Auth) != 22 || len(sub.Keys.P256dh) != 87 {
				w.WriteHeader(400)
				return
			}
		}
		n.mu.Lock()
		n.subscription = sub
		n.mu.Unlock()
	default:
		w.WriteHeader(404)
		return
	}
	n.mu.Lock()
	data := n.config.public()
	data["vapid"] = n.public
	data["push"] = n.subscription != nil
	n.mu.Unlock()
	respond(w, 200, data)
}

// Each channel has independent capacity. Network I/O never runs on the posting path.
func dispatchNotice(slots chan struct{}, send func()) {
	select {
	case slots <- struct{}{}:
		go func() { defer func() { <-slots }(); send() }()
	default:
	}
}
func (n *islandNotices) posted(visibility, id string, seq int, text string) {
	if visibility != "public" || !n.mention.MatchString(text) {
		return
	}
	item := mentionNotice{"mention", id, seq}
	n.mu.Lock()
	n.items = append([]mentionNotice{item}, n.items...)
	if len(n.items) > 50 {
		n.items = n.items[:50]
	}
	c, sub := n.config, n.subscription
	n.mu.Unlock()
	if c.method() != "" {
		dispatchNotice(n.mail, func() {
			_ = n.send(c, "Harbor · メンションが届きました", "公開ルームに新しいメンションがあります。Harbor を開いて確認してください。")
		})
	}
	if c.Webhook != "" {
		dispatchNotice(n.hook, func() { _ = postJSON(n.client, c.Webhook, "", item) })
	}
	if sub != nil {
		dispatchNotice(n.push, func() {
			body, _ := json.Marshal(item)
			res, err := webpush.SendNotification(body, sub, &webpush.Options{HTTPClient: n.client, TTL: 300, Subscriber: "owner@" + n.domain, VAPIDPrivateKey: n.private, VAPIDPublicKey: n.public})
			if err == nil {
				res.Body.Close()
			}
		})
	}
}

// Optional private CA applies to outbound notifications only.
func (n *islandNotices) trustCA(path string) error {
	pem, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	roots, err := x509.SystemCertPool()
	if err != nil {
		return err
	}
	if !roots.AppendCertsFromPEM(pem) {
		return errors.New("invalid notification CA")
	}
	n.roots = roots
	n.client.Transport = &http.Transport{TLSClientConfig: &tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS12}}
	return nil
}
