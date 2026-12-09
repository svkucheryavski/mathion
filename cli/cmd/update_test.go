package cmd

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/svkucheryavski/mathion/cli/internal/compose"
	"github.com/svkucheryavski/mathion/cli/internal/config"
	"github.com/svkucheryavski/mathion/cli/internal/varlib"
)

// setupUpdateEnv is setupRestoreEnv plus a NON-drifted on-disk compose (== the embed),
// so update tests are not spuriously "drifted" once runUpdate computes composeDiffers.
// Drift tests overwrite docker-compose.yml (or write the marker) explicitly.
func setupUpdateEnv(t *testing.T) string {
	t.Helper()
	cfg := setupRestoreEnv(t)
	if err := os.WriteFile(filepath.Join(cfg, "docker-compose.yml"), compose.ComposeYAML, 0o644); err != nil {
		t.Fatal(err)
	}
	return cfg
}

// TestUpdateGuardPreconditionValidatesEnv: a broken/incomplete .env aborts BEFORE
// any docker call — ValidateEnvComplete precedes every mutation.
func TestUpdateGuardPreconditionValidatesEnv(t *testing.T) {
	cfg := setupBackupEnv(t) // minimal .env → ValidateEnvComplete FAILS
	f := &compose.FakeRunner{}
	app, _, _ := engineApp(cfg, f, "")
	if err := runUpdate(context.Background(), app, updateOpts{Version: "v2.0.0", Yes: true}); err == nil {
		t.Fatal("expected non-nil error from incomplete .env precondition")
	}
	if len(f.Calls) != 0 {
		t.Fatalf("no docker call must precede the env check; got %v", f.Calls)
	}
}

