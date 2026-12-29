//go:build island

package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
)

type roomFile struct {
	Version int
	Data    room
	Guests  map[string]string
}

type archive struct {
	dir    string
	lock   *os.File
	mu     sync.Mutex
	joined map[string]bool
}

func openArchive(dir string) (*archive, error) {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	lock, err := os.OpenFile(filepath.Join(dir, "lock"), os.O_RDWR|os.O_CREATE, 0600)
	if err != nil {
		return nil, err
	}
	if err = syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		lock.Close()
		return nil, errors.New("room storage already in use or unavailable")
	}
	return &archive{dir: dir, lock: lock, joined: map[string]bool{}}, nil
}

// Keep the previous complete version until the new file is flushed.
func (a *archive) write(name string, data any) error {
	f, err := os.CreateTemp(a.dir, ".pending-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	err = json.NewEncoder(f).Encode(data)
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), filepath.Join(a.dir, name))
}
func (a *archive) save(d room, names map[string]string) error {
	return a.write(d.ID+".json", roomFile{1, d, names})
}
func (a *archive) remember(id string) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.joined[id] {
		return nil
	}
	if err := a.write(id+".joined", true); err != nil {
		return err
	}
	a.joined[id] = true
	return nil
}
func (a *archive) memberships() []string {
	a.mu.Lock()
	defer a.mu.Unlock()
	var ids []string
	for id := range a.joined {
		ids = append(ids, id)
	}
	return ids
}

func (a *archive) restore(s *stage) error {
	files, err := os.ReadDir(a.dir)
	if err != nil {
		return err
	}
	for _, file := range files {
		id, ok := strings.CutSuffix(file.Name(), ".json")
		if !ok {
			continue
		}
		if !validID.MatchString(id) || !file.Type().IsRegular() {
			return errors.New("invalid room file")
		}
		data, err := os.ReadFile(filepath.Join(a.dir, file.Name()))
		if err != nil {
			return err
		}
		var saved roomFile
		if json.Unmarshal(data, &saved) != nil || saved.Version != 1 {
			return errors.New("unsupported or damaged room file: " + id)
		}
		if _, err = inspect(saved.Data, "self", id); err != nil {
			return err
		}
		if _, err = s.newClient().create(creation{ID: id, Host: "self"}); err != nil {
			return err
		}
		entry := s.catalog.lookup(id)
		entry.hosts["self"].data = saved.Data
		entry.guestNames = saved.Guests
	}
	for _, file := range files {
		if id, ok := strings.CutSuffix(file.Name(), ".joined"); ok {
			if s.catalog.lookup(id) == nil {
				return errors.New("missing joined room: " + id)
			}
			a.joined[id] = true
		}
	}
	s.archive = a
	return nil
}
func (a *archive) attach(s *stage) error {
	for id, entry := range s.catalog.rooms {
		entry.archive = a
		if _, err := os.Stat(filepath.Join(a.dir, id+".json")); os.IsNotExist(err) {
			if err = a.save(entry.hosts["self"].data, nil); err != nil {
				return err
			}
		} else if err != nil {
			return err
		}
	}
	return nil
}
