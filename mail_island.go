//go:build island

package main

import (
	"bytes"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"mime"
	"mime/quotedprintable"
	"net"
	"net/http"
	"net/mail"
	"net/smtp"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode"
)

type smtpSettings struct {
	Host                                          string
	Port                                          int
	Encryption, Username, Password, From, Display string
}
type apiSettings struct{ Endpoint, Key, From string }
type deliverySettings struct {
	Recipient string
	SMTP      smtpSettings
	API       apiSettings
	Webhook   string
}

var errDelivery = errors.New("delivery failed")

const deliveryTimeout = 8 * time.Second

func safeAddress(s string) bool {
	a, err := mail.ParseAddress(s)
	return err == nil && a.Address == s && len(s) <= 254 && strings.IndexFunc(s, unicode.IsControl) < 0
}
func secureURL(s string) bool {
	u, err := url.Parse(s)
	return err == nil && u.Scheme == "https" && u.Hostname() != "" && u.User == nil && u.Fragment == "" && u.RawQuery == ""
}
func (c deliverySettings) method() string {
	if c.API.Endpoint != "" {
		return "API"
	}
	if c.SMTP.Host != "" {
		return "SMTP"
	}
	return ""
}
func (c deliverySettings) valid() bool {
	if c.Webhook != "" && !secureURL(c.Webhook) {
		return false
	}
	if (c.method() != "" || c.Recipient != "") && !safeAddress(c.Recipient) {
		return false
	}
	if a := c.API; a != (apiSettings{}) {
		if !secureURL(a.Endpoint) || !safeAddress(a.From) || a.Key == "" || strings.IndexFunc(a.Key, unicode.IsControl) >= 0 {
			return false
		}
	}
	if s := c.SMTP; s != (smtpSettings{}) {
		if s.Host == "" || strings.ContainsAny(s.Host, " /@?#") || s.Port < 1 || s.Port > 65535 || !safeAddress(s.From) ||
			(s.Encryption != "starttls" && s.Encryption != "ssl" && s.Encryption != "none") ||
			strings.IndexFunc(s.Display+s.Host+s.Username, unicode.IsControl) >= 0 ||
			(s.Username == "") != (s.Password == "") {
			return false
		}
		// Never transmit credentials in cleartext beyond the local machine.
		if s.Encryption == "none" && s.Username != "" && s.Host != "localhost" && !net.ParseIP(s.Host).IsLoopback() {
			return false
		}
	}
	return true
}
func (c *deliverySettings) retain(old deliverySettings) {
	if c.API.Endpoint != "" && c.API.Endpoint == old.API.Endpoint && c.API.Key == "" {
		c.API.Key = old.API.Key
	}
	s, p := &c.SMTP, old.SMTP
	if s.Host != "" && s.Host == p.Host && s.Port == p.Port && s.Encryption == p.Encryption && s.Username == p.Username && s.Password == "" {
		s.Password = p.Password
	}
}
func (c deliverySettings) public() map[string]any {
	key, password := c.API.Key != "", c.SMTP.Password != ""
	c.API.Key = ""
	c.SMTP.Password = ""
	return map[string]any{"settings": c, "hasKey": key, "hasPassword": password, "method": c.method()}
}

func postJSON(client *http.Client, endpoint, key string, message any) error {
	body, err := json.Marshal(message)
	if err != nil {
		return errDelivery
	}
	req, err := http.NewRequest("POST", endpoint, bytes.NewReader(body))
	if err != nil {
		return errDelivery
	}
	req.Header.Set("Content-Type", "application/json")
	if key != "" {
		req.Header.Set("Authorization", "Bearer "+key)
	}
	res, err := client.Do(req)
	if err != nil {
		return errDelivery
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return errDelivery
	}
	return nil
}
func (n *islandNotices) send(c deliverySettings, subject, text string) error {
	switch c.method() {
	case "API":
		return postJSON(n.client, c.API.Endpoint, c.API.Key, map[string]string{"from": c.API.From, "to": c.Recipient, "subject": subject, "text": text})
	case "SMTP":
		return c.SMTP.send(c.Recipient, subject, text, n.roots)
	}
	return errDelivery
}
func (s smtpSettings) send(to, subject, text string, roots *x509.CertPool) error {
	deadline := time.Now().Add(deliveryTimeout)
	conn, err := net.DialTimeout("tcp", net.JoinHostPort(s.Host, strconv.Itoa(s.Port)), deliveryTimeout)
	if err != nil {
		return errDelivery
	}
	defer conn.Close()
	if err = conn.SetDeadline(deadline); err != nil {
		return errDelivery
	}
	cfg := &tls.Config{RootCAs: roots, ServerName: s.Host, MinVersion: tls.VersionTLS12}
	if s.Encryption == "ssl" {
		conn = tls.Client(conn, cfg)
	}
	client, err := smtp.NewClient(conn, s.Host)
	if err != nil {
		return errDelivery
	}
	defer client.Close()
	if s.Encryption == "starttls" {
		if ok, _ := client.Extension("STARTTLS"); !ok || client.StartTLS(cfg) != nil {
			return errDelivery
		}
	}
	if s.Username != "" && client.Auth(smtp.PlainAuth("", s.Username, s.Password, s.Host)) != nil {
		return errDelivery
	}
	if client.Mail(s.From) != nil || client.Rcpt(to) != nil {
		return errDelivery
	}
	w, err := client.Data()
	if err != nil {
		return errDelivery
	}
	from := (&mail.Address{Name: s.Display, Address: s.From}).String()
	_, err = fmt.Fprintf(w, "From: %s\r\nTo: %s\r\nDate: %s\r\nSubject: %s\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n", from, to, time.Now().Format(time.RFC1123Z), mime.QEncoding.Encode("UTF-8", subject))
	if err != nil {
		return errDelivery
	}
	qp := quotedprintable.NewWriter(w)
	if _, err = qp.Write([]byte(text)); err != nil || qp.Close() != nil || w.Close() != nil {
		return errDelivery
	}
	client.Quit()
	return nil
}
