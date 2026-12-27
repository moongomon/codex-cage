package main

import (
	"bytes"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	_ "image/jpeg"
	"image/png"
	"os"
	"path/filepath"
	"strings"

	"github.com/yetone/magpie/internal/pii/guard"
	"github.com/yetone/magpie/internal/ppocr"
	"github.com/yetone/magpie/internal/redact"
)

// The launcher, never a request field, selects the model directory.
var modelDir = os.Getenv("CAGE_REDACTION_MODELS")
var classifier *guard.Model
var reader *ppocr.Reader

func asset(name, digest string) []byte {
	if !filepath.IsAbs(modelDir) {
		panic("no model directory")
	}
	file, err := os.ReadFile(filepath.Join(modelDir, name))
	if err != nil || fmt.Sprintf("%x", sha256.Sum256(file)) != digest {
		panic("model unavailable")
	}
	return file
}

var labels = map[string]string{"phone": "private_phone", "email": "private_email", "account": "account_number", "payment_card": "account_number", "common_secret": "secret", "url": "private_url"}

// Cache only raw predictions in the per-thread worker. Never reuse a policy
// decision. A changed threshold, category or block still takes effect.
var predictionKey = []byte(rand.Text())
var predictions = map[string][]guard.Span{}
var spanCount int

func predict(text string) []guard.Span {
	mac := hmac.New(sha256.New, predictionKey)
	mac.Write([]byte(text))
	id := string(mac.Sum(nil))
	if hits, ok := predictions[id]; ok {
		return hits
	}
	hits := classifier.Find(text)
	if len(predictions) >= 4096 || spanCount+len(hits) > 8192 {
		clear(predictions)
		spanCount = 0
	}
	if len(hits) <= 8192 {
		predictions[id] = hits
		spanCount += len(hits)
	}
	return hits
}

func localModel(threshold float64) redact.Model {
	if classifier == nil {
		asset("model_int8.onnx", "0a070d3113615e33ba3b84d6bd486f663a377c04c4b056e7381732179f51832a")
		asset("model_int8.onnx_data", "0ba34216ceead01e0ae2dfd8e46d52b67e7aee80b04f722d9b758613a91c0067")
		asset("tokenizer.json", "0cf3b235ef125658015a6c8026a5fe6f28088bf825101a990ec18a10200feef4")
		var err error
		classifier, err = guard.Load(modelDir)
		if err != nil {
			panic("classifier unavailable")
		}
	}
	// Only the current batch shares predictions. Repeated protocol strings and
	// already checked, unchanged values do not require another inference.
	cache := map[string][]redact.Found{}
	return func(texts []string) [][]redact.Found {
		out := make([][]redact.Found, len(texts))
		for i, text := range texts {
			if hits, ok := cache[text]; ok {
				out[i] = hits
				continue
			}
			for _, span := range predict(text) {
				if span.Score < threshold {
					continue
				}
				label := span.Label
				if name, ok := labels[label]; ok {
					label = name
				}
				out[i] = append(out[i], redact.Found{Start: span.Start, End: span.End, Label: label, Score: span.Score})
			}
			cache[text] = out[i]
		}
		return out
	}
}

func loadOCR() {
	if reader != nil {
		return
	}
	var err error
	reader, err = ppocr.New(
		asset("det.onnx", "d73e0058b7a8086bbd57f3d10b8bcd4ff95363f67e06e2762b5e814fe9c9410e"),
		asset("rec.onnx", "5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634"),
		asset("rec.yml", "ab078671bb49f06228eadccd34f1bb501e157f7a047095ffb943ba81512c77d1"))
	if err != nil {
		panic("OCR unavailable")
	}
}

// Keep the rest of the picture intact. Cover the entire recognized line:
// a guessed glyph boundary must not leave half a credential visible.
// A successful second OCR pass can find no text when the first pass
// covered every line. Accept only the exact PNG produced in this worker
// under this exact policy. Unknown blank or unreadable pictures still stop.
var coveredImages = map[[32]byte]bool{}

func coveredID(raw []byte, p *policy) [32]byte {
	policyBytes, err := json.Marshal(p)
	if err != nil {
		panic("invalid policy")
	}
	return sha256.Sum256(append(policyBytes, raw...))
}
func maskImage(data string, opt redact.Options, enforce func(string), visible, fragments *[]string, originalText *string, p *policy) string {
	raw, err := base64.StdEncoding.Strict().DecodeString(data)
	if err != nil {
		panic("invalid image")
	}
	cfg, format, err := image.DecodeConfig(bytes.NewReader(raw))
	if err != nil || cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > 4096 || cfg.Height > 4096 || cfg.Width*cfg.Height > 4000000 ||
		(format != "jpeg" && format != "png") || format == "png" && bytes.Contains(raw, []byte("acTL")) {
		panic("unsupported image")
	}
	source, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		panic("decode failed")
	}
	img := image.NewRGBA(source.Bounds())
	draw.Draw(img, img.Bounds(), image.White, image.Point{}, draw.Src)
	draw.Draw(img, img.Bounds(), source, image.Point{}, draw.Over)
	lines, err := reader.Read(img)
	if err == nil && len(lines) == 0 && coveredImages[coveredID(raw, p)] {
		return "data:image/png;base64," + data
	}
	if err != nil || len(lines) == 0 {
		panic("unreadable image")
	}
	var remaining, original, tight []string
	for _, line := range lines {
		var box image.Rectangle
		var spaced, compact strings.Builder
		for _, w := range line {
			box = box.Union(w.Box)
			if w.Space {
				spaced.WriteByte(' ')
			}
			spaced.WriteString(w.Text)
			compact.WriteString(w.Text)
		}
		if box.Empty() || !box.In(img.Bounds()) {
			panic("invalid OCR geometry")
		}
		text := spaced.String()
		original = append(original, text)
		tight = append(tight, compact.String())
		enforce(text)
		if text != compact.String() {
			enforce(compact.String())
		}
		masked, n := redact.Mask(text, opt)
		if unsafeText(masked, opt) {
			panic("incomplete mask")
		}
		if n == 0 && text != compact.String() {
			_, n = redact.Mask(compact.String(), opt)
		}
		if n > 0 {
			area := box.Inset(-max(16, box.Dy()/2))
			area.Min.Y = box.Min.Y - max(8, box.Dy()/5)
			area.Max.Y = box.Max.Y + max(8, box.Dy()/5)
			draw.Draw(img, area, image.NewUniform(color.Black), image.Point{}, draw.Src)
		} else {
			remaining = append(remaining, text)
			*visible = append(*visible, compact.String())
			*fragments = append(*fragments, compact.String())
		}
	}
	*originalText = strings.Join(tight, "")
	for _, separator := range []string{"", "\n"} {
		if len(original) > 1 {
			enforce(strings.Join(original, separator))
			enforce(strings.Join(tight, separator))
		}
		text := strings.Join(remaining, separator)
		*visible = append(*visible, text)
		if redact.Preview(text, opt) != text || unsafeText(text, opt) {
			panic("ambiguous OCR lines")
		}
	}
	var out bytes.Buffer
	if png.Encode(&out, img) != nil || out.Len() > 5<<20 {
		panic("image too large")
	}
	if len(remaining) == 0 {
		if len(coveredImages) >= 64 {
			clear(coveredImages)
		}
		coveredImages[coveredID(out.Bytes(), p)] = true
	}
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(out.Bytes())
}
