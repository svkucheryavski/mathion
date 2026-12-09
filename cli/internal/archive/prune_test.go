package archive

import (
	"context"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"testing"
	"time"
)

// mkBackup writes a regular backup-shaped file with the given mtime.
func mkBackup(t *testing.T, dir, name string, mtime time.Time) string {
	t.Helper()
	p := filepath.Join(dir, name)
	if err := os.WriteFile(p, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(p, mtime, mtime); err != nil {
		t.Fatal(err)
	}
	return p
}

func names(t *testing.T, dir string) []string {
	t.Helper()
	es, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	var out []string
	for _, e := range es {
		out = append(out, e.Name())
	}
	sort.Strings(out)
	return out
}

var t0 = time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC)

func bname(day int) string {
	return "mathion-backup-202611" + twoDigits(day) + "T120000Z-v0.4.0.tar.gz"
}

func twoDigits(n int) string {
	return string(rune('0'+n/10)) + string(rune('0'+n%10))
}

func TestPruneKeepsNewestThree(t *testing.T) {
	dir := t.TempDir()
	for d := 1; d <= 5; d++ {
		mkBackup(t, dir, bname(d), t0)
	}
	removed, failed, _, err := PruneBackups(context.Background(), dir, 3)
	if err != nil || len(failed) != 0 {
		t.Fatalf("err=%v failed=%v", err, failed)
	}
	if want := []string{bname(2), bname(1)}; !reflect.DeepEqual(removed, want) {
		t.Fatalf("removed=%v want %v", removed, want)
	}
	if want := []string{bname(3), bname(4), bname(5)}; !reflect.DeepEqual(names(t, dir), want) {
		t.Fatalf("left=%v want %v", names(t, dir), want)
	}
}

func TestPruneSameSecondOrder(t *testing.T) {
	a := "mathion-backup-20261129T111710Z-v0.4.0.tar.gz"
	b := "mathion-backup-20261129T111710Z-v0.4.0-2.tar.gz"
	setup := func() string {
		dir := t.TempDir()
		mkBackup(t, dir, a, t0)
		mkBackup(t, dir, b, t0.Add(time.Second))
		mkBackup(t, dir, bname(2), t0)
		mkBackup(t, dir, bname(1), t0)
		return dir
	}
	dir := setup()
	removed, _, _, err := PruneBackups(context.Background(), dir, 3)
	if err != nil || !reflect.DeepEqual(removed, []string{bname(1)}) {
		t.Fatalf("keep=3: removed=%v err=%v", removed, err)
	}
	dir = setup()
	if _, _, _, err := PruneBackups(context.Background(), dir, 1); err != nil {
		t.Fatal(err)
	}
	if want := []string{b}; !reflect.DeepEqual(names(t, dir), want) {
		t.Fatalf("keep=1: left=%v want %v", names(t, dir), want)
	}
}

func TestPruneVersionEndingInANumber(t *testing.T) {
	dir := t.TempDir()
	older := "mathion-backup-20261101T000000Z-beta-10.tar.gz"
	newer := "mathion-backup-20261101T000000Z-beta-10-2.tar.gz"
	mkBackup(t, dir, older, t0.Add(time.Second)) // mtimes swapped, as after a copy
	mkBackup(t, dir, newer, t0)
	if _, _, _, err := PruneBackups(context.Background(), dir, 1); err != nil {
		t.Fatal(err)
	}
	if want := []string{newer}; !reflect.DeepEqual(names(t, dir), want) {
		t.Fatalf("left=%v want %v", names(t, dir), want)
	}
}