// TestUpdateGuardSameTagJSONMatch: target == active tag and /version returns the
// exact JSON {"version":<tag>} → exit 0 "already at <tag>", NO docker pull.
func TestUpdateGuardSameTagJSONMatch(t *testing.T) {
	cfg := setupUpdateEnv(t) // active tag = v0.1.1
	useGateServer(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"version":"v0.1.1"}`))
	})
	f := &compose.FakeRunner{}
	app, out, _ := engineApp(cfg, f, "")
	if err := runUpdate(context.Background(), app, updateOpts{Version: "v0.1.1", Yes: true}); err != nil {
		t.Fatalf("same-tag JSON match must return nil; got %v", err)
	}
	if !strings.Contains(out.String(), "already at v0.1.1") {
		t.Fatalf("want \"already at v0.1.1\" in output; got %q", out.String())
	}
	if hasCall(f.Calls, isPull) {
		t.Fatalf("same-tag guard must NOT pull; got %v", f.Calls)
	}
}

// TestUpdateGuardSameTagLegacyNotSupported: target == active tag but /version is a
// legacy 200 text/html SPA shell → strict probe fails → exit 0 "not supported",
// NO docker pull.
func TestUpdateGuardSameTagLegacyNotSupported(t *testing.T) {
	cfg := setupUpdateEnv(t) // active tag = v0.1.1
	useGateServer(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("<!doctype html><html><body>app</body></html>"))
	})
	f := &compose.FakeRunner{}
	app, out, _ := engineApp(cfg, f, "")
	if err := runUpdate(context.Background(), app, updateOpts{Version: "v0.1.1", Yes: true}); err != nil {
		t.Fatalf("same-tag legacy shell must return nil; got %v", err)
	}
	if !strings.Contains(out.String(), "a same-version refresh is not supported") {
		t.Fatalf("want \"a same-version refresh is not supported\" in output; got %q", out.String())
	}
	if hasCall(f.Calls, isPull) {
		t.Fatalf("same-tag guard must NOT pull; got %v", f.Calls)
	}
}

// TestUpdatePullDistinctTargetCapturesA: a DISTINCT target pulls then image-inspects
// for A, in that order with exact args, and NEVER probes /version.
func TestUpdatePullDistinctTargetCapturesA(t *testing.T) {
	cfg := setupUpdateEnv(t) // active tag = v0.1.1
	// Install a counting /version server so any stray probe on a distinct target is
	// caught; a distinct target must never probe.
	n := useGateServer(t, func(w http.ResponseWriter, r *http.Request) {})
	// Steps 5-10 now run to completion, so drive a full valid backup/migrate/recreate
	// and stub the step-10 commit gate to nil so the run returns nil. stubGate replaces
	// gateFn only — NOT probeVersionOnce — so the counting server below still catches a
	// stray guard probe on the distinct-target path (the 0-probe assertion stays live).
	stubGate(t, nil)
	f := update21Fake(t)
	app, _, _ := engineApp(cfg, f, "")
	if err := runUpdate(context.Background(), app, updateOpts{Version: "v2.0.0", Yes: true}); err != nil {
		t.Fatalf("distinct target with a good pull must return nil; got %v", err)
	}
	if got := atomic.LoadInt32(n); got != 0 {
		t.Fatalf("a distinct target must NOT probe /version; got %d probes", got)
	}
	wantPull := []string{"pull", compose.ImageRepo + ":v2.0.0"}
	pullIdx := idxOfCall(f.Calls, isPull)
	if pullIdx < 0 {
		t.Fatalf("expected a pull call; got %v", f.Calls)
	}
	if !reflect.DeepEqual(f.Calls[pullIdx], wantPull) {
		t.Fatalf("pull args = %v; want %v", f.Calls[pullIdx], wantPull)
	}
	wantInspect := []string{"image", "inspect", compose.ImageRepo + ":v2.0.0", "--format", "{{.Id}}"}
	inspectIdx := idxOfCall(f.Calls, func(a []string) bool { return reflect.DeepEqual(a, wantInspect) })
	if inspectIdx < 0 {
		t.Fatalf("expected an image-inspect for A; got %v", f.Calls)
	}
	if !(pullIdx < inspectIdx) {
		t.Fatalf("pull (idx %d) must precede image-inspect (idx %d); calls %v", pullIdx, inspectIdx, f.Calls)
	}
}

// TestUpdatePullBadTagAborts: a failed pull aborts before capturing A — no
// image-inspect for the id is issued, and (trivially) no backup is taken.
func TestUpdatePullBadTagAborts(t *testing.T) {
	cfg := setupUpdateEnv(t) // active tag = v0.1.1
	f := &compose.FakeRunner{RunFunc: func(args []string) error { return errors.New("manifest unknown") }}
	app, _, _ := engineApp(cfg, f, "")
	if err := runUpdate(context.Background(), app, updateOpts{Version: "v9.9.9", Yes: true}); err == nil {
		t.Fatal("expected non-nil error from a failed pull")
	}
	if hasCall(f.Calls, joinHas("{{.Id}}")) {
		t.Fatalf("a failed pull must abort before the A image-inspect; got %v", f.Calls)
	}
}

// TestUpdateGuardConfirmDeclined: a distinct target with Yes=false and "n" declines
// before the pull.
func TestUpdateGuardConfirmDeclined(t *testing.T) {
	cfg := setupUpdateEnv(t) // active tag = v0.1.1
	f := &compose.FakeRunner{}
	app, _, _ := engineApp(cfg, f, "n\n")
	if err := runUpdate(context.Background(), app, updateOpts{Version: "v2.0.0"}); err == nil {
		t.Fatal("expected non-nil error when the confirm is declined")
	}
	if hasCall(f.Calls, isPull) {
		t.Fatalf("a declined confirm must NOT pull; got %v", f.Calls)
	}
}

// TestUpdateGuardConfirmNoRollbackClause: the failure clause is branched on
// --no-rollback (both sub-cases decline so the confirm prints then aborts).
func TestUpdateGuardConfirmNoRollbackClause(t *testing.T) {
	t.Run("rollback", func(t *testing.T) {
		cfg := setupUpdateEnv(t)
		f := &compose.FakeRunner{}
		app, out, _ := engineApp(cfg, f, "n\n")
		_ = runUpdate(context.Background(), app, updateOpts{Version: "v2.0.0"})
		if !strings.Contains(out.String(), "auto-rollback on failure") {
			t.Fatalf("want \"auto-rollback on failure\" in output; got %q", out.String())
		}
	})
	t.Run("no-rollback", func(t *testing.T) {
		cfg := setupUpdateEnv(t)
		f := &compose.FakeRunner{}
		app, out, _ := engineApp(cfg, f, "n\n")
		_ = runUpdate(context.Background(), app, updateOpts{Version: "v2.0.0", NoRollback: true})
		if !strings.Contains(out.String(), "left as-is; recover with mathion restore") {
			t.Fatalf("want \"left as-is; recover with mathion restore\" in output; got %q", out.String())
		}
	})
}

// --- update steps 5-6b (stop, offline backup, pre-mutation validate, breadcrumb) ---

// update21Fake drives a full Task-21 run to a REAL, prescan-valid auto-backup and a
// resolvable preflight. OutputFunc: ps -q db => "dbcid" (backup precondition), alembic
// current => a rev, then delegate to recordedIDLocalOutput (ps -q app => "", image
// inspect …{{.Id}} => "sha256:rec" [= captured A and manifest ImageID], recorded-id
// inspect => "" present). StreamFunc writes real db.dump bytes + a VALID assets tar.
func update21Fake(t *testing.T) *compose.FakeRunner {
	tarBytes := validAssetsTar(t)
	return &compose.FakeRunner{
		OutputFunc: func(args []string) (string, error) {
			j := strings.Join(args, " ")
			switch {
			case strings.Contains(j, "ps -q db"):
				return "dbcid\n", nil
			case strings.Contains(j, "alembic current"):
				return "67e8294b4267 (head)\n", nil
			}
			return recordedIDLocalOutput(args)
		},
		StreamFunc: func(w io.Writer, args []string) error {
			j := strings.Join(args, " ")
			switch {
			case strings.Contains(j, "pg_dump"):
				_, _ = w.Write([]byte("DBDUMP"))
			case strings.Contains(j, "tar -C /data/mathion/assets"):
				_, _ = w.Write(tarBytes)
			}
			return nil
		},
	}
}

// TestUpdate6HappyOrderingAndBreadcrumb pins the whole steps-5..6b spine in one run:
// (a) ordering stop app -> offline backup (pg_dump stream) -> 6a preflight inspect;
// (b) 6a's preflight never retags (no `docker tag` anywhere); (c) the step-6b
// breadcrumb lands with EXACTLY the 7 fields, target_image_id == the captured A.
func TestUpdate6HappyOrderingAndBreadcrumb(t *testing.T) {
	cfg := setupUpdateEnv(t)
	f := update21Fake(t)
	// Steps 7-10 now exist; a PASSING step-10 gate would clear the very breadcrumb this
	// test inspects. Stub the gate to FAIL so the run stops at step 10 with steps 5-6b
	// already done and the breadcrumb still on disk (the technique the restore
	// PullFlagged tests use to freeze pre-clear state for inspection).
	stubGate(t, errors.New("gate stop"))
	app, _, _ := engineApp(cfg, f, "")
	if err := runUpdate(context.Background(), app, updateOpts{Version: "v2.0.0", Yes: true}); err == nil || !strings.Contains(err.Error(), "gate stop") {
		t.Fatalf("the stubbed step-10 gate failure must surface (freezing the breadcrumb); got %v", err)
	}
	// (a) ordering: stop app -> backup pg_dump stream -> 6a preflight recorded-id inspect
	// (image inspect sha256:rec — unique to the preflight, unlike the pre-stop A-capture
	// inspect which targets ImageRepo:<tag>).
	si := idxOfCall(f.Calls, joinHas("stop app"))
	bi := idxOfCall(f.Calls, joinHas("pg_dump"))
	pi := idxOfCall(f.Calls, joinHas("inspect sha256:rec"))
	if si < 0 || bi < 0 || pi < 0 || !(si < bi && bi < pi) {
		t.Fatalf("bad order stop=%d backup=%d preflight=%d calls=%v", si, bi, pi, f.Calls)
	}
	// (b) 6a's preflight is read-only: no docker tag anywhere.
	if hasCall(f.Calls, isTag) {
		t.Fatalf("update steps 5-6b must never retag; calls=%v", f.Calls)
	}
	// (c) the durable breadcrumb landed with exactly the step-6b fields.
	j, present, err := varlib.ReadJournal()
	if err != nil || !present {
		t.Fatalf("breadcrumb must be present after 6b (present=%v err=%v)", present, err)
	}
	if j.Schema != 1 || j.Kind != "update" || j.OldTag != "v0.1.1" || j.TargetTag != "v2.0.0" || j.TargetImageID != "sha256:rec" {
		t.Fatalf("breadcrumb fields = %+v", j)
	}
	if j.CreatedAt == "" {
		t.Fatal("breadcrumb created_at must be set")
	}
	if j.BackupPath == "" || !strings.HasPrefix(j.BackupPath, varlib.BackupsDir()) {
		t.Fatalf("breadcrumb backup_path = %q, want a managed backups-dir path", j.BackupPath)
	}
}

// TestUpdate6aValidateFailStartsApp: the auto-backup's inner assets.tar is garbage, so
// 6a's PrescanAssets rejects the rollback point BEFORE any mutation — a clean abort
// that (i) starts app back up, (ii) writes NO breadcrumb, (iii) never retags. The
// parent ctx is pre-cancelled, so the start-app must run under context.WithoutCancel
// (its CtxSnap is LIVE) while the earlier stop-app snapshotted the cancelled parent.
func TestUpdate6aValidateFailStartsApp(t *testing.T) {
	cfg := setupUpdateEnv(t)
	f := update21Fake(t)
	// Corrupt the auto-backup's inner assets.tar so 6a's PrescanAssets fails.
	f.StreamFunc = func(w io.Writer, args []string) error {
		j := strings.Join(args, " ")
		switch {
		case strings.Contains(j, "pg_dump"):
			_, _ = w.Write([]byte("DBDUMP"))
		case strings.Contains(j, "tar -C /data/mathion/assets"):
			_, _ = w.Write([]byte("ASSETS")) // GARBAGE -> invalid inner tar
		}
		return nil
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	app, _, _ := engineApp(cfg, f, "")
	if err := runUpdate(ctx, app, updateOpts{Version: "v2.0.0", Yes: true}); err == nil {
		t.Fatal("6a must reject an invalid inner assets.tar")
	}
	if !hasCall(f.Calls, joinHas("start app")) {
		t.Fatalf("a 6a failure must start app; calls=%v", f.Calls)
	}
	if _, present, _ := varlib.ReadJournal(); present {
		t.Fatal("a 6a failure must not write a breadcrumb (nothing mutated)")
	}
	if hasCall(f.Calls, isTag) {
		t.Fatalf("6a must never retag; calls=%v", f.Calls)
	}
	// WithoutCancel proof: start app ran on a LIVE ctx though the parent was cancelled.
	sti := idxOfCall(f.Calls, joinHas("start app"))
	spi := idxOfCall(f.Calls, joinHas("stop app"))
	if f.CtxSnaps[sti].Err != nil {
		t.Fatalf("start app must run under context.WithoutCancel (live ctx); got Err=%v", f.CtxSnaps[sti].Err)
	}
	if f.CtxSnaps[spi].Err == nil {
		t.Fatal("stop app should have snapshotted the CANCELLED parent ctx")
	}
}

// TestUpdateBackupFailStartsApp: backupEngine's db-running precondition fails (ps -q db
// => ""), so step 6 aborts with "start the stack first". The engine must start app back
// up and write NO breadcrumb.
func TestUpdateBackupFailStartsApp(t *testing.T) {
	cfg := setupUpdateEnv(t)
	f := &compose.FakeRunner{
		OutputFunc: func(args []string) (string, error) {
			if strings.Contains(strings.Join(args, " "), "ps -q db") {
				return "", nil // backupEngine => "start the stack first"
			}
			return recordedIDLocalOutput(args)
		},
	}
	app, _, _ := engineApp(cfg, f, "")
	if err := runUpdate(context.Background(), app, updateOpts{Version: "v2.0.0", Yes: true}); err == nil {
		t.Fatal("a backup precondition failure must abort")
	}
	if !hasCall(f.Calls, joinHas("start app")) {
		t.Fatalf("a step-6 backup failure must start app; calls=%v", f.Calls)
	}
	if _, present, _ := varlib.ReadJournal(); present {
		t.Fatal("a step-6 backup failure must not write a breadcrumb")
	}
}

// TestUpdate6bWriteFailStartsApp: backup + 6a succeed, but the 6b breadcrumb write
// fails (stubbed seam). That is a PRE-mutation abort: the error surfaces (carrying the
// write failure), app is started back up, and no breadcrumb persists.
func TestUpdate6bWriteFailStartsApp(t *testing.T) {
	cfg := setupUpdateEnv(t)
	f := update21Fake(t)
	prev := writeJournalFn
	writeJournalFn = func(varlib.Journal) error { return errors.New("fsync failed") }
	t.Cleanup(func() { writeJournalFn = prev })
	app, _, _ := engineApp(cfg, f, "")
	err := runUpdate(context.Background(), app, updateOpts{Version: "v2.0.0", Yes: true})
	if err == nil || !strings.Contains(err.Error(), "fsync failed") {
		t.Fatalf("a 6b write failure must surface; got %v", err)
	}
	if !hasCall(f.Calls, joinHas("start app")) {
		t.Fatalf("a 6b write failure must start app; calls=%v", f.Calls)
	}
	if _, present, _ := varlib.ReadJournal(); present {
		t.Fatal("a failed 6b write must persist no breadcrumb")
	}
}

// --- update steps 7-10 (migrate, re-pin, recreate, strict gate = commit point) ---

// captureGate records the args the engine passes to the step-10 gate seam and returns
// ret; restores the previous gateFn on cleanup.
func captureGate(t *testing.T, ret error) *struct {
	ID, Ver        string
	Strict, Called bool
} {
	t.Helper()
	c := &struct {
		ID, Ver        string
		Strict, Called bool
	}{}
	prev := gateFn
	gateFn = func(_ context.Context, _ *App, id, ver string, strict bool) error {
		c.ID, c.Ver, c.Strict, c.Called = id, ver, strict, true
		return ret
	}
	t.Cleanup(func() { gateFn = prev })
	return c
}

// TestUpdateMigrateRunEnvTargetOnly pins step 7: the migrate one-off runs via the
// env-aware RunEnv with EXACTLY one env element (MATHION_VERSION=<target>) and nowhere
// else; it carries the deterministic --name/--label + --pull never; it precedes the
// step-9 recreate; and the step-8 re-pin took only after migrate succeeded.
func TestUpdateMigrateRunEnvTargetOnly(t *testing.T) {
	cfg := setupUpdateEnv(t)
	f := update21Fake(t)
	captureGate(t, nil) // pass the gate so the whole run completes
	app, _, _ := engineApp(cfg, f, "")
	if err := runUpdate(context.Background(), app, updateOpts{Version: "v2.0.0", Yes: true}); err != nil {
		t.Fatalf("a full happy-path update must return nil; got %v", err)
	}
	// (a) EXACTLY one *Env call — the migrate one-off — carrying ONLY the target env
	// (backupEngine + preflight use no *Env call).
	if len(f.EnvCalls) != 1 {
		t.Fatalf("want exactly one Env call (migrate); got %d: %v", len(f.EnvCalls), f.EnvCalls)
	}
	if want := []string{"MATHION_VERSION=v2.0.0"}; !reflect.DeepEqual(f.EnvCalls[0], want) {
		t.Fatalf("migrate env = %v; want %v", f.EnvCalls[0], want)
	}
	// (b) the migrate argv carries the deterministic --name/--label + --pull never.
	mi := idxOfCall(f.Calls, joinHas("alembic upgrade head"))
	if mi < 0 {
		t.Fatalf("expected a migrate call; got %v", f.Calls)
	}
	migrate := f.Calls[mi]
	worker := fmt.Sprintf("mathion_migrate_%d", os.Getpid())
	for _, tok := range []string{"--name", worker, "--label", "io.mathion.worker=1", "--pull", "never"} {
		if !slices.Contains(migrate, tok) {
			t.Fatalf("migrate call missing %q; got %v", tok, migrate)
		}
	}
	// (c) ordering: migrate precedes the step-9 recreate.
	ri := idxOfCall(f.Calls, joinHas("up -d --wait --pull never app"))
	if ri < 0 || !(mi < ri) {
		t.Fatalf("migrate (idx %d) must precede recreate (idx %d); calls %v", mi, ri, f.Calls)
	}
	// (d) step-8 re-pin took (only after migrate) — .env now pins the target.
	env, err := config.ReadEnvFile(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if env["MATHION_VERSION"] != "v2.0.0" {
		t.Fatalf("re-pin: MATHION_VERSION = %q; want v2.0.0", env["MATHION_VERSION"])
	}
}

// TestUpdateGatePassCommits pins step 10: the strict gate is wired with the captured A
// as the target id, the target version, and strictVersion=true; a PASS is the commit
// point — the breadcrumb is cleared and the success line printed.
func TestUpdateGatePassCommits(t *testing.T) {
	cfg := setupUpdateEnv(t)
	f := update21Fake(t)
	c := captureGate(t, nil)
	app, out, _ := engineApp(cfg, f, "")
	if err := runUpdate(context.Background(), app, updateOpts{Version: "v2.0.0", Yes: true}); err != nil {
		t.Fatalf("a passing gate must commit and return nil; got %v", err)
	}
	// Gate WIRING: strict, id == the captured A ("sha256:rec"), version == target.
	if !c.Called || c.ID != "sha256:rec" || c.Ver != "v2.0.0" || !c.Strict {
		t.Fatalf("gate wiring = %+v; want Called id=sha256:rec ver=v2.0.0 strict=true", c)
	}
	// COMMIT: the breadcrumb is cleared on the gate pass.
	if _, present, _ := varlib.ReadJournal(); present {
		t.Fatal("a passing gate must clear the recovery breadcrumb")
	}
	if !strings.Contains(out.String(), "updated v0.1.1 → v2.0.0 (backup: ") {
		t.Fatalf("want the commit success line; got %q", out.String())
	}
}

func TestExitCodeCommittedPending(t *testing.T) {
	if got := exitCode(committedPendingError{err: errors.New("x")}); got != 2 {
		t.Fatalf("committedPendingError → 2; got %d", got)
	}
	if got := exitCode(nil); got != 0 {
		t.Fatalf("nil → 0; got %d", got)
	}
	if got := exitCode(rollbackFailedError{err: errors.New("x")}); got != 3 {
		t.Fatalf("rollbackFailedError → 3; got %d", got)
	}
	if got := exitCode(errors.New("plain")); got != 1 {
		t.Fatalf("plain → 1; got %d", got)
	}
}

// TestUpdateGatePostRemoveWarns: the gate passes but the post-commit RemoveJournal
// fails (the gate stub turns the backups dir read-only exactly when it runs). That is a
// DISTINCT non-rollback warning — the update stays committed (no restore, not exit 3),
// the breadcrumb is left in place, and the operator is told to remove it manually.
func TestUpdateGatePostRemoveWarns(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("mode 0500 does not block a root unlink")
	}
	cfg := setupUpdateEnv(t)
	f := update21Fake(t)
	// Side-effect gate: read-only the backups dir AFTER 6b wrote the breadcrumb and
	// BEFORE the post-gate unlink, so RemoveJournal's os.Remove fails.
	prev := gateFn
	gateFn = func(context.Context, *App, string, string, bool) error {
		_ = os.Chmod(varlib.BackupsDir(), 0o500)
		return nil
	}
	t.Cleanup(func() { _ = os.Chmod(varlib.BackupsDir(), 0o700); gateFn = prev })
	app, _, _ := engineApp(cfg, f, "")
	err := runUpdate(context.Background(), app, updateOpts{Version: "v2.0.0", Yes: true})
	if err == nil || !strings.Contains(err.Error(), "could not remove the recovery breadcrumb") {
		t.Fatalf("a failed post-gate breadcrumb clear must warn; got %v", err)
	}
	if exitCode(err) != 2 {
		t.Fatalf("a failed post-commit breadcrumb clear is exit 2 (commit done, cleanup pending); got %d", exitCode(err))
	}
	// The unlink failed → the breadcrumb is STILL present (no rollback deleted it).
	if _, present, _ := varlib.ReadJournal(); !present {
		t.Fatal("a failed clear must leave the breadcrumb in place")
	}
	// Guard against an accidental rollback: this task never restores.
	if hasCall(f.Calls, joinHas("mathion_restore_db_")) {
		t.Fatalf("this task never rolls back; got a restore call: %v", f.Calls)
	}
}

// --- update failure matrix (auto-rollback / --no-rollback / interrupt / exit-3) ---

// strictDiscriminatingGate stubs gateFn so update's FORWARD gate (strict=true) FAILS
// while the auto-rollback's own gate (strict=false) PASSES — a single seam that makes
// update fail its commit gate yet lets the rewind's non-strict gate succeed.
func strictDiscriminatingGate(t *testing.T) {
	t.Helper()
	prev := gateFn
	gateFn = func(_ context.Context, _ *App, _, _ string, strict bool) error {
		if strict {
			return errors.New("gate mismatch")
		}
		return nil
	}
	t.Cleanup(func() { gateFn = prev })
}

// TestUpdateRollbackOnGateFailRecovers: a clean step-10 gate failure (ctx live) auto-
// rolls-back IN-PROCESS to the just-taken backup under a fresh ctx — reaping the migrate
// one-off, reverting .env to the pre-update tag, and clearing the breadcrumb — and
// returns a plain "rolled back" error (NOT a rollbackFailedError).
func TestUpdateRollbackOnGateFailRecovers(t *testing.T) {
	cfg := setupUpdateEnv(t)
	f := update21Fake(t)
	strictDiscriminatingGate(t)
	app, _, _ := engineApp(cfg, f, "")
	err := runUpdate(context.Background(), app, updateOpts{Version: "v2.0.0", Yes: true})
	// (a) non-nil, "rolled back", and NOT a rollbackFailedError.
	if err == nil || !strings.Contains(err.Error(), "rolled back") {
		t.Fatalf("want a \"rolled back\" error; got %v", err)
	}
	var rbf rollbackFailedError
	if errors.As(err, &rbf) {
		t.Fatalf("a recovered rollback must NOT be a rollbackFailedError; got %v", err)
	}
	// (b) the migrate one-off was force-removed.
	if !hasCall(f.Calls, joinHas("rm -f mathion_migrate_")) {
		t.Fatalf("the migrate one-off must be force-removed; calls=%v", f.Calls)
	}
	// (c) the rollback ran in-process (the named restore db worker appears).
	if !hasCall(f.Calls, joinHas("mathion_restore_db_")) {
		t.Fatalf("the auto-rollback must run the in-process restore; calls=%v", f.Calls)
	}
	// (d) the breadcrumb is gone (cleared after the rewind).
	if _, present, _ := varlib.ReadJournal(); present {
		t.Fatal("a recovered rollback must clear the breadcrumb")
	}
	// (e) .env was reverted to the pre-update tag (the rollback undid step-8's re-pin).
	env, rerr := config.ReadEnvFile(cfg)
	if rerr != nil {
		t.Fatal(rerr)
	}
	if env["MATHION_VERSION"] != "v0.1.1" {
		t.Fatalf("rollback must revert .env to v0.1.1; got %q", env["MATHION_VERSION"])
	}
	// (f) the migrate ran with EXACTLY the deliberate sanitized-env override, exactly once
	// (the cmd-level sanitized-env guard; the rollback's assets load adds its OWN
	// MATHION_VERSION=v0.1.1 env, which must not be miscounted).
	count := 0
	for _, ec := range f.EnvCalls {
		if reflect.DeepEqual(ec, []string{"MATHION_VERSION=v2.0.0"}) {
			count++
		}
	}
	if count != 1 {
		t.Fatalf("want exactly one migrate Env call [MATHION_VERSION=v2.0.0]; got %d in %v", count, f.EnvCalls)
	}
}

// TestUpdateRollbackRunsDetachedFromLateCancel: the in-process rollback runs under a
// FRESH context.WithoutCancel, so a signal that cancels the parent MID-rollback (after
// updateFailure's ctx.Err() refuse gate has already passed) must NOT abort the rewind.
// Simulated by cancelling the parent on the rollback's DB load (StreamIn
// mathion_restore_db_): the LATER assets load (StreamInEnv mathion_restore_assets_) must
// still snapshot a LIVE ctx (Err==nil) — proof the rollback is detached — and the rollback
// completes (breadcrumb cleared). With the raw ctx that later call would snapshot Canceled.
func TestUpdateRollbackRunsDetachedFromLateCancel(t *testing.T) {
	cfg := setupUpdateEnv(t)
	f := update21Fake(t)
	strictDiscriminatingGate(t) // update's strict gate fails → enter the auto-rollback
	ctx, cancel := context.WithCancel(context.Background())
	f.StreamInFunc = func(_ io.Reader, args []string) error {
		if strings.Contains(strings.Join(args, " "), "mathion_restore_db_") {
			cancel() // a signal arrives mid-rollback, AFTER the ctx.Err() refuse gate
		}
		return nil
	}
	app, _, _ := engineApp(cfg, f, "")
	err := runUpdate(ctx, app, updateOpts{Version: "v2.0.0", Yes: true})
	if err == nil || !strings.Contains(err.Error(), "rolled back") {
		t.Fatalf("the detached rollback must still recover; got %v", err)
	}
	ai := idxOfCall(f.Calls, joinHas("mathion_restore_assets_"))
	if ai < 0 {
		t.Fatalf("the rollback's assets load must run; calls=%v", f.Calls)
	}
	if f.CtxSnaps[ai].Err != nil {
		t.Fatalf("the rollback must run on the WithoutCancel-detached ctx: assets load snapshotted Err=%v after a mid-rollback parent cancel", f.CtxSnaps[ai].Err)
	}
	if _, present, _ := varlib.ReadJournal(); present {
		t.Fatal("the detached rollback must complete and clear the breadcrumb")
	}
}

// TestUpdateRollbackNoRollbackLeavesState: with --no-rollback a step-7 migrate failure
// leaves the deployment as-is — no auto-rollback, breadcrumb retained, the manual-
// recovery hint returned — but the migrate one-off is still reaped.
func TestUpdateRollbackNoRollbackLeavesState(t *testing.T) {
	cfg := setupUpdateEnv(t)
	f := update21Fake(t)
	f.RunFunc = func(args []string) error {
		if strings.Contains(strings.Join(args, " "), "alembic upgrade head") {
			return errors.New("migrate boom")
		}
		return nil
	}
	app, _, _ := engineApp(cfg, f, "")
	err := runUpdate(context.Background(), app, updateOpts{Version: "v2.0.0", Yes: true, NoRollback: true})
	if err == nil || !strings.Contains(err.Error(), "--no-rollback is set") || !strings.Contains(err.Error(), "mathion restore -- ") {
		t.Fatalf("want a --no-rollback leave-as-is error with the restore hint; got %v", err)
	}
	if hasCall(f.Calls, joinHas("mathion_restore_db_")) {
		t.Fatalf("--no-rollback must NOT auto-rollback; calls=%v", f.Calls)
	}
	if _, present, _ := varlib.ReadJournal(); !present {
		t.Fatal("--no-rollback must leave the breadcrumb in place")
	}
	if !hasCall(f.Calls, joinHas("rm -f mathion_migrate_")) {
		t.Fatalf("the migrate one-off must still be reaped; calls=%v", f.Calls)
	}
}

// TestUpdateRollbackAlsoFailsExit3: the update fails (gate) AND the auto-rollback's DB
// load ALSO fails → a rollbackFailedError (exit 3) whose message names the UNKNOWN
// state, with the breadcrumb LEFT IN PLACE (the deployment is unrecovered).
func TestUpdateRollbackAlsoFailsExit3(t *testing.T) {
	cfg := setupUpdateEnv(t)
	f := update21Fake(t)
	strictDiscriminatingGate(t)
	f.StreamInFunc = func(io.Reader, []string) error { return errors.New("restore db boom") }
	app, _, _ := engineApp(cfg, f, "")
	err := runUpdate(context.Background(), app, updateOpts{Version: "v2.0.0", Yes: true})
	var rbf rollbackFailedError
	if !errors.As(err, &rbf) {
		t.Fatalf("a failed rollback must return a rollbackFailedError; got %v", err)
	}
	if !strings.Contains(err.Error(), "UNKNOWN state") {
		t.Fatalf("want the UNKNOWN-state message; got %v", err)
	}
	if _, present, _ := varlib.ReadJournal(); !present {
		t.Fatal("an unrecovered rollback must leave the breadcrumb in place")
	}
}

// TestUpdateSignalRefusesOnInterrupt: a cancelled ctx (the state after the first signal
// cancelled it) makes the failure handler REFUSE — reap the migrate one-off, then leave
// the breadcrumb + failed state and return the manual-recovery hint, with NO auto-
// rollback. (The FakeRunner ignores ctx, so steps 5-6b still run; the handler's
// ctx.Err()!=nil branch is the unit under test.)
func TestUpdateSignalRefusesOnInterrupt(t *testing.T) {
	cfg := setupUpdateEnv(t)
	f := update21Fake(t)
	f.RunFunc = func(args []string) error {
		if strings.Contains(strings.Join(args, " "), "alembic upgrade head") {
			return errors.New("migrate boom")
		}
		return nil
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	app, _, _ := engineApp(cfg, f, "")
	err := runUpdate(ctx, app, updateOpts{Version: "v2.0.0", Yes: true})
	if err == nil || !strings.Contains(err.Error(), "interrupted") || !strings.Contains(err.Error(), "mathion restore -- ") {
		t.Fatalf("want an interrupted refusal with the restore hint; got %v", err)
	}
	if hasCall(f.Calls, joinHas("mathion_restore_db_")) {
		t.Fatalf("an interrupt must NOT auto-rollback; calls=%v", f.Calls)
	}
	if _, present, _ := varlib.ReadJournal(); !present {
		t.Fatal("an interrupt must leave the breadcrumb in place")
	}
	if !hasCall(f.Calls, joinHas("rm -f mathion_migrate_")) {
		t.Fatalf("the migrate one-off must be reaped on interrupt; calls=%v", f.Calls)
	}
}

// TestUpdateFailureShellQuotesRecoveryHint: the operator-facing recovery hint in both
// the interrupted (ctx cancelled) and --no-rollback branches must SHELL-QUOTE the
// backup path via varlib.RecoveryCommand, so a MATHION_VARLIB_DIR override whose path
// contains a space stays ONE argument instead of splitting the suggested `mathion
// restore` command right when the deployment is partway through a migration.
func TestUpdateFailureShellQuotesRecoveryHint(t *testing.T) {
	backup := "/var/lib/mathion state/backups/mathion-backup-2026.tar.gz"
	want := varlib.RecoveryCommand(backup) // mathion restore -- '/var/lib/mathion state/…'
	// A quoted form is what we assert; a raw interpolation would emit the path unquoted.
	if !strings.Contains(want, "'") {
		t.Fatalf("precondition: RecoveryCommand should shell-quote a spaced path; got %q", want)
	}
	m := updateFailMeta{oldTag: "v0.1.1", target: "v2.0.0", backupPath: backup, migrateWorker: "mathion_migrate_test"}

	t.Run("interrupted", func(t *testing.T) {
		f := &compose.FakeRunner{}
		app, _, _ := engineApp(t.TempDir(), f, "")
		ctx, cancel := context.WithCancel(context.Background())
		cancel() // ctx.Err() != nil → the interrupted (refuse) branch
		err := updateFailure(ctx, app, updateOpts{}, m, errors.New("boom"))
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Fatalf("interrupted hint must contain the shell-quoted %q; got %v", want, err)
		}
	})

	t.Run("no-rollback", func(t *testing.T) {
		f := &compose.FakeRunner{}
		app, _, _ := engineApp(t.TempDir(), f, "")
		err := updateFailure(context.Background(), app, updateOpts{NoRollback: true}, m, errors.New("boom"))
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Fatalf("--no-rollback hint must contain the shell-quoted %q; got %v", want, err)
		}
	})
}

