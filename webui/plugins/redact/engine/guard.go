package main

import (
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/yetone/magpie/internal/redact"
)

// Do not trust placeholder-looking text supplied by callers. Probe the
// context again with opaque tokens replaced, including surrounding cookies.
var token = regexp.MustCompile(`\{\{[A-Z][A-Z_0-9]*_[a-z2-7]{8}\}\}`)
var authLine = regexp.MustCompile(`(?i)(authorization|cookie)\s*[:=][^\r\n]*`)
var quoted = regexp.MustCompile(`(?i)(?:password|passwd|pwd|passphrase|token|secret|api[-_]?key|密码|口令)["']?\s*[:=：]\s*("(?:[^"\\]|\\.)+"|'(?:[^'\\]|\\.)+')`)

func unsafeText(s string, opt redact.Options) bool {
	if strings.Contains(s, "{{") {
		for _, line := range authLine.FindAllString(s, -1) {
			if token.MatchString(line) {
				tail := line[strings.IndexAny(line, ":=")+1:]
				tail = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(tail), "Bearer "))
				if token.FindString(tail) != tail {
					return true
				}
			}
		}
		probe := token.ReplaceAllString(s, "CageMarker9735")
		if probe != s {
			for _, p := range redact.Places(probe, opt) {
				value := probe[p.Start:p.End]
				if strings.Contains(value, "CageMarker9735") && value != "CageMarker9735" {
					return true
				}
			}
		}
	}
	for _, pair := range quoted.FindAllStringSubmatch(s, -1) {
		value := pair[1][1 : len(pair[1])-1]
		if token.FindString(value) != value {
			return true
		}
	}
	return false
}

// Magpie ignores short regex captures and can prefer a longer, partially
// overlapping span. Verify that each requested capture is actually covered.
// Custom searches also visit matches starting inside the preceding match.
type requirement struct {
	re                                 *regexp.Regexp
	block, overlap, word, supplemental bool
}

func requirements(o redact.Options, custom int) func(string) bool {
	var patterns []requirement
	for i, r := range o.Rules {
		pattern := r.Regex
		if r.Prefix != "" {
			pattern = regexp.QuoteMeta(r.Prefix) + `[A-Za-z0-9_\-]{8,}`
		}
		re := regexp.MustCompile(pattern)
		overlap := i < custom && !strings.HasPrefix(pattern, "^")
		patterns = append(patterns, requirement{re, o.Actions[r.Kind] == redact.Block, overlap, false, i >= custom})
	}
	for _, w := range o.Words {
		pattern := regexp.QuoteMeta(w)
		if o.WordsAnyCase {
			pattern = "(?i)" + pattern
		}
		patterns = append(patterns, requirement{regexp.MustCompile(pattern), o.Actions["TERM"] == redact.Block, true, true, false})
	}
	return func(s string) bool {
		var places []redact.Place
		total := 0
		for _, p := range patterns {
			for start := 0; start < len(s); {
				m := p.re.FindStringSubmatchIndex(s[start:])
				if m == nil {
					break
				}
				total++
				if total > 4096 {
					return false
				}
				a, b := m[0], m[1]
				if len(m) > 2 {
					a, b = m[2], m[3]
				}
				a += start
				b += start
				if a < start || b <= a {
					return false
				}
				if p.overlap {
					start += m[0]
					_, n := utf8.DecodeRuneInString(s[start:])
					start += n
				} else {
					start += m[1]
				}
				if p.word && o.WordsWhole {
					// Respect Magpie's Unicode boundaries.
					_, left := utf8.DecodeLastRuneInString(s[:a])
					_, right := utf8.DecodeRuneInString(s[b:])
					// Decimal separators need one more neighbouring digit.
					_, l := utf8.DecodeLastRuneInString(s[:a-left])
					_, r := utf8.DecodeRuneInString(s[b+right:])
					area := s[a-left-l : b+right+r]
					whole := false
					for _, match := range redact.Places(area, redact.Options{Words: []string{s[a:b]}, WordsWhole: true}) {
						if match.Start == left+l {
							whole = true
							break
						}
					}
					if !whole {
						continue
					}
				}
				if p.supplemental && token.FindString(s[a:b]) == s[a:b] {
					continue
				}
				if p.block {
					return false
				}
				if places == nil {
					places = redact.Places(s, o)
				}
				covered := false
				for _, v := range places {
					if v.Start <= a && v.End >= b {
						covered = true
						break
					}
				}
				if !covered {
					return false
				}
			}
		}
		return true
	}
}
