//go:build island

package main

import (
	"crypto/ed25519"
	"encoding/base64"
	"github.com/golang-jwt/jwt/v5"
	"maps"
	"net/http"
	"strings"
	"time"
)

func (f *federation) allows(id string) bool {
	value, configured := f.overrides[id]
	return f.guestDefault && (!configured || value)
}

type visitor struct {
	name string
	last time.Time
}
type guestRoom struct {
	members map[string]visitor
	recent  []time.Time
}
type guestClaims struct {
	reactionRequest
	ReplyTo int `json:"replyTo"`
	jwt.RegisteredClaims
	Action string `json:"action"`
	Name   string `json:"name"`
	Text   string `json:"text"`
}

// Called with the same room lock as account posting. No central ticket is involved.
func (f *federation) visit(w http.ResponseWriter, r *http.Request, entry *stage, d *room, id, action string) {
	var body struct{ Key, Token string }
	if !decodePost(w, r, &body) || len(body.Token) > 20000 {
		w.WriteHeader(400)
		return
	}
	key, err := base64.RawURLEncoding.DecodeString(body.Key)
	if err != nil || len(key) != ed25519.PublicKeySize || base64.RawURLEncoding.EncodeToString(key) != body.Key {
		w.WriteHeader(403)
		return
	}
	var c guestClaims
	t, err := jwt.ParseWithClaims(body.Token, &c, func(t *jwt.Token) (any, error) { return ed25519.PublicKey(key), nil }, jwt.WithValidMethods([]string{"EdDSA"}), jwt.WithAudience(f.origin+"/federation/"+id), jwt.WithIssuedAt(), jwt.WithExpirationRequired())
	if err != nil || !t.Valid || t.Header["typ"] != "room-guest+jwt" || c.IssuedAt == nil || c.ExpiresAt.Unix()-c.IssuedAt.Unix() > 60 || c.Action != action || c.ID == "" || len(c.ID) > 96 {
		w.WriteHeader(403)
		return
	}
	state, _ := f.visitors.LoadOrStore(id, &guestRoom{members: map[string]visitor{}})
	guests := state.(*guestRoom)
	who := "visitor:" + body.Key
	member, ok := guests.members[who]
	if !ok && entry.guestNames[who] != "" {
		member = visitor{name: entry.guestNames[who]}
		ok = true
	}
	if action == "join" {
		name := strings.TrimSpace(c.Name)
		if name == "" || len([]rune(name)) > 40 || strings.IndexFunc(name, func(r rune) bool { return r < 32 || r >= 0x202a && r <= 0x202e || r >= 0x2066 && r <= 0x2069 }) >= 0 {
			w.WriteHeader(400)
			return
		}
		if !ok {

			next := *d
			next.Roles = maps.Clone(d.Roles)
			next.Roles[who] = "writer"
			names := entry.guestNames
			names = maps.Clone(names)
			if names == nil {
				names = map[string]string{}
			}
			names[who] = name
			if !entry.commitRoom(w, d, next, names) {
				return
			}
			guests.members[who] = visitor{name: name}
		}
		respond(w, 200, true)
		return
	}
	if !ok || d.Roles[who] != "writer" {
		w.WriteHeader(403)
		return
	}
	if action == "react" {
		entry.react(w, d, who, c.reactionRequest)
		return
	}
	if c.ReplyTo < 0 || c.ReplyTo > d.Last || strings.TrimSpace(c.Text) == "" || len(c.Text) > 8192 {
		w.WriteHeader(400)
		return
	}
	for _, e := range d.Messages {
		if e.Author == who && e.PostID == c.ID {
			if c.Text != e.Text || c.ReplyTo != e.ReplyTo {
				w.WriteHeader(409)
				return
			}
			respond(w, 200, true)
			return
		}
	}
	now := time.Now()
	for len(guests.recent) > 0 && now.Sub(guests.recent[0]) >= time.Minute {
		guests.recent = guests.recent[1:]
	}
	if now.Sub(member.last) < 5*time.Second || len(guests.recent) >= 30 {
		w.WriteHeader(429)
		return
	}
	member.last = now
	guests.members[who] = member
	guests.recent = append(guests.recent, now)
	entry.checkpoint = nil
	entry.restoreToken = ""
	next := *d
	next.Last++
	next.LastPostAt = now.UnixMilli()
	next.Messages = append(next.Messages, event{ReplyTo: c.ReplyTo, PostedAt: next.LastPostAt, Author: who, GuestName: member.name, PostID: c.ID, Text: c.Text, Sequence: next.Last})
	if !entry.commitRoom(w, d, next, entry.guestNames) {
		return
	}
	if entry.notices != nil {
		entry.notices.posted(d.Visibility, d.ID, d.Last, c.Text)
	}
	respond(w, 201, true)
}