// TestUpdateCmdRefusesOnIncompleteInstall: the command-level completeness gate in
// newUpdateCmd refuses on a Schema-2 marker with complete:false — BEFORE any pull/up.
// Every other update test drives runUpdate directly, below this gate, so this is its
// only coverage. The "did not finish" substring assertion proves the refusal came from
// requireInstallComplete's incomplete-marker branch (not a later /version-probe failure
// that would ALSO error without pulling); it would trip if the gate wiring were removed.
func TestUpdateCmdRefusesOnIncompleteInstall(t *testing.T) {
	cfg := setupUpdateEnv(t) // full .env + a fresh MATHION_VARLIB_DIR
	asRoot(t)
	if err := config.WriteState(cfg, config.State{Schema: 2, AdminEmail: "a@b.edu", Complete: false}); err != nil {
		t.Fatal(err)
	}
	f := &compose.FakeRunner{}
	app, _, _ := engineApp(cfg, f, "")
	c := newUpdateCmd(app)
	c.SetContext(context.Background())
	err := c.RunE(c, nil)
	if err == nil {
		t.Fatal("update must refuse on an incomplete install")
	}
	if !strings.Contains(err.Error(), "did not finish") {
		t.Fatalf("refusal must come from the completeness gate (contain %q), not a later failure; got %v", "did not finish", err)
	}
	if hasCall(f.Calls, isPull) || hasCall(f.Calls, joinHas("up -d")) {
		t.Fatalf("update must not pull/up on refusal; calls=%v", f.Calls)
	}
}

