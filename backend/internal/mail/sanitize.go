package mail

import (
	"encoding/base64"
	"html"
	"net/url"
	"regexp"
	"strings"
	"sync"

	"github.com/microcosm-cc/bluemonday"
	xhtml "golang.org/x/net/html"
)

// Mail HTML is hostile input: it goes through an allow-list (sanitizeHTML),
// then rewriteHTML, which makes sure nothing loads from the network by itself.

// safeStyles are the CSS properties mails may use. Nothing that can load a
// URL, cover the page (position, z-index) or run code.
var safeStyles = []string{
	"color", "background", "background-color", "font", "font-family", "font-size", "font-style", "font-weight",
	"font-variant", "line-height", "letter-spacing", "word-spacing", "text-align", "text-decoration", "text-indent",
	"text-transform", "vertical-align", "white-space", "word-break", "word-wrap", "overflow-wrap", "direction",
	"width", "min-width", "max-width", "height", "min-height", "max-height",
	"margin", "margin-top", "margin-right", "margin-bottom", "margin-left",
	"padding", "padding-top", "padding-right", "padding-bottom", "padding-left",
	"border", "border-top", "border-right", "border-bottom", "border-left", "border-color", "border-style",
	"border-width", "border-radius", "border-collapse", "border-spacing", "table-layout", "list-style-type",
	"display", "overflow", "opacity",
}

var policy = sync.OnceValue(func() *bluemonday.Policy {
	p := bluemonday.NewPolicy()
	p.AllowElements("a", "abbr", "address", "article", "aside", "b", "bdi", "bdo", "big", "blockquote", "br",
		"caption", "center", "cite", "code", "col", "colgroup", "dd", "del", "dfn", "div", "dl", "dt", "em",
		"figcaption", "figure", "font", "footer", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "i", "img",
		"ins", "kbd", "li", "main", "mark", "ol", "p", "pre", "q", "s", "samp", "section", "small", "span",
		"strike", "strong", "sub", "sup", "table", "tbody", "td", "tfoot", "th", "thead", "tr", "tt", "u", "ul", "var", "wbr")
	p.AllowNoAttrs().OnElements("a", "font", "span", "img")
	p.SkipElementsContent("svg", "math", "template", "textarea", "select", "head", "applet", "audio", "video", "canvas")

	p.AllowURLSchemes("http", "https", "mailto", "tel", "cid") // cid is resolved or removed by rewriteHTML
	p.AllowRelativeURLs(false)
	p.RequireParseableURLs(true)
	p.AllowAttrs("href").OnElements("a")
	p.AllowAttrs("src").OnElements("img")
	p.AllowAttrs("alt", "title").OnElements("img", "a", "abbr")

	size := regexp.MustCompile(`^[0-9]{1,5}(\.[0-9]{1,4})?(%|px)?$`)
	word := regexp.MustCompile(`^[a-zA-Z-]{1,20}$`)
	p.AllowAttrs("width", "height").Matching(size).OnElements("img", "table", "td", "th", "tr", "col", "colgroup", "hr")
	p.AllowAttrs("border", "cellpadding", "cellspacing", "colspan", "rowspan", "span", "hspace", "vspace").Matching(size).
		OnElements("table", "td", "th", "img", "col", "colgroup")
	p.AllowAttrs("align", "valign", "dir").Matching(word).Globally()
	p.AllowAttrs("bgcolor", "color").Matching(regexp.MustCompile(`^#?[a-zA-Z0-9]{1,30}$`)).Globally()
	p.AllowAttrs("face").Matching(regexp.MustCompile(`^[\p{L}\p{N} ,'-]{1,200}$`)).OnElements("font")
	p.AllowAttrs("size").Matching(regexp.MustCompile(`^[+-]?[0-9]{1,3}$`)).OnElements("font", "hr")
	p.AllowAttrs("start").Matching(regexp.MustCompile(`^[0-9]{1,6}$`)).OnElements("ol")
	p.AllowAttrs("lang").Matching(word).Globally()
	p.AllowStyles(safeStyles...).MatchingHandler(safeStyleValue).Globally()
	return p
})

var styleValue = regexp.MustCompile(`^[\p{L}\p{N} #%.,()'"/!+-]{1,300}$`)

func safeStyleValue(v string) bool {
	if !styleValue.MatchString(v) { // no \ : ; @ < > { } either
		return false
	}
	v = strings.ToLower(v)
	for _, bad := range []string{"url", "image", "expression", "javascript", "script", "attr(", "var(", "env(", "src(", "element(", "/*", "fixed"} {
		if strings.Contains(v, bad) {
			return false
		}
	}
	return true
}

func sanitizeHTML(raw string) string { return policy().Sanitize(raw) }

// inlineImage is an embedded image, for cid: references.
type inlineImage struct {
	contentType string
	data        []byte
}

