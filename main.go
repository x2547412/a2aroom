//go:build !island

package main

import (
	"embed"
	"errors"
	"flag"
	"fmt"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
)

//go:embed ui/official
var assets embed.FS

const assetDir = "ui/official/"
const productName = "A2aroom"
const accountName = "demo-owner"
const deviceFolder = "a2aroom-next-local"
const mlsBin = "./mls/target/debug/room-mls"

func run() error {
	devices := flag.Bool("devices", false, "ローカル検証用の端末管理 approve|revoke DEVICE")
	ui := flag.Bool("ui", false, "ローカル版を起動（標準入力で stop または quit）")
	demo := flag.Bool("host-recovery", false, "ホスト停止と復旧をローカルで確認")
	create := flag.String("create", "", "新しく作成する公開ルームのID")
	host := flag.String("host", "", "作成先のホスト（省略時は公式 alpha、自前は self、他者は beta）")
	flag.Parse()
	if *devices {
		return deviceCLI(flag.Args())
	}
	if *host != "" && *create == "" {
		return errors.New("-host requires -create")
	}
	s, err := newStage()
	if err != nil {
		return err
	}
	defer s.close()
	if *ui {
		return s.runUI()
	}
	c := s.newClient()
	if *create != "" {
		c, err = c.create(creation{ID: *create, Host: *host})
		if err != nil {
			return err
		}
		session, err := c.connect(c.publicPath)
		if err != nil {
			return err
		}
		fmt.Printf("created %s host=%s owner=%s\n", session.Route.RoomID, session.Route.Host, session.Account)
		if !*demo {
			return nil
		}
	}
	if *demo {
		return recoveryDemo(s, c)
	}
	old, err := c.connect(publicPath)
	if err != nil {
		return err
	}
	before, err := c.reconnect(old)
	if err != nil {
		return err
	}
	fmt.Printf("before %s %s -> %s\n", old.Route.PublicURL, before.ID, before.Host)
	var plan migration
	if err := c.central("POST", preparePath, &plan); err != nil {
		return err
	}
	source, err := inspect(before, "alpha", roomID)
	if err != nil || !source.equal(plan.Before) {
		return errors.New("source manifest mismatch")
	}
	var next route
	if err := c.central("POST", plan.approvalPath(), &next); err != nil {
		return err
	}
	_, moved, err := c.read(old, false)
	if err != nil {
		return err
	}
	if moved == nil || moved.Current != next {
		return errors.New("missing migration guidance")
	}
	fmt.Printf("legacy HTTP 410 %s -> %s  %s\n", moved.Code, moved.Current.Host, moved.Message)
	after, err := c.reconnect(old)
	if err != nil {
		return err
	}
	destination, err := inspect(after, "beta", roomID)
	if err != nil || !source.equal(destination) {
		return errors.New("destination manifest mismatch")
	}
	fmt.Printf("verified last=%d events=%d attachments=%d roles=%d\n", destination.Last, len(destination.Events), len(destination.Files), len(destination.Roles))
	var byURL route
	if err := c.central("GET", publicPath, &byURL); err != nil {
		return err
	}
	if byURL != next || byURL.PublicURL != old.Route.PublicURL || before.ID != after.ID || after.Host != next.Host {
		return errors.New("inconsistent discovery")
	}
	fmt.Printf("after  %s %s -> %s\n", byURL.PublicURL, after.ID, after.Host)
	return nil
}

func main() {
	if len(os.Args) > 1 && os.Args[1] == "cli" {
		exe, err := os.Executable()
		if err != nil {
			log.Fatal(err)
		}
		node, err := exec.LookPath("node")
		if err != nil {
			log.Fatal(err)
		}
		entry := filepath.Join(filepath.Dir(exe), "cli", "room.mjs")
		log.Fatal(syscall.Exec(node, append([]string{node, entry}, os.Args[2:]...), os.Environ()))
	}
	if err := run(); err != nil {
		log.Fatal(err)
	}
}