// TestUpdateCmdRejectsLoosePermEnvBeforeAnyDocker: the real `mathion update` command
// path must refuse a group/world-accessible .env BEFORE EnsureBackupsDir/Lock/SweepWorkers
// — the perm gate now sits at the command entry, so ZERO runner calls are issued.
func TestUpdateCmdRejectsLoosePermEnvBeforeAnyDocker(t *testing.T) {
	cfg := setupUpdateEnv(t)
	asRoot(t)
	if err := os.Chmod(cfg+"/.env", 0o644); err != nil {
		t.Fatal(err)
	}
	f := &compose.FakeRunner{}
	app, _, _ := engineApp(cfg, f, "")
	c := newUpdateCmd(app)
	c.SetContext(context.Background())
	err := c.RunE(c, nil)
	if err == nil || !strings.Contains(err.Error(), "group/world-accessible") {
		t.Fatalf("the command must refuse a loose-perm .env; got %v", err)
	}
	if len(f.Calls) != 0 {
		t.Fatalf("the perm gate must precede EnsureBackupsDir/Lock/SweepWorkers — zero runner calls; got %v", f.Calls)
	}
}

// --- Task 4: applyAndGate mini-transaction + restorePrevCompose + runningAppImageID ---

// failsApplyUp matches ONLY the whole-project apply `up` (up -d --wait --pull never,
// no trailing `app`, no --wait-timeout) — NOT the app-only recreate (`… app`) nor the
// restore (`… --wait-timeout 120 …`). a.compose records the FULL argv, so match the join.
func failsApplyUp(args []string) bool {
	return joinHas("up -d --wait --pull never")(args) &&
		!containsArg(args, "app") &&
		!containsArg(args, "--wait-timeout")
}