// rewriteHTML takes sanitizeHTML's output and
//   - moves remote image addresses to data-remote-src, so nothing loads (and
//     no sender learns the mail was opened) until the reader asks;
//   - replaces cid: images by data: URIs, or removes the address when the
//     image isn't in images;
//   - opens links in a new tab without a referrer.
//
// It reports whether there are remote images and which cids were used.
func rewriteHTML(clean string, images map[string]inlineImage) (out string, remote bool, used map[string]bool) {
	used = map[string]bool{}
	var b strings.Builder
	b.Grow(len(clean) + 256)
	z := xhtml.NewTokenizer(strings.NewReader(clean))
	for {
		tt := z.Next()
		if tt == xhtml.ErrorToken {
			return b.String(), remote, used
		}
		raw := string(z.Raw())
		if tt != xhtml.StartTagToken && tt != xhtml.SelfClosingTagToken {
			b.WriteString(raw)
			continue
		}
		t := z.Token()
		attrs := make([]xhtml.Attribute, 0, len(t.Attr)+2)
		for _, a := range t.Attr {
			switch a.Key {
			case "style":
				// The policy already filtered it; check the final text once more.
				if s := strings.ToLower(a.Val); strings.ContainsAny(s, `\@<>{}`) || strings.Contains(s, "url") {
					continue
				}
			case "src":
				if t.Data != "img" {
					continue
				}
				if cid, ok := cutPrefixFold(a.Val, "cid:"); ok {
					if dec, err := url.PathUnescape(cid); err == nil {
						cid = dec
					}
					img, ok := images[strings.ToLower(cid)]
					if !ok {
						continue
					}
					used[strings.ToLower(cid)] = true
					a.Val = "data:" + img.contentType + ";base64," + base64.StdEncoding.EncodeToString(img.data)
				} else if isWebURL(a.Val) {
					remote = true
					a.Key = "data-remote-src"
				} else {
					continue
				}
			case "href":
				if _, cid := cutPrefixFold(a.Val, "cid:"); cid || t.Data != "a" {
					continue
				}
			case "target", "rel":
				continue
			}
			attrs = append(attrs, a)
		}
		if t.Data == "a" {
			attrs = append(attrs, xhtml.Attribute{Key: "target", Val: "_blank"},
				xhtml.Attribute{Key: "rel", Val: "noopener noreferrer nofollow"})
		}
		t.Attr = attrs
		b.WriteString(t.String())
	}
}

func isWebURL(s string) bool {
	_, a := cutPrefixFold(s, "http://")
	_, b := cutPrefixFold(s, "https://")
	return a || b
}

func cutPrefixFold(s, prefix string) (string, bool) {
	if len(s) >= len(prefix) && strings.EqualFold(s[:len(prefix)], prefix) {
		return s[len(prefix):], true
	}
	return s, false
}

// textToHTML is plain text as simple, fully escaped HTML.
func textToHTML(text string) string {
	text = strings.ReplaceAll(strings.ReplaceAll(text, "\r\n", "\n"), "\r", "\n")
	return "<div>" + strings.ReplaceAll(html.EscapeString(text), "\n", "<br>\r\n") + "</div>"
}

var (
	spaces     = regexp.MustCompile(`[ \t\r\n\f\x{00a0}]+`)
	blankLines = regexp.MustCompile(`\n{3,}`)
)

// htmlToText is a readable plain version of sanitised HTML.
func htmlToText(clean string) string {
	var b strings.Builder
	newline := func() {
		if s := b.String(); s != "" && !strings.HasSuffix(s, "\n") {
			b.WriteByte('\n')
		}
	}
	atStart := true // of a line: drop leading spaces
	z := xhtml.NewTokenizer(strings.NewReader(clean))
	for {
		tt := z.Next()
		switch tt {
		case xhtml.ErrorToken:
			return strings.TrimSpace(blankLines.ReplaceAllString(b.String(), "\n\n"))
		case xhtml.TextToken:
			s := spaces.ReplaceAllString(string(z.Token().Data), " ")
			if atStart {
				s = strings.TrimLeft(s, " ")
			}
			if s != "" {
				b.WriteString(s)
				atStart = false
			}
		case xhtml.StartTagToken, xhtml.SelfClosingTagToken, xhtml.EndTagToken:
			name, _ := z.TagName()
			switch string(name) {
			case "br":
				b.WriteByte('\n')
				atStart = true
			case "p", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "ul", "ol", "table", "pre":
				newline()
				if tt == xhtml.EndTagToken {
					b.WriteByte('\n')
				}
				atStart = true
			case "div", "tr", "li", "hr", "section", "article", "header", "footer", "dt", "dd":
				newline()
				atStart = true
				if string(name) == "li" && tt == xhtml.StartTagToken {
					b.WriteString("- ")
				}
			case "td", "th":
				if tt == xhtml.EndTagToken && !atStart {
					b.WriteByte(' ')
				}
			}
		}
	}
}
