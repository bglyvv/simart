package seed

import "testing"

func TestLinesSkipsBlankAndRejectsNonObjects(t *testing.T) {
	rows, err := Lines([]byte("{\"id\":1}\n\n  {\"id\":2}  \n"))
	if err != nil || len(rows) != 2 || string(rows[1]) != `{"id":2}` {
		t.Fatalf("got %q, %v", rows, err)
	}
	if _, err := Lines([]byte("{\"id\":1}\n[1,2]\n")); err == nil {
		t.Fatal("expected an error for a non-object line")
	}
}