func TestApplyAndGateSuccessClearsMarkerAfterGate(t *testing.T) {
	cfg := setupRestoreEnv(t)
	if err := os.WriteFile(composePath(&App{CfgDir: cfg}), []byte("old\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	f := &compose.FakeRunner{}
	app, _, _ := engineApp(cfg, f, "")
	stubGate(t, nil)
	restored, err := app.applyAndGate(context.Background(), []byte("old\n"), "sha256:R", "v9.9.9")
	if err != nil || restored {
		t.Fatalf("success → (false, nil); got (%v, %v)", restored, err)
	}
	if present, _ := varlib.MarkerPresent(); present {
		t.Fatal("marker must be cleared after a passing gate")
	}
}

func TestApplyAndGateApplyFailRestoresAndRetainsMarker(t *testing.T) {
	cfg := setupRestoreEnv(t)
	prev := []byte("PREVIOUS-COMPOSE-BYTES\n")
	if err := os.WriteFile(composePath(&App{CfgDir: cfg}), prev, 0o644); err != nil {
		t.Fatal(err)
	}
	f := &compose.FakeRunner{RunFunc: func(args []string) error {
		if failsApplyUp(args) {
			return errors.New("apply up failed")
		}
		return nil
	}}
	app, _, _ := engineApp(cfg, f, "")
	stubGate(t, nil) // gate would pass; the apply `up` fails first
	restored, err := app.applyAndGate(context.Background(), prev, "sha256:R", "v9.9.9")
	if err == nil || !restored {
		t.Fatalf("apply-fail + restore-ok → (true, err); got (%v, %v)", restored, err)
	}
	if got, _ := os.ReadFile(composePath(app)); string(got) != string(prev) {
		t.Fatalf("restore must rewrite prev bytes (applyStack first wrote the embed); got %q", got)
	}
	if present, _ := varlib.MarkerPresent(); !present {
		t.Fatal("marker must be RETAINED on failure")
	}
}

func TestApplyAndGateGateFailRestoresBounded(t *testing.T) {
	cfg := setupRestoreEnv(t)
	prev := []byte("PREV\n")
	if err := os.WriteFile(composePath(&App{CfgDir: cfg}), prev, 0o644); err != nil {
		t.Fatal(err)
	}
	f := &compose.FakeRunner{} // every up succeeds
	app, _, _ := engineApp(cfg, f, "")
	stubGate(t, errors.New("gate: moved tag"))
	restored, err := app.applyAndGate(context.Background(), prev, "sha256:R", "v9.9.9")
	if err == nil || !restored {
		t.Fatalf("gate-fail + restore-ok → (true, err); got (%v, %v)", restored, err)
	}
	if got, _ := os.ReadFile(composePath(app)); string(got) != string(prev) {
		t.Fatalf("restore must rewrite prev bytes; got %q", got)
	}
	// spec §7 test 4: the restore `up` is time-bounded (--wait-timeout 120).
	if !hasCall(f.Calls, joinHas("up -d --wait --wait-timeout 120 --pull never")) {
		t.Fatalf("restore up must carry --wait-timeout 120; calls=%v", f.Calls)
	}
	if present, _ := varlib.MarkerPresent(); !present {
		t.Fatal("marker retained on failure")
	}
}

func TestApplyAndGateRestoreAlsoFails(t *testing.T) {
	cfg := setupRestoreEnv(t)
	if err := os.WriteFile(composePath(&App{CfgDir: cfg}), []byte("PREV\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	f := &compose.FakeRunner{RunFunc: func(args []string) error {
		if hasBareArg([][]string{args}, "up") {
			return errors.New("every up fails") // both apply and restore up fail
		}
		return nil
	}}
	app, _, _ := engineApp(cfg, f, "")
	stubGate(t, nil)
	restored, err := app.applyAndGate(context.Background(), []byte("PREV\n"), "sha256:R", "v9.9.9")
	if err == nil || restored {
		t.Fatalf("apply-fail + restore-fail → (false, err); got (%v, %v)", restored, err)
	}
	if present, _ := varlib.MarkerPresent(); !present {
		t.Fatal("marker retained")
	}
}

func TestApplyAndGateWriteMarkerFailIsIntact(t *testing.T) {
	cfg := setupRestoreEnv(t)
	f := &compose.FakeRunner{}
	app, _, _ := engineApp(cfg, f, "")
	prev := writeMarkerFn
	writeMarkerFn = func() error { return errors.New("marker fsync failed") }
	t.Cleanup(func() { writeMarkerFn = prev })
	restored, err := app.applyAndGate(context.Background(), []byte("PREV\n"), "sha256:R", "v9.9.9")
	if err == nil || !restored { // nothing was applied → prior state intact
		t.Fatalf("marker-write fail → (true, err); got (%v, %v)", restored, err)
	}
	if hasBareArg(f.Calls, "up") {
		t.Fatalf("a marker-write failure must touch no container; calls=%v", f.Calls)
	}
}

func TestRunningAppImageIDResolvesContainer(t *testing.T) {
	cfg := setupRestoreEnv(t)
	f := &compose.FakeRunner{OutputFunc: func(args []string) (string, error) {
		if joinHas("ps -q app")(args) {
			return "cid123\n", nil
		}
		if joinHas("inspect cid123 --format {{.Image}}")(args) {
			return "sha256:RUN\n", nil
		}
		return "", nil
	}}
	app, _, _ := engineApp(cfg, f, "")
	id, err := runningAppImageID(context.Background(), app)
	if err != nil || id != "sha256:RUN" {
		t.Fatalf("want sha256:RUN, nil; got %q, %v", id, err)
	}
}

func TestRunningAppImageIDErrorsNoContainer(t *testing.T) {
	cfg := setupRestoreEnv(t)
	f := &compose.FakeRunner{OutputFunc: func([]string) (string, error) { return "", nil }} // ps -q app → ""
	app, _, _ := engineApp(cfg, f, "")
	if _, err := runningAppImageID(context.Background(), app); err == nil {
		t.Fatal("an empty `ps -q app` must error, not fall back to the tag")
	}
}

func TestRestorePrevComposeEmptyPrevGuard(t *testing.T) {
	cfg := setupRestoreEnv(t)
	f := &compose.FakeRunner{}
	app, _, _ := engineApp(cfg, f, "")
	if restorePrevCompose(context.Background(), app, nil) {
		t.Fatal("empty prev must not claim a restore")
	}
	if hasBareArg(f.Calls, "up") {
		t.Fatalf("empty prev must issue no up; calls=%v", f.Calls)
	}
}

// --- Task 6: update preamble (perm gate, drift signal, deferred reminder) ---

func TestUpdateRejectsLoosePermEnv(t *testing.T) {
	cfg := setupUpdateEnv(t)
	if err := os.Chmod(cfg+"/.env", 0o644); err != nil {
		t.Fatal(err)
	}
	f := &compose.FakeRunner{}
	app, _, _ := engineApp(cfg, f, "")
	err := runUpdate(context.Background(), app, updateOpts{Version: "v9.9.9", Yes: true})
	if err == nil || !strings.Contains(err.Error(), "group/world-accessible") {
		t.Fatalf("want loose-perm rejection; got %v", err)
	}
	if len(f.Calls) != 0 {
		t.Fatalf("perm gate must precede any docker call; got %v", f.Calls)
	}
}

func TestUpdateNoReconcileDriftPrintsReminderEvenWhenComposeAbsent(t *testing.T) {
	cfg := setupRestoreEnv(t) // NOTE: no compose file → composeDiffers via read error
	useGateServer(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"version":"v0.1.1"}`))
	})
	f := &compose.FakeRunner{}
	app, out, _ := engineApp(cfg, f, "")
	if err := runUpdate(context.Background(), app, updateOpts{Version: "v0.1.1", Yes: true, NoReconcile: true}); err != nil {
		t.Fatalf("same-tag --no-reconcile → nil; got %v", err)
	}
	// spec §7 test 7: assert the EXACT reminder line (with newline), not just a substring.
	wantLine := "note: this release's stack definition was NOT applied (--no-reconcile); apply it later with: sudo mathion reconcile\n"
	if !strings.Contains(out.String(), wantLine) {
		t.Fatalf("want the exact deferred-apply reminder line; got %q", out.String())
	}
	if hasBareArg(f.Calls, "up") {
		t.Fatalf("--no-reconcile must NOT apply; got %v", f.Calls)
	}
}

// sameTagApplyFake: same-tag runs skip backup/migrate/recreate, so the only Output
// probes are runningAppImageID's (ps -q app → cid, inspect <cid> → running id) and
// appRunning's (ps -q app → non-empty). One OutputFunc serves both.
func sameTagApplyFake(runFn func([]string) error) *compose.FakeRunner {
	return &compose.FakeRunner{
		OutputFunc: func(args []string) (string, error) {
			if joinHas("ps -q app")(args) {
				return "cid123\n", nil
			}
			if joinHas("inspect cid123 --format {{.Image}}")(args) {
				return "sha256:R\n", nil
			}
			return "", nil
		},
		RunFunc: runFn,
	}
}

func TestUpdateSameTagDriftAppliesAndGates(t *testing.T) {
	cfg := setupUpdateEnv(t)
	if err := os.WriteFile(composePath(&App{CfgDir: cfg}), []byte("DRIFTED\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	f := sameTagApplyFake(nil)
	app, out, _ := engineApp(cfg, f, "")
	prev := gateFn
	gateFn = func(_ context.Context, _ *App, id, _ string, strict bool) error {
		if id != "sha256:R" || !strict {
			t.Fatalf("gate must use the captured running id, strict; got id=%s strict=%v", id, strict)
		}
		return nil
	}
	t.Cleanup(func() { gateFn = prev })
	if err := runUpdate(context.Background(), app, updateOpts{Version: "v0.1.1", Yes: true}); err != nil {
		t.Fatalf("same-tag apply success → nil; got %v", err)
	}
	if hasCall(f.Calls, isPull) {
		t.Fatalf("same-tag must not pull the target image; got %v", f.Calls)
	}
	if !hasCall(f.Calls, failsApplyUp) { // the whole-project apply up ran
		t.Fatalf("expected the whole-project apply up; got %v", f.Calls)
	}
	if !strings.Contains(out.String(), "applied this CLI's stack definition") {
		t.Fatalf("got %q", out.String())
	}
	if got, _ := os.ReadFile(composePath(app)); !bytes.Equal(got, compose.ComposeYAML) {
		t.Fatalf("on-disk compose must now equal the embed; differs")
	}
	if present, _ := varlib.MarkerPresent(); present {
		t.Fatal("marker must be cleared on success")
	}
}

func TestUpdateSameTagGateFailRestoresExit1(t *testing.T) {
	cfg := setupUpdateEnv(t)
	// Drift FIRST, then capture prev == the drifted on-disk bytes runUpdate will read.
	if err := os.WriteFile(composePath(&App{CfgDir: cfg}), []byte("DRIFTED\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	prev, _ := os.ReadFile(composePath(&App{CfgDir: cfg}))
	f := sameTagApplyFake(nil) // apply up succeeds; the GATE fails
	app, _, _ := engineApp(cfg, f, "")
	prevGate := gateFn
	gateFn = func(context.Context, *App, string, string, bool) error { return errors.New("gate: moved tag") }
	t.Cleanup(func() { gateFn = prevGate })
	err := runUpdate(context.Background(), app, updateOpts{Version: "v0.1.1", Yes: true})
	if err == nil {
		t.Fatal("gate failure must error")
	}
	if exitCode(err) != 1 {
		t.Fatalf("same-tag failure is exit 1 (nothing committed); got %d", exitCode(err))
	}
	var cpe committedPendingError
	if errors.As(err, &cpe) {
		t.Fatal("same-tag failure must NOT be a committedPendingError")
	}
	if got, _ := os.ReadFile(composePath(app)); string(got) != string(prev) {
		t.Fatalf("previous compose must be restored; got %q want %q", got, prev)
	}
	if present, _ := varlib.MarkerPresent(); !present {
		t.Fatal("marker retained on failure")
	}
}

func TestUpdateSameTagDriftAppNotRunningRefuses(t *testing.T) {
	cfg := setupUpdateEnv(t)
	if err := os.WriteFile(composePath(&App{CfgDir: cfg}), []byte("DRIFTED\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	f := &compose.FakeRunner{} // ps -q app → "" → not running
	app, _, _ := engineApp(cfg, f, "")
	err := runUpdate(context.Background(), app, updateOpts{Version: "v0.1.1", Yes: true})
	if err == nil || !strings.Contains(err.Error(), "not running") {
		t.Fatalf("a drifted same-tag with the stack down must refuse; got %v", err)
	}
	if hasBareArg(f.Calls, "up") {
		t.Fatalf("a refusal must apply nothing; got %v", f.Calls)
	}
}

func TestUpdateSameTagNoDriftUnchanged(t *testing.T) {
	cfg := setupUpdateEnv(t) // compose == embed → no drift
	useGateServer(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"version":"v0.1.1"}`))
	})
	f := &compose.FakeRunner{}
	app, out, _ := engineApp(cfg, f, "")
	if err := runUpdate(context.Background(), app, updateOpts{Version: "v0.1.1", Yes: true}); err != nil {
		t.Fatalf("no-drift same-tag → nil; got %v", err)
	}
	if !strings.Contains(out.String(), "already at v0.1.1") {
		t.Fatalf("want the unchanged same-tag message; got %q", out.String())
	}
	if hasBareArg(f.Calls, "up") {
		t.Fatalf("no-drift same-tag must apply nothing; got %v", f.Calls)
	}
}

