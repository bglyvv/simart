package baseline

import (
	"strings"
	"testing"

	"simart/internal/platform/migrate"
)

func TestBaselineFiles(t *testing.T) {
	files, err := migrate.Load(Migrations, "migrations")
	if err != nil {
		t.Fatal(err)
	}
	if len(files) != 2 || files[0].Version != "0000_dotnet_schema" || files[1].Version != "0001_dotnet_seed" {
		t.Fatalf("unexpected files: %v", files)
	}
	schema := files[0].SQL
	// The baseline is the .NET-era schema only: the Go migrations' tables
	// must not be in it, or they would fail on a new database.
	for _, goTable := range []string{"teachers", "guide_progress", "game_sessions", "habit_progress",
		"exams", "classes", "chat_messages", "lessons", "schema_migrations"} {
		if strings.Contains(schema, "CREATE TABLE public."+goTable+" (") {
			t.Errorf("baseline creates %s, which a Go migration creates", goTable)
		}
	}
	for _, t2 := range []string{"families", "parents", "children", "habit_tasks", "books", "playlists", "videos", "rewards", "games"} {
		if !strings.Contains(schema, "CREATE TABLE public."+t2+" (") {
			t.Errorf("baseline is missing %s", t2)
		}
	}
	// pg_dump's session settings would leak onto the pooled connection.
	if strings.Contains(schema, "set_config('search_path'") || strings.Contains(schema, "\\restrict") {
		t.Error("baseline still has pg_dump session settings")
	}
}
