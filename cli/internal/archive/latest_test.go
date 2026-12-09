package archive_test

import (
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/svkucheryavski/mathion/cli/internal/archive"
)

func TestSelectLatest(t *testing.T) {
	dir := t.TempDir()
	write := func(name string, mtime time.Time) {
		p := filepath.Join(dir, name)
		os.WriteFile(p, []byte("x"), 0o600)
		os.Chtimes(p, mtime, mtime)
	}
	base := time.Date(2026, 8, 6, 14, 15, 30, 0, time.UTC)
	write("mathion-backup-20260806T141500Z-v0.1.1.tar.gz", base.Add(-time.Minute))
	// same-second cluster: the -2 collision suffix sorts lexicographically FIRST
	// but is the NEWER file — mtime tie-break must pick it.
	write("mathion-backup-20260806T141530Z-v0.1.1.tar.gz", base)
	write("mathion-backup-20260806T141530Z-v0.1.1-2.tar.gz", base.Add(time.Second))
	write("notes.txt", base) // ignored (no prefix)
	got, _, err := archive.SelectLatest(dir)
	if err != nil {
		t.Fatal(err)
	}
	if filepath.Base(got) != "mathion-backup-20260806T141530Z-v0.1.1-2.tar.gz" {
		t.Fatalf("got %s", filepath.Base(got))
	}
	if _, _, err := archive.SelectLatest(t.TempDir()); err == nil {
		t.Fatalf("empty dir must error")
	}
}

func TestSelectLatestSameSecondUsesTheCounter(t *testing.T) {
	dir := t.TempDir()
	base := time.Date(2026, 8, 6, 14, 15, 30, 0, time.UTC)
	// A copy without -p gives the files new mtimes in copy order; the counter still decides.
	for i, name := range []string{
		"mathion-backup-20260806T141530Z-v0.1.1-10.tar.gz",
		"mathion-backup-20260806T141530Z-v0.1.1-2.tar.gz",
		"mathion-backup-20260806T141530Z-v0.1.1.tar.gz",
	} {
		p := filepath.Join(dir, name)
		os.WriteFile(p, []byte("x"), 0o600)
		mt := base.Add(time.Duration(i) * time.Second)
		os.Chtimes(p, mt, mt)
	}
	got, _, err := archive.SelectLatest(dir)
	if err != nil {
		t.Fatal(err)
	}
	if filepath.Base(got) != "mathion-backup-20260806T141530Z-v0.1.1-10.tar.gz" {
		t.Fatalf("got %s", filepath.Base(got))
	}
}

func TestSelectLatestVersionEndingInANumber(t *testing.T) {
	base := time.Date(2026, 8, 6, 14, 15, 30, 0, time.UTC)
	for _, tc := range []struct {
		files []string // oldest first; mtimes run the other way, as after a copy
		want  string
	}{
		{[]string{"mathion-backup-20260806T141530Z-beta-10.tar.gz", "mathion-backup-20260806T141530Z-beta-10-2.tar.gz"}, "mathion-backup-20260806T141530Z-beta-10-2.tar.gz"},
		{[]string{"mathion-backup-20260806T141530Z-beta-10-2.tar.gz", "mathion-backup-20260806T141530Z-beta-10-3.tar.gz"}, "mathion-backup-20260806T141530Z-beta-10-3.tar.gz"},
	} {
		dir := t.TempDir()
		for i, name := range tc.files {
			p := filepath.Join(dir, name)
			os.WriteFile(p, []byte("x"), 0o600)
			mt := base.Add(-time.Duration(i) * time.Second)
			os.Chtimes(p, mt, mt)
		}
		got, _, err := archive.SelectLatest(dir)
		if err != nil {
			t.Fatal(err)
		}
		if filepath.Base(got) != tc.want {
			t.Fatalf("files %v: got %s, want %s", tc.files, filepath.Base(got), tc.want)
		}
	}
}

func TestSelectLatestSkipsFutureDated(t *testing.T) {
	dir := t.TempDir()
	current := filepath.Join(dir, "mathion-backup-20260806T141500Z-v0.1.1.tar.gz")
	future := filepath.Join(dir, "mathion-backup-20991231T000000Z-v0.1.0.tar.gz")
	for _, p := range []string{current, future} {
		if err := os.WriteFile(p, []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	got, aside, err := archive.SelectLatest(dir)
	if err != nil || got != current {
		t.Fatalf("got %q err=%v, want the newest real backup %q", got, err, current)
	}
	if want := []string{filepath.Base(future)}; !reflect.DeepEqual(aside, want) {
		t.Fatalf("aside=%v want %v", aside, want)
	}
	if err := os.Remove(current); err != nil {
		t.Fatal(err)
	}
	_, aside, err = archive.SelectLatest(dir)
	if err == nil || !strings.Contains(err.Error(), "no backups matching") || !strings.Contains(err.Error(), "other than 1 dated more than an hour later than this server's clock") {
		t.Fatalf("only a future-dated backup left: want the no-backups error naming it, got %v", err)
	}
	if len(aside) != 1 {
		t.Fatalf("the error must still return the set-aside name; aside=%v", aside)
	}
}