func TestUpdateSameTagStaleMarkerConfirmWording(t *testing.T) {
	cfg := setupUpdateEnv(t)                     // compose == embed
	if err := varlib.WriteMarker(); err != nil { // marker-only drift
		t.Fatal(err)
	}
	f := sameTagApplyFake(nil)
	app, out, _ := engineApp(cfg, f, "n\n") // decline the confirm to inspect its wording
	err := runUpdate(context.Background(), app, updateOpts{Version: "v0.1.1"})
	if err == nil {
		t.Fatal("declined confirm must abort")
	}
	// marker-only (compose matches): the prompt must NOT claim the stack definition changed.
	if strings.Contains(out.String(), "this release updates the stack definition") {
		t.Fatalf("marker-only drift must use the re-apply wording; got %q", out.String())
	}
	if !strings.Contains(out.String(), "did not finish") {
		t.Fatalf("want the stale-marker re-apply prompt; got %q", out.String())
	}
}

// --- Task 8: real-upgrade post-commit apply (exit-2 committedPending, restore net) ---

func TestUpdateRealUpgradeDriftAppliesWholeProjectAfterGate(t *testing.T) {
	cfg := setupUpdateEnv(t)
	if err := os.WriteFile(composePath(&App{CfgDir: cfg}), []byte("DRIFTED\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	f := update21Fake(t)
	captureGate(t, nil) // both the step-10 commit gate and the re-assert gate pass
	app, out, _ := engineApp(cfg, f, "")
	if err := runUpdate(context.Background(), app, updateOpts{Version: "v2.0.0", Yes: true}); err != nil {
		t.Fatalf("real-upgrade + drift apply → nil; got %v", err)
	}
	if !strings.Contains(out.String(), "updated v0.1.1 → v2.0.0") || !strings.Contains(out.String(), "applied this release's stack definition") {
		t.Fatalf("want the committed-and-applied line; got %q", out.String())
	}
	// the whole-project apply up ran AFTER the app-only recreate.
	ri := idxOfCall(f.Calls, joinHas("up -d --wait --pull never app")) // step-9 recreate
	ai := idxOfCall(f.Calls, failsApplyUp)                             // whole-project apply
	if ri < 0 || ai < 0 || !(ri < ai) {
		t.Fatalf("recreate (idx %d) must precede the whole-project apply (idx %d); calls=%v", ri, ai, f.Calls)
	}
	if got, _ := os.ReadFile(composePath(app)); !bytes.Equal(got, compose.ComposeYAML) {
		t.Fatalf("on-disk compose must equal the embed after a successful apply")
	}
	if _, present, _ := varlib.ReadJournal(); present {
		t.Fatal("the journal must be cleared (commit happened before the apply)")
	}
}

func TestUpdateRealUpgradeNoDriftNoSecondUp(t *testing.T) {
	cfg := setupUpdateEnv(t) // compose == embed
	f := update21Fake(t)
	captureGate(t, nil)
	app, out, _ := engineApp(cfg, f, "")
	if err := runUpdate(context.Background(), app, updateOpts{Version: "v2.0.0", Yes: true}); err != nil {
		t.Fatalf("no-drift real-upgrade → nil; got %v", err)
	}
	if hasCall(f.Calls, failsApplyUp) { // only the step-9 recreate up; NO whole-project apply
		t.Fatalf("no-drift must not run the whole-project apply up; calls=%v", f.Calls)
	}
	if strings.Contains(out.String(), "applied this release's stack definition") {
		t.Fatalf("no-drift must not claim an apply; got %q", out.String())
	}
	if !strings.Contains(out.String(), "updated v0.1.1 → v2.0.0 (backup: ") {
		t.Fatalf("want the plain commit line; got %q", out.String())
	}
}

func TestUpdateRealUpgradeApplyUpFailIsolatedExit2(t *testing.T) {
	cfg := setupUpdateEnv(t)
	if err := os.WriteFile(composePath(&App{CfgDir: cfg}), []byte("DRIFTED\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	prev, _ := os.ReadFile(composePath(&App{CfgDir: cfg})) // prev == the drifted on-disk bytes
	f := update21Fake(t)
	f.RunFunc = func(args []string) error {
		if failsApplyUp(args) { // fail ONLY the post-commit whole-project apply up
			return errors.New("apply up failed")
		}
		return nil
	}
	captureGate(t, nil) // step-10 commit gate passes → the DB commit happens
	app, _, _ := engineApp(cfg, f, "")
	err := runUpdate(context.Background(), app, updateOpts{Version: "v2.0.0", Yes: true})
	if exitCode(err) != 2 {
		t.Fatalf("post-commit apply failure → exit 2; got %d (%v)", exitCode(err), err)
	}
	// ISOLATION: no rollback / restore-engine call — the DB commit stands.
	if hasCall(f.Calls, joinHas("mathion_restore_db_")) || hasCall(f.Calls, joinHas("mathion_restore_assets_")) {
		t.Fatalf("a post-commit apply failure must NOT roll back the DB; calls=%v", f.Calls)
	}
	if got, _ := os.ReadFile(composePath(app)); string(got) != string(prev) {
		t.Fatalf("previous compose must be restored; got %q want %q", got, prev)
	}
	if present, _ := varlib.MarkerPresent(); !present {
		t.Fatal("marker retained")
	}
	if _, present, _ := varlib.ReadJournal(); present {
		t.Fatal("journal must be absent (cleared pre-apply at commit)")
	}
}

func TestUpdateRealUpgradePostApplyGateFailExit2(t *testing.T) {
	cfg := setupUpdateEnv(t)
	if err := os.WriteFile(composePath(&App{CfgDir: cfg}), []byte("DRIFTED\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	prev, _ := os.ReadFile(composePath(&App{CfgDir: cfg}))
	f := update21Fake(t) // all ups (incl. the whole-project apply) succeed
	// gate: PASS the step-10 commit (1st call), FAIL the post-apply re-assert (2nd call).
	var n int32
	prevGate := gateFn
	gateFn = func(context.Context, *App, string, string, bool) error {
		if atomic.AddInt32(&n, 1) == 1 {
			return nil
		}
		return errors.New("post-apply gate: moved tag")
	}
	t.Cleanup(func() { gateFn = prevGate })
	app, _, _ := engineApp(cfg, f, "")
	err := runUpdate(context.Background(), app, updateOpts{Version: "v2.0.0", Yes: true})
	if exitCode(err) != 2 {
		t.Fatalf("post-apply gate failure → exit 2; got %d (%v)", exitCode(err), err)
	}
	if got, _ := os.ReadFile(composePath(app)); string(got) != string(prev) {
		t.Fatalf("previous compose must be restored on a gate failure; got %q", got)
	}
	if hasCall(f.Calls, joinHas("mathion_restore_db_")) {
		t.Fatalf("no DB rollback on a post-commit gate failure; calls=%v", f.Calls)
	}
	if present, _ := varlib.MarkerPresent(); !present {
		t.Fatal("marker retained")
	}
}

func TestUpdateRealUpgradeApplyAndRestoreBothFailExit2(t *testing.T) {
	cfg := setupUpdateEnv(t)
	if err := os.WriteFile(composePath(&App{CfgDir: cfg}), []byte("DRIFTED\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	f := update21Fake(t)
	f.RunFunc = func(args []string) error {
		// Fail the whole-project apply up AND the bounded restore up (both post-commit),
		// but NOT the step-9 recreate. All three carry "up -d --wait"; the recreate is the
		// only one with a trailing `app` token, so exclude it. The restore's --wait-timeout
		// 120 breaks the contiguous "up -d --wait --pull never", so match the shorter prefix.
		if joinHas("up -d --wait")(args) && !containsArg(args, "app") {
			return errors.New("up boom")
		}
		return nil
	}
	captureGate(t, nil)
	app, _, _ := engineApp(cfg, f, "")
	err := runUpdate(context.Background(), app, updateOpts{Version: "v2.0.0", Yes: true})
	if exitCode(err) != 2 {
		t.Fatalf("commit done, apply+restore both failed → still exit 2; got %d (%v)", exitCode(err), err)
	}
	if !strings.Contains(err.Error(), "runtime may be degraded") {
		t.Fatalf("want the degraded-runtime message; got %v", err)
	}
	if hasCall(f.Calls, joinHas("mathion_restore_db_")) {
		t.Fatalf("no DB rollback; calls=%v", f.Calls)
	}
	if _, present, _ := varlib.ReadJournal(); present {
		t.Fatal("journal cleared at commit")
	}
}

func TestUpdateRealUpgradeNoReconcileDefersWithReminder(t *testing.T) {
	cfg := setupUpdateEnv(t)
	if err := os.WriteFile(composePath(&App{CfgDir: cfg}), []byte("DRIFTED\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	f := update21Fake(t)
	captureGate(t, nil)
	app, out, _ := engineApp(cfg, f, "")
	if err := runUpdate(context.Background(), app, updateOpts{Version: "v2.0.0", Yes: true, NoReconcile: true}); err != nil {
		t.Fatalf("--no-reconcile real-upgrade → nil; got %v", err)
	}
	if hasCall(f.Calls, failsApplyUp) {
		t.Fatalf("--no-reconcile must NOT run the whole-project apply up; calls=%v", f.Calls)
	}
	if !strings.Contains(out.String(), "was NOT applied (--no-reconcile)") {
		t.Fatalf("want the deferred-apply reminder; got %q", out.String())
	}
}

// --- pruning old backups after a successful update ---

// seedOldBackups writes n backups older than any this run makes, oldest first.
func seedOldBackups(t *testing.T, n int) []string {
	t.Helper()
	var out []string
	for i := 1; i <= n; i++ {
		name := fmt.Sprintf("mathion-backup-2020010%dT000000Z-v0.0.%d.tar.gz", i, i)
		if err := os.WriteFile(filepath.Join(varlib.BackupsDir(), name), []byte("old"), 0o600); err != nil {
			t.Fatal(err)
		}
		out = append(out, name)
	}
	return out
}

func backupExists(name string) bool {
	_, err := os.Stat(filepath.Join(varlib.BackupsDir(), name))
	return err == nil
}

func TestUpdateSuccessPrunesOldBackups(t *testing.T) {
	cfg := setupUpdateEnv(t)
	old := seedOldBackups(t, 4)
	f := update21Fake(t)
	captureGate(t, nil)
	app, out, _ := engineApp(cfg, f, "")
	if err := runUpdate(context.Background(), app, updateOpts{Version: "v2.0.0", Yes: true}); err != nil {
		t.Fatalf("update: %v", err)
	}
	o := out.String()
	if !strings.Contains(o, "removed 2 old backups, kept the newest 3:\n  removed "+old[1]+"\n  removed "+old[0]+"\n") {
		t.Fatalf("want the prune lines; got %q", o)
	}
	if strings.Contains(o, "prune old backups manually") {
		t.Fatalf("the manual-prune hint must be gone; got %q", o)
	}
	if backupExists(old[0]) || backupExists(old[1]) || !backupExists(old[2]) || !backupExists(old[3]) {
		t.Fatal("the two oldest go, the next two stay")
	}
	latest, err := os.ReadDir(varlib.BackupsDir())
	if err != nil {
		t.Fatal(err)
	}
	fresh := 0
	for _, e := range latest {
		if strings.HasPrefix(e.Name(), "mathion-backup-") && !strings.HasPrefix(e.Name(), "mathion-backup-2020") {
			fresh++
		}
	}
	if fresh != 1 {
		t.Fatalf("this run's own backup must remain; folder=%v", latest)
	}
}

func TestUpdateKeepsFutureDatedBackups(t *testing.T) {
	cfg := setupUpdateEnv(t)
	old := seedOldBackups(t, 4)
	future := "mathion-backup-20991231T000000Z-v0.0.9.tar.gz"
	if err := os.WriteFile(filepath.Join(varlib.BackupsDir(), future), []byte("ahead"), 0o600); err != nil {
		t.Fatal(err)
	}
	f := update21Fake(t)
	captureGate(t, nil)
	app, out, _ := engineApp(cfg, f, "")
	if err := runUpdate(context.Background(), app, updateOpts{Version: "v2.0.0", Yes: true}); err != nil {
		t.Fatalf("update: %v", err)
	}
	o := out.String()
	if !strings.Contains(o, "removed 2 old backups, kept the newest 3:\n  removed "+old[1]+"\n  removed "+old[0]+"\n") {
		t.Fatalf("the future-dated backup must not take a newest-3 slot; got %q", o)
	}
	if !strings.Contains(o, "kept 1 backup dated more than an hour later than this server's clock; it is not removed while that lasts, so check the clock and delete it if you do not need it:\n  kept "+future+"\n") {
		t.Fatalf("want the future-dated note; got %q", o)
	}
	if !backupExists(future) || !backupExists(old[2]) || !backupExists(old[3]) {
		t.Fatal("the future-dated backup and the two newer old ones stay")
	}
}

func TestUpdateListsFutureDatedWhenNothingIsRemoved(t *testing.T) {
	cfg := setupUpdateEnv(t)
	future := "mathion-backup-20991231T000000Z-v0.0.9.tar.gz"
	earlier := "mathion-backup-20990101T000000Z-v0.0.8.tar.gz"
	for _, name := range []string{future, earlier} {
		if err := os.WriteFile(filepath.Join(varlib.BackupsDir(), name), []byte("ahead"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	f := update21Fake(t)
	captureGate(t, nil)
	app, out, _ := engineApp(cfg, f, "")
	if err := runUpdate(context.Background(), app, updateOpts{Version: "v2.0.0", Yes: true}); err != nil {
		t.Fatalf("update: %v", err)
	}
	o := out.String()
	want := "kept 2 backups dated more than an hour later than this server's clock; they are not removed while that lasts, so check the clock and delete any you do not need:\n  kept " + future + "\n  kept " + earlier + "\n"
	if strings.Contains(o, "  removed ") || !strings.Contains(o, want) || !backupExists(future) || !backupExists(earlier) {
		t.Fatalf("nothing removed, both future-dated backups listed newest first and kept; got %q", o)
	}
}

func TestUpdateSuccessNothingToPrune(t *testing.T) {
	cfg := setupUpdateEnv(t)
	f := update21Fake(t)
	captureGate(t, nil)
	app, out, _ := engineApp(cfg, f, "")
	if err := runUpdate(context.Background(), app, updateOpts{Version: "v2.0.0", Yes: true}); err != nil {
		t.Fatalf("update: %v", err)
	}
	o := out.String()
	if strings.Contains(o, "kept the newest") || strings.Contains(o, "  removed ") || strings.Contains(o, "prune old backups manually") {
		t.Fatalf("nothing to prune must print nothing extra; got %q", o)
	}
	if !strings.Contains(o, "updated v0.1.1 → v2.0.0 (backup: ") {
		t.Fatalf("want the success line; got %q", o)
	}
}

func TestUpdateFailureDoesNotPrune(t *testing.T) {
	cfg := setupUpdateEnv(t)
	old := seedOldBackups(t, 4)
	f := update21Fake(t)
	strictDiscriminatingGate(t)
	app, _, _ := engineApp(cfg, f, "")
	if err := runUpdate(context.Background(), app, updateOpts{Version: "v2.0.0", Yes: true}); err == nil {
		t.Fatal("a failed gate must fail the update")
	}
	for _, n := range old {
		if !backupExists(n) {
			t.Fatalf("a failed update must not prune; %s is gone", n)
		}
	}
}

func TestUpdateCommittedPendingDoesNotPrune(t *testing.T) {
	cfg := setupUpdateEnv(t)
	if err := os.WriteFile(composePath(&App{CfgDir: cfg}), []byte("DRIFTED\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	old := seedOldBackups(t, 4)
	f := update21Fake(t)
	f.RunFunc = func(args []string) error {
		if failsApplyUp(args) {
			return errors.New("apply up failed")
		}
		return nil
	}
	captureGate(t, nil)
	app, out, errb := engineApp(cfg, f, "")
	if err := runUpdate(context.Background(), app, updateOpts{Version: "v2.0.0", Yes: true}); exitCode(err) != 2 {
		t.Fatalf("want exit 2; got %v", err)
	}
	for _, n := range old {
		if !backupExists(n) {
			t.Fatalf("an exit-2 update must not prune; %s is gone", n)
		}
	}
	if strings.Contains(out.String(), "kept the newest") || strings.Contains(errb.String(), "could not remove") {
		t.Fatalf("no prune output on exit 2; out=%q err=%q", out.String(), errb.String())
	}
}

func TestUpdateNoRollbackDoesNotPrune(t *testing.T) {
	cfg := setupUpdateEnv(t)
	old := seedOldBackups(t, 4)
	f := update21Fake(t)
	f.RunFunc = func(args []string) error {
		if strings.Contains(strings.Join(args, " "), "alembic upgrade head") {
			return errors.New("migrate boom")
		}
		return nil
	}
	app, _, _ := engineApp(cfg, f, "")
	if err := runUpdate(context.Background(), app, updateOpts{Version: "v2.0.0", Yes: true, NoRollback: true}); err == nil {
		t.Fatal("a failed migrate must fail the update")
	}
	for _, n := range old {
		if !backupExists(n) {
			t.Fatalf("a --no-rollback failure must not prune; %s is gone", n)
		}
	}
}

func TestUpdateKeepsOwnBackupBehindFutureDatedOnes(t *testing.T) {
	cfg := setupUpdateEnv(t)
	for i := 1; i <= 3; i++ {
		name := fmt.Sprintf("mathion-backup-2099010%dT000000Z-v9.9.%d.tar.gz", i, i)
		if err := os.WriteFile(filepath.Join(varlib.BackupsDir(), name), []byte("future"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	f := update21Fake(t)
	captureGate(t, nil)
	app, out, _ := engineApp(cfg, f, "")
	if err := runUpdate(context.Background(), app, updateOpts{Version: "v2.0.0", Yes: true}); err != nil {
		t.Fatalf("update: %v", err)
	}
	m := regexp.MustCompile(`\(backup: ([^)]+)\)`).FindStringSubmatch(out.String())
	if m == nil {
		t.Fatalf("no backup path in %q", out.String())
	}
	if _, err := os.Stat(m[1]); err != nil {
		t.Fatalf("this run's backup must survive future-dated ones: %v", err)
	}
}

const pruneNote = "After a successful update only the newest 3 backups are kept; older ones are removed."

func TestUpdatePromptSaysOnlyTheNewestThreeAreKept(t *testing.T) {
	cfg := setupUpdateEnv(t)
	f := update21Fake(t)
	captureGate(t, nil)
	app, out, _ := engineApp(cfg, f, "n\n")
	if err := runUpdate(context.Background(), app, updateOpts{Version: "v2.0.0"}); err == nil || err.Error() != "update cancelled" {
		t.Fatalf("want update cancelled, got %v", err)
	}
	o := out.String()
	if i, j := strings.Index(o, pruneNote), strings.Index(o, "Continue? [y/N]"); i < 0 || j < 0 || i > j {
		t.Fatalf("the backup note must come before the question; got %q", o)
	}
}

func TestUpdateWithYesStillSaysOnlyTheNewestThreeAreKept(t *testing.T) {
	cfg := setupUpdateEnv(t)
	f := update21Fake(t)
	captureGate(t, nil)
	app, out, _ := engineApp(cfg, f, "")
	if err := runUpdate(context.Background(), app, updateOpts{Version: "v2.0.0", Yes: true}); err != nil {
		t.Fatalf("update: %v", err)
	}
	if o := out.String(); strings.Count(o, pruneNote) != 1 || strings.Index(o, pruneNote) > strings.Index(o, "updated v0.1.1") {
		t.Fatalf("--yes must print the backup note once, before the update; got %q", o)
	}
}

func TestUpdateSaysWhenItKeepsItsOwnBackupBeyondThree(t *testing.T) {
	cfg := setupUpdateEnv(t)
	old := "mathion-backup-20200101T000000Z-v0.0.1.tar.gz"
	names := []string{old}
	for i, m := range []int{20, 30, 40} { // ahead of this update's backup, within archive.FutureMargin
		ts := time.Now().UTC().Add(time.Duration(m) * time.Minute).Format("20060102T150405Z")
		names = append(names, fmt.Sprintf("mathion-backup-%s-v9.9.%d.tar.gz", ts, i+1))
	}
	for _, name := range names {
		if err := os.WriteFile(filepath.Join(varlib.BackupsDir(), name), []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	f := update21Fake(t)
	captureGate(t, nil)
	app, out, _ := engineApp(cfg, f, "")
	if err := runUpdate(context.Background(), app, updateOpts{Version: "v2.0.0", Yes: true}); err != nil {
		t.Fatalf("update: %v", err)
	}
	if o := out.String(); !strings.Contains(o, "removed 1 old backup, kept the newest 3 and this update's backup:\n  removed "+old+"\n") {
		t.Fatalf("summary must count this update's backup; got %q", o)
	}
}

func TestPruneAfterUpdateSkipsWhileJournalPresent(t *testing.T) {
	cfg := setupUpdateEnv(t)
	old := seedOldBackups(t, 5)
	if err := varlib.WriteJournal(varlib.Journal{Schema: 1, Kind: "update", TargetTag: "v2.0.0", BackupPath: filepath.Join(varlib.BackupsDir(), old[0])}); err != nil {
		t.Fatal(err)
	}
	app, out, errb := engineApp(cfg, &compose.FakeRunner{}, "")
	app.pruneAfterUpdate(context.Background(), filepath.Join(varlib.BackupsDir(), old[4]))
	for _, n := range old {
		if !backupExists(n) {
			t.Fatalf("a present breadcrumb must stop pruning; %s is gone (out=%q)", n, out.String())
		}
	}
	if !strings.Contains(errb.String(), "old backups were not removed: a recovery breadcrumb is present\n") {
		t.Fatalf("want the skip warning; got %q", errb.String())
	}
}

func TestUpdateApplyBranchPrunesOldBackups(t *testing.T) {
	cfg := setupUpdateEnv(t)
	if err := os.WriteFile(composePath(&App{CfgDir: cfg}), []byte("DRIFTED\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	old := seedOldBackups(t, 3)
	f := update21Fake(t)
	captureGate(t, nil)
	app, out, _ := engineApp(cfg, f, "")
	if err := runUpdate(context.Background(), app, updateOpts{Version: "v2.0.0", Yes: true}); err != nil {
		t.Fatalf("update: %v", err)
	}
	o := out.String()
	if !strings.Contains(o, "applied this release's stack definition") || strings.Contains(o, "prune old backups manually") {
		t.Fatalf("want the applied line without the manual hint; got %q", o)
	}
	if !strings.Contains(o, "removed 1 old backup, kept the newest 3:\n  removed "+old[0]+"\n") || backupExists(old[0]) {
		t.Fatalf("want the oldest removed; got %q", o)
	}
}

func TestUpdateInterruptedAfterGateDoesNotPrune(t *testing.T) {
	cfg := setupUpdateEnv(t)
	old := seedOldBackups(t, 4)
	f := update21Fake(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	prev := gateFn
	gateFn = func(context.Context, *App, string, string, bool) error {
		cancel() // the admin's Ctrl-C lands just after the health check passes
		return nil
	}
	t.Cleanup(func() { gateFn = prev })
	app, _, errb := engineApp(cfg, f, "")
	_ = runUpdate(ctx, app, updateOpts{Version: "v2.0.0", Yes: true})
	for _, n := range old {
		if !backupExists(n) {
			t.Fatalf("an interrupt must stop pruning; %s is gone", n)
		}
	}
	if !strings.Contains(errb.String(), "old backups were not removed: the command was asked to stop\n") {
		t.Fatalf("want the interrupt note; got %q", errb.String())
	}
}

func TestUpdateNoRollbackSuccessStillPrunes(t *testing.T) {
	cfg := setupUpdateEnv(t)
	old := seedOldBackups(t, 4)
	f := update21Fake(t)
	captureGate(t, nil)
	app, out, _ := engineApp(cfg, f, "")
	if err := runUpdate(context.Background(), app, updateOpts{Version: "v2.0.0", Yes: true, NoRollback: true}); err != nil {
		t.Fatalf("update: %v", err)
	}
	if backupExists(old[0]) || backupExists(old[1]) || !strings.Contains(out.String(), "removed 2 old backups") {
		t.Fatalf("a successful --no-rollback update prunes like any other; got %q", out.String())
	}
}
