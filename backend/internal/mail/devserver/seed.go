package devserver

import (
	"encoding/base64"
	"fmt"
	"strings"
	"time"

	"github.com/emersion/go-imap/v2"
)

// A 1x1 PNG.
const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="

// Seed fills the mailbox with varied mails: enough for several pages, and
// one of each awkward kind.
func (s *Server) Seed() error {
	now := time.Now()
	me := s.opts.Username
	at := func(d time.Duration) (time.Time, string) {
		t := now.Add(-d)
		return t, t.Format("Mon, 02 Jan 2006 15:04:05 -0700")
	}
	add := func(folder string, ago time.Duration, raw string, flags ...imap.Flag) error {
		t, date := at(ago)
		return s.Add(folder, strings.NewReplacer("{me}", me, "{date}", date).Replace(raw), t, flags...)
	}
	wrap := func(data string) string { // base64 in short lines
		b := base64.StdEncoding.EncodeToString([]byte(data))
		var out strings.Builder
		for len(b) > 76 {
			out.WriteString(b[:76] + "\n")
			b = b[76:]
		}
		return out.String() + b
	}

	senders := []string{"Aynur Məmmədova", "Rəşad Əliyev", "Günel Hüseynova", "Kitab Evi", "Murad Quliyev"}
	topics := []string{"Tətbiq haqqında sual", "Qeydiyyat alınmır", "Əməkdaşlıq təklifi", "Təşəkkür edirik!", "Kitab sifarişi"}
	for i := 45; i > 0; i-- {
		var flags []imap.Flag
		if i > 6 {
			flags = append(flags, imap.FlagSeen)
		}
		if i%11 == 0 {
			flags = append(flags, imap.FlagFlagged)
		}
		if i%7 == 0 {
			flags = append(flags, imap.FlagAnswered)
		}
		err := add("INBOX", time.Duration(i)*9*time.Hour, fmt.Sprintf(`From: %s <user%d@example.com>
To: {me}
Subject: %s
Date: {date}
Message-ID: <seed-%d@example.com>
Content-Type: text/plain; charset=utf-8
Content-Transfer-Encoding: 8bit

Salam!

Bu, sınaq məktubudur (%d).

Hörmətlə,
%s
`, encodeWord(senders[i%len(senders)]), i, encodeWord(fmt.Sprintf("%s #%d", topics[i%len(topics)], i)), i, i, senders[i%len(senders)]), flags...)
		if err != nil {
			return err
		}
	}

	special := []string{
		// A newsletter with remote images and everything a mail must not do.
		`From: "Xəbər bülleteni" <news@example.com>
To: {me}
Subject: =?utf-8?B?` + base64.StdEncoding.EncodeToString([]byte("Həftənin xəbərləri (uzaq şəkillərlə)")) + `?=
Date: {date}
Message-ID: <seed-news@example.com>
Reply-To: Redaksiya <editor@example.com>
MIME-Version: 1.0
Content-Type: multipart/alternative; boundary="alt"

--alt
Content-Type: text/plain; charset=utf-8

Həftənin xəbərləri: yeni oyunlar əlavə olundu.
--alt
Content-Type: text/html; charset=utf-8

<html><head><title>Bülleten</title><style>body{background:url(https://example.com/bg.png)}</style>
<meta http-equiv="refresh" content="0;url=https://example.com/"><base href="https://example.com/"></head>
<body onload="alert(1)"><script>alert(1)</script>
<table width="100%" bgcolor="#f3e8ff"><tr><td style="padding:16px;color:#4c1d95;font-family:Arial;background-image:url(https://example.com/x.png)">
<h2>Həftənin xəbərləri</h2><p>Yeni oyunlar əlavə olundu.</p>
<img src="https://example.com/banner.png" alt="Banner" width="300" onerror="alert(1)">
<p><a href="https://example.com/more" onclick="alert(1)">Ətraflı</a> <a href="javascript:alert(1)">Pis keçid</a></p>
<form action="https://example.com/steal"><input name="password"><button>Göndər</button></form>
<svg onload="alert(1)"><circle r="10"/></svg></td></tr></table></body></html>
--alt--
`,
		// Attachments with an Azerbaijani and a hostile name, plus an inline image.
		`From: "Partnyor" <partner@example.com>
To: {me}, "Dəstək" <support@example.com>
Cc: copy@example.com
Subject: =?utf-8?B?` + base64.StdEncoding.EncodeToString([]byte("Müqavilə və şəkillər")) + `?=
Date: {date}
Message-ID: <seed-files@example.com>
References: <a@example.com> <b@example.com>
In-Reply-To: <b@example.com>
MIME-Version: 1.0
Content-Type: multipart/mixed; boundary="mix"

--mix
Content-Type: multipart/related; boundary="rel"

--rel
Content-Type: text/html; charset=utf-8

<p>Sənədlər əlavədədir.</p><p><img src="cid:logo@example" width="40" height="40" alt="loqo"></p>
--rel
Content-Type: image/png; name="logo.png"
Content-ID: <logo@example>
Content-Disposition: inline; filename="logo.png"
Content-Transfer-Encoding: base64

` + pixel + `
--rel--
--mix
Content-Type: application/pdf
Content-Disposition: attachment; filename*=utf-8''M%C3%BCqavil%C9%99%202026.pdf
Content-Transfer-Encoding: base64

` + wrap("%PDF-1.4\n% sınaq sənədi\n"+strings.Repeat("SIMART ", 300)) + `
--mix
Content-Type: text/plain; name="../../etc/passwd"
Content-Disposition: attachment; filename="../../etc/passwd"

not really
--mix--
`,
		// Windows-1251 text in quoted-printable.
		`From: =?windows-1251?B?yOLg7Q==?= <ivan@example.com>
To: {me}
Subject: =?windows-1251?Q?=CF=F0=E8=E2=E5=F2?=
Date: {date}
Content-Type: text/plain; charset=windows-1251
Content-Transfer-Encoding: quoted-printable

=CF=F0=E8=E2=E5=F2! =DD=F2=EE =EF=F0=EE=E2=E5=F0=EA=E0.
`,
		// A broken mail: no sender, a bad date, a cut multipart, no closing boundary.
		`Subject: Xarab məktub
this line is not a header
Date: yesterday
Content-Type: multipart/mixed; boundary="oops"

--oops
Content-Type: text/plain; charset=no-such-charset
Content-Transfer-Encoding: base64

U2FsYW0hIEJ1IG3JmWt0dWIga8mZc2lsaWI=`,
	}
	for i, raw := range special {
		if err := add("INBOX", time.Duration(len(special)-i)*time.Hour, raw); err != nil {
			return err
		}
	}

	if err := add("INBOX", 20*time.Minute, `From: Uzun <long@example.com>
To: {me}
Subject: `+encodeWord("Çox uzun mövzu: "+strings.Repeat("uzunsözlər ", 25))+`
Date: {date}
Content-Type: text/plain; charset=utf-8

`+strings.Repeat("boşluqsuzuzunsətir", 40)+"\n"); err != nil {
		return err
	}
	if err := add("Sent", 30*time.Hour, `From: SIMART <{me}>
To: user1@example.com
Subject: Re: Sual
Date: {date}
Message-ID: <seed-sent@example.com>
Content-Type: text/plain; charset=utf-8

Salam, cavabımız budur.
`, imap.FlagSeen); err != nil {
		return err
	}
	return add("spambucket", 50*time.Hour, `From: Winner <spam@example.net>
To: {me}
Subject: You won!!!
Date: {date}
Content-Type: text/html

<p>Click <a href="http://example.net/">here</a></p>
`)
}

// encodeWord encodes a header text in RFC 2047 words of whole characters.
func encodeWord(s string) string {
	var out []string
	for r := []rune(s); len(r) > 0; {
		n := min(len(r), 15)
		out = append(out, "=?utf-8?B?"+base64.StdEncoding.EncodeToString([]byte(string(r[:n])))+"?=")
		r = r[n:]
	}
	return strings.Join(out, "\n ")
}
