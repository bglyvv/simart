package migrate

import (
	"reflect"
	"testing"
	"testing/fstest"
)

func TestLoadSortsAndSkipsNonSQL(t *testing.T) {
	fsys := fstest.MapFS{
		"m/0002_b.sql":   {Data: []byte("B")},
		"m/0001_a.sql":   {Data: []byte("A")},
		"m/README.md":    {Data: []byte("x")},
		"m/0010_c.sql":   {Data: []byte("C")},
		"other/0003.sql": {Data: []byte("no")},
	}
	files, err := Load(fsys, "m")
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, f := range files {
		got = append(got, f.Version+"="+f.SQL)
	}
	want := []string{"0001_a=A", "0002_b=B", "0010_c=C"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
}

func TestPending(t *testing.T) {
	files := []File{{Version: "0001_a"}, {Version: "0002_b"}, {Version: "0003_c"}}
	got := Pending(files, map[string]bool{"0001_a": true, "0003_c": true})
	if len(got) != 1 || got[0].Version != "0002_b" {
		t.Fatalf("got %v", got)
	}
	if len(Pending(files, map[string]bool{"0001_a": true, "0002_b": true, "0003_c": true})) != 0 {
		t.Fatal("expected nothing pending")
	}
}
