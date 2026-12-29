package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"errors"
	"io"
	"net/http"
	"os/exec"
	"strconv"
	"strings"
	"sync"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type invitation struct {
	ID    string `json:"id"`
	Token string `json:"token"`
}

func (i invitation) path() string { return "/invite/" + i.ID }

// Staging-only delivery store. No MLS provider or decryption keys.
type mailbox struct {
	mu     sync.Mutex
	frames [][]byte
	epoch  uint64
	audit  []string
}

type publicFeeds struct {
	mu              sync.Mutex
	ranking, search []string
}

func (f *publicFeeds) collect(visibility string, body []byte) {
	if visibility != "public" {
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.ranking = append(f.ranking, string(body))
	f.search = append(f.search, string(body))
}

func (s *stage) deliver(w http.ResponseWriter, r *http.Request) {
	if !authenticated(r, s.invite.Token) {
		w.WriteHeader(401)
		return
	}
	box := &s.hosts[s.source].inbox
	if r.Method == "GET" {
		box.mu.Lock()
		defer box.mu.Unlock()
		respond(w, 200, box.frames)
		return
	}
	if r.Method != "POST" {
		w.WriteHeader(405)
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 64<<10))
	if err != nil {
		w.WriteHeader(413)
		return
	}
	// Parse the complete MLS frame with OpenMLS, including the group binding.
	cmd := exec.CommandContext(r.Context(), mlsBin, "--inspect", s.invite.ID)
	cmd.Stdin = bytes.NewReader(body)
	out, err := cmd.Output()
	if err != nil {
		var failure *exec.ExitError
		if errors.As(err, &failure) && failure.ExitCode() == 1 {
			w.WriteHeader(400)
		} else {
			w.WriteHeader(503)
		}
		return
	}
	epoch, err := strconv.ParseUint(strings.TrimSpace(string(out)), 10, 64)
	if err != nil {
		w.WriteHeader(503)
		return
	}
	box.mu.Lock()
	defer box.mu.Unlock()
	if epoch < box.epoch {
		w.WriteHeader(409)
		return
	}
	box.epoch = epoch
	box.frames = append(box.frames, body)
	box.audit = append(box.audit, "invite stored epoch="+strconv.FormatUint(epoch, 10))
	s.feeds.collect("invite", body)
	w.WriteHeader(201)
}

func (s *stage) relayInvite(w http.ResponseWriter, r *http.Request) {
	if !authenticated(r, s.invite.Token) {
		w.WriteHeader(401)
		return
	}
	res, err := s.hosts[s.source].send(r.Context(), r.Method, s.invite.path(), s.invite.Token, r.Body)
	if err != nil {
		w.WriteHeader(502)
		return
	}
	defer res.Body.Close()
	if res.TLS == nil || res.TLS.CurveID != tls.X25519MLKEM768 {
		w.WriteHeader(502)
		return
	}
	w.Header().Set("Content-Type", res.Header.Get("Content-Type"))
	w.WriteHeader(res.StatusCode)
	if _, err := io.Copy(w, res.Body); err != nil {
		panic(http.ErrAbortHandler)
	}
}

// The staging MCP read tool has no local MLS device. Never open the inbox.
func roomTools(known func(string) bool) http.Handler {
	server := mcp.NewServer(&mcp.Implementation{Name: "room-stage", Version: "0.1"}, nil)
	type input struct {
		Room string `json:"room_id"`
	}
	mcp.AddTool(server, &mcp.Tool{Name: "read_room", Description: "招待制ルームを読む"}, func(_ context.Context, _ *mcp.CallToolRequest, in input) (*mcp.CallToolResult, any, error) {
		if !known(in.Room) {
			return nil, nil, errors.New("ルームが見つかりません")
		}
		return nil, nil, errors.New("暗号化非対応")
	})
	return mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return server }, &mcp.StreamableHTTPOptions{Stateless: true, JSONResponse: true})
}
