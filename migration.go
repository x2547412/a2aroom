package main

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"slices"
)

const preparePath = idPath + "/migrations/beta"

type event struct {
	ReplyTo    int    `json:"replyTo,omitempty"`
	PostedAt   int64  `json:"postedAt,omitempty"`
	GuestName  string `json:"guestName,omitempty"`
	PostID     string `json:"post_id,omitempty"`
	Sequence   int    `json:"sequence"`
	Author     string `json:"author"`
	Text       string `json:"text"`
	Attachment string `json:"attachment,omitempty"`
}

type room struct {
	Reactions   map[int]map[string]string `json:"reactions,omitempty"`
	LastPostAt  int64                     `json:"lastPostAt,omitempty"`
	ID          string                    `json:"id"`
	Host        string                    `json:"host"`
	Visibility  string                    `json:"visibility"`
	Last        int                       `json:"last"`
	Messages    []event                   `json:"messages"`
	Attachments map[string][]byte         `json:"attachments"`
	Roles       map[string]string         `json:"roles"`
}

func publicFixture() room {
	return room{ID: roomID, Host: "alpha", Visibility: "public", Last: 1,
		Messages:    []event{{Sequence: 1, Author: accountName, Text: "テスト投稿", Attachment: "sample.txt"}},
		Attachments: map[string][]byte{"sample.txt": []byte("fixture\n")},
		Roles:       map[string]string{accountName: "owner", "author": "writer", "guest": "reader"}}
}

type manifest struct {
	Last   int               `json:"last"`
	Events []string          `json:"events_sha256"`
	Files  map[string]string `json:"attachments_sha256"`
	Roles  map[string]string `json:"roles"`
}

func inspect(r room, host, id string) (manifest, error) {
	if r.ID != id || r.Host != host || r.Visibility != "public" || r.Roles[accountName] != "owner" || r.Last != len(r.Messages) {
		return manifest{}, fmt.Errorf("invalid public room on %s", host)
	}
	m := manifest{Last: r.Last, Files: make(map[string]string), Roles: maps.Clone(r.Roles)}
	for i, e := range r.Messages {
		if e.Sequence != i+1 {
			return manifest{}, fmt.Errorf("sequence gap at %d", i+1)
		}
		if e.Attachment != "" {
			if _, ok := r.Attachments[e.Attachment]; !ok {
				return manifest{}, fmt.Errorf("missing attachment at %d", i+1)
			}
		}
		b, err := json.Marshal(struct {
			event
			Reactions map[string]string `json:"reactions,omitempty"`
		}{e, r.Reactions[e.Sequence]})
		if err != nil {
			return manifest{}, err
		}
		m.Events = append(m.Events, fmt.Sprintf("%x", sha256.Sum256(b)))
	}
	for name, data := range r.Attachments {
		m.Files[name] = fmt.Sprintf("%x", sha256.Sum256(data))
	}
	return m, nil
}

func (m manifest) equal(other manifest) bool {
	return m.Last == other.Last && slices.Equal(m.Events, other.Events) && maps.Equal(m.Files, other.Files) && maps.Equal(m.Roles, other.Roles)
}

type migration struct {
	Path      string   `json:"path"`
	Restoring bool     `json:"restoring,omitempty"`
	ID        string   `json:"id"`
	Before    manifest `json:"before"`
}

func (m migration) approvalPath() string { return m.Path + "/" + m.ID + "/approve" }

// Called under the same lock as appends. The first transfer is one-way.
// Serialize the local export to keep all mutable state independent.
func (s *stage) prepare(w http.ResponseWriter) {
	if s.current != s.source || s.pending != nil {
		w.WriteHeader(409)
		return
	}
	if s.hosts[s.source].unavailable(s.now()) || s.hosts[s.target].unavailable(s.now()) {
		w.WriteHeader(503)
		return
	}
	source := s.hosts[s.source].data
	before, err := inspect(source, s.source, s.roomID)
	if err != nil {
		http.Error(w, err.Error(), 409)
		return
	}
	data, err := json.Marshal(source)
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	var candidate room
	if err = json.Unmarshal(data, &candidate); err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	if denied := s.hosts[s.target].admission.reserve(s.roomID); denied != nil {
		respond(w, denied.Status, denied)
		return
	}
	candidate.Host = s.target
	s.hosts[s.target].data = candidate
	s.pending = &migration{Path: s.preparePath, ID: token(), Before: before}
	respond(w, 200, s.pending)
}

func (s *stage) abort() {
	s.hosts[s.target].admission.release(s.roomID)
	s.hosts[s.target].data = room{}
	s.pending = nil
}

// Recompute from both live stores at approval, never trust imported hashes.
func (s *stage) approve(w http.ResponseWriter) {
	before := s.pending.Before
	names := []string{s.source, s.target}
	if s.pending.Restoring {
		names = []string{s.target}
	}
	for _, name := range names {
		if s.hosts[name].unavailable(s.now()) {
			s.abort()
			w.WriteHeader(503)
			return
		}
		actual, err := inspect(s.hosts[name].data, name, s.roomID)
		if err != nil || !before.equal(actual) {
			s.abort()
			http.Error(w, "migration verification failed on "+name, 409)
			return
		}
	}
	s.checkpoint = nil
	s.restoreToken = ""
	s.current = s.target
	s.pending = nil
	respond(w, 200, s.address(s.current))
}
