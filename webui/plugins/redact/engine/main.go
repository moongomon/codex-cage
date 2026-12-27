// cage-redact is a private, line-framed subprocess. Each process owns exactly
// one mapping. It has no account credentials, sockets, logs or data files.
package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"io"
	"os"
	"strings"
	"unicode/utf8"

	"github.com/yetone/magpie/internal/redact"
)

type policy struct {
	Model, OCR                      bool
	Score                           float64
	Personal, AnyCase, Whole, Shape bool
	Kinds                           map[string]bool
	Words                           []string
	Rules                           []redact.Rule
	Block                           []string
}
type request struct {
	Issued []string
	Term   string
	Images []string
	Policy *policy
	Texts  []string
	Fixed  []int
	Groups [][]int
}
type reply struct {
	Terms     []string       `json:"terms,omitempty"`
	Positions map[int]int    `json:"positions,omitempty"`
	Images    []string       `json:"images,omitempty"`
	OK        bool           `json:"ok"`
	Blocked   bool           `json:"blocked"`
	Texts     []string       `json:"texts"`
	Hits      map[string]int `json:"hits"`
	Distinct  int            `json:"distinct"`
}

func inspect(q request) reply {
	for _, mark := range q.Issued {
		if _, ok := redact.Value(mark); !ok || mark == "" || token.FindString(mark) != mark {
			return reply{}
		}
	}
	p := q.Policy
	if p == nil || q.Texts == nil || len(q.Texts) > 100000 || len(p.Words) > 256 {
		return reply{}
	}
	for _, word := range p.Words {
		if len(word) < 3 || len(word) > 512 || strings.TrimSpace(word) != word {
			return reply{}
		}
	}
	for k := range p.Kinds {
		known := false
		for _, cat := range redact.Categories {
			if cat.ID == k {
				known = true
			}
		}
		if !known {
			return reply{}
		}
	}
	rules, err := redact.CheckRules(p.Rules)
	if err != nil || len(rules) != len(p.Rules) {
		return reply{}
	}
	for i, r := range rules {
		if r != p.Rules[i] {
			return reply{}
		}
	}
	result := reply{OK: true, Hits: map[string]int{}, Texts: make([]string, len(q.Texts))}
	distinct := map[string]bool{}
	actions := map[string]string{}
	for _, k := range p.Block {
		known := strings.Contains(" AGE_KEY API_KEY APTOS_KEY BANK_CARD BIP32_KEY BIRTHDAY BUCKET EMAIL HOSTNAME IBAN ID_CARD IP MAC NEAR_KEY NOSTR_KEY PASSPORT PASSWORD PHONE PRIVATE_KEY SECRET SEED_PHRASE SERIAL SOLANA_KEY SOLANA_KEYPAIR SSN STELLAR_KEY SUI_KEY TOKEN USCC USERNAME WALLET_KEY WIF_KEY ZCASH_KEY TERM NAME PERSON ADDRESS ACCOUNT ", " "+k+" ")
		for _, r := range rules {
			if r.Kind == k {
				known = true
			}
		}
		if !known || !redact.KindName(k) {
			return reply{}
		}
		actions[k] = redact.Block
	}
	// Secrets that resemble sample code can still be live credentials.
	// Keep these supplemental captures separate from user-defined actions.
	allRules := append(rules,
		redact.Rule{Kind: "SECRET", Regex: `(?i)(?:password|passwd|pwd|passphrase|密码|口令)["']?\s*[:=：]\s*([^\s"'` + "`" + `{}]+)`},
		redact.Rule{Kind: "SECRET", Regex: `(?i)(?:password|passwd|pwd|passphrase|密码|口令)["']?\s*[:=：]\s*"((?:[^"\\]|\\.)+)"`},
		redact.Rule{Kind: "SECRET", Regex: `(?i)(?:password|passwd|pwd|passphrase|密码|口令)["']?\s*[:=：]\s*'((?:[^'\\]|\\.)+)'`},
	)
	opt := redact.Options{Secrets: true, Personal: p.Personal, Words: p.Words, WordsAnyCase: p.AnyCase, WordsWhole: p.Whole, Shape: p.Shape, Kinds: p.Kinds, Rules: allRules, Actions: actions}
	if p.Model {
		if p.Score < 0.5 || p.Score > 1 {
			return reply{}
		}
		opt.Model = localModel(p.Score)
		opt.NamesByModel = true
		opt.MinScore = p.Score
	}
	if p.OCR {
		loadOCR()
	}
	if len(q.Images) > 4 || len(q.Images) > 0 && !p.OCR {
		return reply{}
	}
	position := -1
	result.Positions = map[int]int{}
	seen := func(h redact.Hit) {
		result.Positions[position]++
		if h.By == redact.ByWord && h.Kind == "TERM" && !distinct[h.Placeholder] && len(result.Terms) < 16 {
			result.Terms = append(result.Terms, h.Placeholder)
		}
		result.Hits[h.Kind]++
		distinct[h.Placeholder] = true
		if h.Action == redact.Block {
			result.Blocked = true
		}
	}
	// A wider mask must not hide a narrower block. Probe each family separately
	// before applying the normal combined Magpie rules.
	checkBlock := func(s string) {
		if len(actions) == 0 {
			return
		}
		probe := opt
		probe.Words = nil
		probe.Rules = nil
		check := func() {
			for _, match := range redact.Places(s, probe) {
				if match.Hit.Action == redact.Block {
					result.Blocked = true
				}
			}
		}
		if len(p.Words)+len(rules) > 0 {
			check()
		}
		if actions["TERM"] != "" {
			probe.Secrets = false
			probe.Personal = false
			probe.Words = p.Words
			check()
		}
	}
	covered := requirements(opt, len(rules))
	enforce := func(s string) {
		checkBlock(s)
		if !covered(s) {
			result.Blocked = true
		}
	}
	opt.Seen = seen
	for i, s := range q.Texts {
		position = i
		enforce(s)
		result.Texts[i], _ = redact.Mask(s, opt)
	}
	// Scan both representations with the same block precedence. A value
	// learned in a later image must not remain visible in an earlier one.
	position = -1
	var visible, fragments []string
	originalImages := make([]string, len(q.Images))
	for index, data := range q.Images {
		result.Images = append(result.Images, maskImage(data, opt, enforce, &visible, &fragments, &originalImages[index], p))
	}
	if len(q.Images) > 1 {
		visible = append(visible, strings.Join(fragments, ""))
		enforce(strings.Join(originalImages, ""))
	}
	for _, s := range visible {
		enforce(s)
		if redact.Preview(s, opt) != s || unsafeText(s, opt) {
			result.Blocked = true
		}
	}
	// A value can first be identified by a later assignment in the same
	// request. Recheck every outgoing field with the now populated mapping.
	for i, s := range result.Texts {
		position = i
		again, _ := redact.Mask(s, opt)
		if again != s {
			result.Texts[i] = again
			if redact.Preview(again, opt) != again {
				result.Blocked = true
			}
		}
	}
	for _, s := range result.Texts {
		if unsafeText(s, opt) || redact.Preview(s, opt) != s {
			result.Blocked = true
		}
	}
	for _, group := range q.Groups {
		var original, joined strings.Builder
		var cuts []int
		for _, i := range group {
			if i < -len(originalImages) || i >= len(q.Texts) {
				return reply{}
			}
			if i < 0 {
				original.WriteString(originalImages[-1-i])
			} else {
				original.WriteString(q.Texts[i])
				joined.WriteString(result.Texts[i])
			}
			cuts = append(cuts, original.Len())
		}
		// A mask in one segment must not conceal a longer blocked value.
		raw := original.String()
		enforce(raw)
		for _, place := range redact.Places(raw, opt) {
			for _, cut := range cuts {
				if place.Start < cut && cut < place.End {
					result.Blocked = true
					break
				}
			}
		}
		text := joined.String()
		enforce(text)
		if redact.Preview(text, opt) != text || unsafeText(text, opt) {
			result.Blocked = true
		}
	}
	for _, i := range q.Fixed {
		if i < 0 || i >= len(q.Texts) {
			return reply{}
		}
		if q.Texts[i] != result.Texts[i] {
			result.Blocked = true
		}
	}
	result.Distinct = len(distinct)
	if result.Blocked {
		result.Terms = nil
		result.Texts = nil
		result.Images = nil
	}
	return result
}

func main() {
	scan := bufio.NewScanner(os.Stdin)
	scan.Buffer(make([]byte, 65536), 24<<20)
	enc := json.NewEncoder(os.Stdout)
	for scan.Scan() {
		line := scan.Bytes()
		dec := json.NewDecoder(bytes.NewReader(line))
		dec.DisallowUnknownFields()
		var q request
		if !utf8.Valid(line) || dec.Decode(&q) != nil || dec.Decode(new(any)) != io.EOF {
			return
		}
		// Local, explicit lookup only. No general Restore operation, no
		// credential mappings and no vendor-supplied text substitutions.
		if q.Term != "" {
			v, ok := redact.Value(q.Term)
			if !ok || !strings.HasPrefix(q.Term, "{{TERM_") || token.FindString(q.Term) != q.Term || len(v) > 512 ||
				len(redact.Places(v, redact.Options{Secrets: true, Personal: true})) > 0 {
				v = ""
			}
			if enc.Encode(map[string]string{"term": v}) != nil {
				return
			}
			continue
		}
		if enc.Encode(inspect(q)) != nil {
			return
		}
	}
}
