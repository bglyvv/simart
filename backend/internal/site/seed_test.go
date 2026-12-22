package site

import (
	"encoding/json"
	"testing"

	"simart/internal/platform/seed"
)

// Every seeded image row has its bytes, and every image a book or author
// points at is seeded.
func TestSeedFilesConsistent(t *testing.T) {
	read := func(name string) []json.RawMessage {
		data, err := seedFiles.ReadFile("seed/" + name)
		if err != nil {
			t.Fatal(err)
		}
		rows, err := seed.Lines(data)
		if err != nil {
			t.Fatal(err)
		}
		return rows
	}
	images := map[string]bool{}
	ext := map[string]string{"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"}
	for _, raw := range read("book_images.jsonl") {
		var img struct {
			ID          string `json:"id"`
			ContentType string `json:"content_type"`
		}
		_ = json.Unmarshal(raw, &img)
		if _, err := seedFiles.ReadFile("seed/images/" + img.ID + "." + ext[img.ContentType]); err != nil {
			t.Errorf("image %s: %v", img.ID, err)
		}
		images[img.ID] = true
	}
	books := read("books.jsonl")
	if len(books) != 5 {
		t.Errorf("want 5 books, got %d", len(books))
	}
	for _, raw := range books {
		var b map[string]any
		_ = json.Unmarshal(raw, &b)
		for _, k := range []string{"cover_image_id", "back_cover_image_id", "author_photo_image_id"} {
			if v, ok := b[k].(string); ok && !images[v] {
				t.Errorf("book %v: %s %s not seeded", b["id"], k, v)
			}
		}
	}
	for _, raw := range read("book_authors.jsonl") {
		var a map[string]any
		_ = json.Unmarshal(raw, &a)
		if v, ok := a["photo_image_id"].(string); ok && !images[v] {
			t.Errorf("author %v: photo %s not seeded", a["id"], v)
		}
	}
}