func TestPruneLeavesOtherFiles(t *testing.T) {
	dir := t.TempDir()
	for d := 1; d <= 4; d++ {
		mkBackup(t, dir, bname(d), t0)
	}
	others := []string{".update-journal.json", "mathion-backup-x.tmp", "notes.txt"}
	for _, n := range others {
		if err := os.WriteFile(filepath.Join(dir, n), []byte("y"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	oldDir := "mathion-backup-20200101T000000Z-v0.1.0.tar.gz"
	if err := os.Mkdir(filepath.Join(dir, oldDir), 0o700); err != nil {
		t.Fatal(err)
	}
	link := "mathion-backup-20200102T000000Z-v0.1.0.tar.gz"
	if err := os.Symlink(filepath.Join(dir, bname(4)), filepath.Join(dir, link)); err != nil {
		t.Fatal(err)
	}
	removed, _, _, err := PruneBackups(context.Background(), dir, 3)
	if err != nil || !reflect.DeepEqual(removed, []string{bname(1)}) {
		t.Fatalf("removed=%v err=%v", removed, err)
	}
	left := names(t, dir)
	for _, n := range append(others, oldDir, link) {
		found := false
		for _, l := range left {
			if l == n {
				found = true
			}
		}
		if !found {
			t.Fatalf("%s must be left alone; left=%v", n, left)
		}
	}
}

func TestPruneFewerThanKeep(t *testing.T) {
	dir := t.TempDir()
	mkBackup(t, dir, bname(1), t0)
	mkBackup(t, dir, bname(2), t0)
	removed, failed, _, err := PruneBackups(context.Background(), dir, 3)
	if err != nil || len(removed) != 0 || len(failed) != 0 {
		t.Fatalf("removed=%v failed=%v err=%v", removed, failed, err)
	}
	if len(names(t, dir)) != 2 {
		t.Fatalf("left=%v", names(t, dir))
	}
}

func TestPruneProtect(t *testing.T) {
	dir := t.TempDir()
	var oldest string
	for d := 1; d <= 5; d++ {
		p := mkBackup(t, dir, bname(d), t0)
		if d == 1 {
			oldest = p
		}
	}
	removed, _, extra, err := PruneBackups(context.Background(), dir, 3, oldest)
	if err != nil || !reflect.DeepEqual(removed, []string{bname(2)}) {
		t.Fatalf("removed=%v err=%v", removed, err)
	}
	if want := []string{bname(1)}; !reflect.DeepEqual(extra, want) {
		t.Fatalf("extra=%v want %v", extra, want)
	}
	if want := []string{bname(1), bname(3), bname(4), bname(5)}; !reflect.DeepEqual(names(t, dir), want) {
		t.Fatalf("left=%v want %v", names(t, dir), want)
	}
}

func TestPruneReportsFailure(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("mode 0500 does not block a root unlink")
	}
	dir := t.TempDir()
	for d := 1; d <= 4; d++ {
		mkBackup(t, dir, bname(d), t0)
	}
	if err := os.Chmod(dir, 0o500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(dir, 0o700) })
	removed, failed, _, err := PruneBackups(context.Background(), dir, 3)
	if err != nil || len(removed) != 0 || len(failed) != 1 || failed[0].Name != bname(1) || failed[0].Err == nil {
		t.Fatalf("removed=%v failed=%v err=%v", removed, failed, err)
	}
	if len(names(t, dir)) != 4 {
		t.Fatalf("left=%v", names(t, dir))
	}
}

func TestPruneUnreadableDir(t *testing.T) {
	if _, _, _, err := PruneBackups(context.Background(), filepath.Join(t.TempDir(), "missing"), 3); err == nil {
		t.Fatal("a missing folder must be an error")
	}
}

func TestPruneStopsWhenCancelled(t *testing.T) {
	dir := t.TempDir()
	for d := 1; d <= 5; d++ {
		mkBackup(t, dir, bname(d), t0)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	removed, failed, _, err := PruneBackups(ctx, dir, 3)
	if err == nil || len(removed) != 0 || len(failed) != 0 {
		t.Fatalf("a cancelled prune removes nothing and says so; removed=%v failed=%v err=%v", removed, failed, err)
	}
	if len(names(t, dir)) != 5 {
		t.Fatalf("left=%v", names(t, dir))
	}
}

// future is a backup name dated far past any real clock.
const future = "mathion-backup-20991231T000000Z-v0.4.0.tar.gz"

func TestPruneSetsAsideFutureDated(t *testing.T) {
	dir := t.TempDir()
	for d := 1; d <= 5; d++ {
		mkBackup(t, dir, bname(d), t0)
	}
	mkBackup(t, dir, future, t0)
	removed, failed, _, err := PruneBackups(context.Background(), dir, 3)
	if err != nil || len(failed) != 0 {
		t.Fatalf("err=%v failed=%v", err, failed)
	}
	if want := []string{bname(2), bname(1)}; !reflect.DeepEqual(removed, want) {
		t.Fatalf("removed=%v want %v (the newest 3 real ones stay)", removed, want)
	}
	if want := []string{bname(3), bname(4), bname(5), future}; !reflect.DeepEqual(names(t, dir), want) {
		t.Fatalf("left=%v want %v", names(t, dir), want)
	}
}

func TestFutureDatedUsesAnHourOfMargin(t *testing.T) {
	fixed := time.Date(2026, 12, 9, 12, 0, 0, 0, time.UTC)
	orig := now
	now = func() time.Time { return fixed }
	defer func() { now = orig }()
	dir := t.TempDir()
	soon := "mathion-backup-20261209T125900Z-v0.4.0.tar.gz"  // 59 minutes ahead: a small clock correction
	edge := "mathion-backup-20261209T130000Z-v0.4.0.tar.gz"  // exactly an hour ahead: still real
	later := "mathion-backup-20261209T130100Z-v0.4.0.tar.gz" // 61 minutes ahead
	latest := "mathion-backup-20261210T000000Z-v0.4.0.tar.gz"
	for _, n := range []string{bname(1), soon, edge, later, latest} {
		mkBackup(t, dir, n, t0)
	}
	got, err := FutureDated(dir)
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{latest, later}; !reflect.DeepEqual(got, want) {
		t.Fatalf("FutureDated=%v want %v (newest first; the 59-minute one is real)", got, want)
	}
	sel, aside, err := SelectLatest(dir)
	if err != nil || filepath.Base(sel) != edge {
		t.Fatalf("SelectLatest=%v err=%v, want %s", sel, err, edge)
	}
	if !reflect.DeepEqual(aside, []string{latest, later}) {
		t.Fatalf("SelectLatest aside=%v want %v", aside, []string{latest, later})
	}
	if _, err := FutureDated(filepath.Join(dir, "missing")); err == nil {
		t.Fatal("an unreadable folder must error")
	}
}

func TestSelectLatestListsAsideFromTheSameReading(t *testing.T) {
	calls := 0
	orig := now
	now = func() time.Time { // the clock steps back after the first reading
		calls++
		if calls == 1 {
			return time.Date(2026, 12, 9, 12, 0, 0, 0, time.UTC)
		}
		return time.Date(2026, 12, 9, 10, 0, 0, 0, time.UTC)
	}
	defer func() { now = orig }()
	dir := t.TempDir()
	newer := "mathion-backup-20261209T113000Z-v0.4.0.tar.gz"
	older := "mathion-backup-20261209T090000Z-v0.4.0.tar.gz"
	for _, n := range []string{newer, older} {
		mkBackup(t, dir, n, t0)
	}
	sel, aside, err := SelectLatest(dir)
	if err != nil || filepath.Base(sel) != newer || len(aside) != 0 || calls != 1 {
		t.Fatalf("sel=%s aside=%v err=%v calls=%d: want %s, nothing aside, one clock reading", filepath.Base(sel), aside, err, calls, newer)
	}
}
