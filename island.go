//go:build island

package main

import (
	"embed"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"os"
	"path/filepath"
	"regexp"
)

//go:embed ui/dist
var assets embed.FS

const assetDir = "ui/dist/"
const productName = "Harbor"

var accountName, deviceFolder, mlsBin string

// The local namespace is independent of optional federation.
var localLabel = regexp.MustCompile("^[a-z]([a-z-]{0,22}[a-z])?$")

func run() error {
	name := flag.String("name", "harbor", "独立インスタンス名（英小文字とハイフン）")
	owner := flag.String("owner", "owner", "このインスタンス内のアカウント名")
	extra := flag.String("room", "", "追加する公開ルームID")
	devices := flag.Bool("devices", false, "端末管理 approve|revoke DEVICE")
	trust := flag.String("trust", "", "中央の公開鍵ファイル（指定時のみ連合）")
	publish := flag.String("publish", "", "掲載する公開ルーム ID（カンマ区切り、@ファイルで動的指定）")
	external := flag.String("external", "", "連合専用 HTTPS オリジン")
	guestDefault := flag.Bool("allow-guests", false, "連合公開ルームでゲスト参加を許可")
	guestRooms := flag.String("guest-rooms", "", "-allow-guests 有効時のルーム設定（例 notes=deny）")
	port := flag.Int("federation-port", 0, "連合用のループバックポート")
	noticeCA := flag.String("notification-ca", "", "通知用の追加CA（PEM）")
	flag.Parse()
	if (*trust == "") != (*publish == "") || (*trust == "" && (*external != "" || *port != 0 || *guestDefault || *guestRooms != "")) {
		return errors.New("missing federation options")
	}
	if !localLabel.MatchString(*name) || !localLabel.MatchString(*owner) || (!*devices && flag.NArg() != 0) {
		return errors.New("invalid local instance or account")
	}
	domain := *name + ".localhost"
	accountName = *owner + "@" + domain
	deviceFolder = filepath.Join("Harbor", domain, *owner)
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	mlsBin = filepath.Join(filepath.Dir(exe), "room-mls")
	if info, err := os.Stat(mlsBin); err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0111 == 0 {
		return errors.New("missing bundled room-mls")
	}
	if *devices {
		return deviceCLI(flag.Args())
	}
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return err
	}
	defer ln.Close()
	address := net.JoinHostPort(domain, fmt.Sprint(ln.Addr().(*net.TCPAddr).Port))
	base, err := os.UserConfigDir()
	if err != nil {
		return err
	}
	disk, err := openArchive(filepath.Join(base, deviceFolder, "rooms"))
	if err != nil {
		return err
	}
	defer disk.lock.Close()
	notices, err := openNotices(filepath.Join(base, deviceFolder, "notifications"), *owner, domain)
	if err != nil {
		return errors.New("通知設定を読み込めません。保存先とアクセス権を確認してください。")
	}
	if *noticeCA != "" {
		if err = notices.trustCA(*noticeCA); err != nil {
			return errors.New("通知用のCAを読み込めません")
		}
	}
	s, err := instanceWithNotices("http://"+address, notices)
	if err != nil {
		return err
	}
	defer s.close()
	if err = disk.restore(s); err != nil {
		return err
	}
	if err = s.seedUI(); err != nil {
		return err
	}
	if *extra != "" && s.catalog.lookup(*extra) == nil {
		if _, err = s.newClient().create(creation{ID: *extra, Host: "self"}); err != nil {
			return err
		}
	}
	if err = disk.attach(s); err != nil {
		return err
	}
	if *trust != "" {
		srv, err := s.federate(*trust, *external, *publish, *port, *guestDefault, *guestRooms)
		if err != nil {
			return err
		}
		defer srv.Close()
	}
	// This entry point uses the instance's own directory and relay.
	return s.serveBrowser(ln, address, s.central)
}

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}
