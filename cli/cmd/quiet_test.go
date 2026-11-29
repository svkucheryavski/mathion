package cmd

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/svkucheryavski/mathion/cli/internal/compose"
	"github.com/svkucheryavski/mathion/cli/internal/config"
)

// mirrorRun sends Stream calls to the test's current RunFunc, so quiet steps are recorded too.
func mirrorRun(f *compose.FakeRunner) *compose.FakeRunner {
	f.StreamFunc = func(_ io.Writer, a []string) error {
		if f.RunFunc != nil {
			return f.RunFunc(a)
		}
		return nil
	}
	return f
}

const migrationNotice = "one-admin-per-course: removed a@example.edu as admin of c1 (course_admins id=7)\n"

// noisyRunner writes Docker-style progress for every Stream call; a migration writes only its notice, as alembic does on stdout.
func noisyRunner(fail func(args []string) error) *compose.FakeRunner {
	return &compose.FakeRunner{
		StreamFunc: func(w io.Writer, args []string) error {
			if strings.Contains(strings.Join(args, " "), "alembic upgrade head") {
				_, _ = io.WriteString(w, migrationNotice)
			} else {
				_, _ = io.WriteString(w, "[+] Running 3/3\n INFO [alembic.runtime.migration] Context impl PostgresqlImpl.\n")
			}
			if fail != nil {
				return fail(args)
			}
			return nil
		},
	}
}

func quietApp(dir string, f *compose.FakeRunner) (*App, *bytes.Buffer, *bytes.Buffer) {
	out, errb := &bytes.Buffer{}, &bytes.Buffer{}
	return &App{CfgDir: dir, Project: "mathion_prod", Runner: f, Out: out, Err: errb}, out, errb
}

func TestComposeQuietSilentOnSuccess(t *testing.T) {
	app, out, errb := quietApp(t.TempDir(), noisyRunner(nil))
	if err := app.composeQuiet(context.Background(), "up", "-d", "--wait"); err != nil {
		t.Fatal(err)
	}
	if s := out.String() + errb.String(); strings.Contains(s, "[+]") || strings.Contains(s, "INFO [alembic") {
		t.Fatalf("a quiet step prints nothing on success; got %q", s)
	}
}

func TestComposeQuietShowsOutputOnFailure(t *testing.T) {
	f := noisyRunner(func([]string) error {
		return &compose.ExitError{Code: 1, Stderr: []byte("no space left on device\n")}
	})
	app, _, errb := quietApp(t.TempDir(), f)
	err := app.composeQuiet(context.Background(), "pull")
	if err == nil || err.Error() != "exit code 1" {
		t.Fatalf("want a short exit-code error; got %v", err)
	}
	if !strings.Contains(errb.String(), "no space left on device") || !strings.Contains(errb.String(), "[+] Running 3/3") {
		t.Fatalf("a failed step shows Docker's own output; got %q", errb.String())
	}
}

func TestComposeQuietPassesOtherErrors(t *testing.T) {
	boom := errors.New("spawn failed")
	app, _, _ := quietApp(t.TempDir(), noisyRunner(func([]string) error { return boom }))
	if err := app.composeQuiet(context.Background(), "pull"); !errors.Is(err, boom) {
		t.Fatalf("a non-exit error passes through; got %v", err)
	}
}

// noLoudCompose fails when a compose pull/up/exec went through Run.
func noLoudCompose(t *testing.T, runs [][]string) {
	t.Helper()
	for _, c := range runs {
		j := strings.Join(c, " ") + " "
		if strings.HasPrefix(j, "compose") && (strings.Contains(j, " up ") || strings.Contains(j, " exec ") || strings.Contains(j, " pull ")) {
			t.Fatalf("a loud compose call remains: %q", j)
		}
	}
}

func TestInstallResumeIsQuiet(t *testing.T) {
	dir := seedValidResume(t)
	var runs [][]string
	f := noisyRunner(nil)
	f.RunFunc = func(a []string) error { runs = append(runs, a); return nil }
	app, out, errb := quietApp(dir, f)
	if err := app.runInstall(context.Background(), installOpts{Domain: "ignored", AdminEmail: "x@x.edu"}); err != nil {
		t.Fatal(err)
	}
	noLoudCompose(t, runs)
	if s := out.String() + errb.String(); strings.Contains(s, "[+]") || strings.Contains(s, "INFO [alembic") {
		t.Fatalf("resume must hide Docker progress; got %q", s)
	}
	if !hasCall(f.Calls, joinHas("alembic upgrade head")) || !hasCall(f.Calls, joinHas("create-superuser")) {
		t.Fatalf("resume still migrates and creates the account; calls=%v", f.Calls)
	}
	if !strings.Contains(out.String(), migrationNotice) {
		t.Fatalf("a migration's notice must reach the admin; got %q", out.String())
	}
	if !strings.Contains(out.String(), "this can take a few minutes") || !strings.Contains(out.String(), "  Starting Mathion … ok\n") {
		t.Fatalf("a quiet resume still shows progress; got %q", out.String())
	}
}

func TestInstallFreshIsQuiet(t *testing.T) {
	dir := t.TempDir()
	var runs [][]string
	f := noisyRunner(nil)
	f.RunFunc = func(a []string) error { runs = append(runs, a); return nil }
	app, out, errb := quietApp(dir, f)
	if err := app.runInstallFresh(context.Background(), installOpts{
		Domain: "learn.example.edu", AdminEmail: "you@example.edu", Version: "v0.1.1",
	}); err != nil {
		t.Fatal(err)
	}
	noLoudCompose(t, runs)
	if s := out.String() + errb.String(); strings.Contains(s, "[+]") || strings.Contains(s, "INFO [alembic") {
		t.Fatalf("a fresh install must hide Docker progress; got %q", s)
	}
	if !strings.Contains(out.String(), migrationNotice) {
		t.Fatalf("a migration's notice must reach the admin; got %q", out.String())
	}
}

func tlsEnableWorld(t *testing.T, ready bool) (*App, *bytes.Buffer) {
	t.Helper()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, ".env"), []byte(config.RenderEnv(config.GenerateEnv("https://x.example.edu", "v0.1.1", "s", "p"))), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := config.WriteState(dir, config.State{Schema: 1, AdminEmail: "admin@example.edu"}); err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	f := noisyRunner(nil)
	app := &App{CfgDir: dir, Project: "mathion_prod", Runner: f, Out: &out, Err: &out}
	t.Cleanup(swapBindable(func(string) error { return nil }))
	t.Cleanup(swapLookup(func(string) ([]string, error) { return nil, errors.New("no such host") }))
	prevProbe, prevWait := probeDomainHTTPS, certWait
	probeDomainHTTPS = func(context.Context, string) bool { return ready }
	certWait = 0
	t.Cleanup(func() { probeDomainHTTPS, certWait = prevProbe, prevWait })
	return app, &out
}

func TestTLSEnableEndingCertificateArrived(t *testing.T) {
	app, out := tlsEnableWorld(t, true)
	if err := app.tlsEnable(context.Background(), tlsEnableOpts{Domain: "learn.example.edu", Email: "admin@example.edu"}); err != nil {
		t.Fatal(err)
	}
	o := out.String()
	for _, want := range []string{"  Turning on HTTPS … ok\n", "  Getting the certificate … ok\n", "  HTTPS is on: https://learn.example.edu\n"} {
		if !strings.Contains(o, want) {
			t.Fatalf("want %q; got %q", want, o)
		}
	}
	for _, bad := range []string{"this host", "`", "bundled TLS enabled", "[+]", "firewall"} {
		if strings.Contains(o, bad) {
			t.Fatalf("must not contain %q; got %q", bad, o)
		}
	}
}

func TestTLSEnableEndingCertificatePending(t *testing.T) {
	app, out := tlsEnableWorld(t, false)
	if err := app.tlsEnable(context.Background(), tlsEnableOpts{Domain: "learn.example.edu", Email: "admin@example.edu"}); err != nil {
		t.Fatal(err)
	}
	o := out.String()
	for _, want := range []string{
		"  The certificate is still on its way. Open https://learn.example.edu in a few minutes, or run the same command again to check.\n",
		"  If your provider has a firewall, it must allow ports 80 and 443.\n",
		"  HTTPS is turned on; https://learn.example.edu will work once the certificate arrives.\n",
	} {
		if !strings.Contains(o, want) {
			t.Fatalf("want %q; got %q", want, o)
		}
	}
	if strings.Contains(o, "HTTPS is on:") || strings.Contains(o, "tls status") {
		t.Fatalf("a pending certificate must not say HTTPS is on; got %q", o)
	}
}

func TestTLSEnableDNSWarningSaysServer(t *testing.T) {
	app, out := tlsEnableWorld(t, true)
	if err := app.tlsEnable(context.Background(), tlsEnableOpts{Domain: "learn.example.edu", Email: "admin@example.edu"}); err != nil {
		t.Fatal(err)
	}
	o := out.String()
	if !strings.Contains(o, "  Could not look up learn.example.edu (no such host). The certificate waits until the domain points at this server.\n") || strings.Contains(o, "this host") || strings.Contains(o, "warning: DNS lookup") {
		t.Fatalf("the DNS note follows install's style; got %q", o)
	}
}

func TestComposeQuietReturnsContextError(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	f := noisyRunner(func([]string) error { return &compose.ExitError{Code: -1} })
	app, _, errb := quietApp(t.TempDir(), f)
	if err := app.composeQuiet(ctx, "pull"); !errors.Is(err, context.Canceled) {
		t.Fatalf("a cancelled step reports the cancel, not exit code -1; got %v", err)
	}
	if !strings.Contains(errb.String(), "[+] Running 3/3") {
		t.Fatalf("a cancelled step still shows what Docker printed; got %q", errb.String())
	}
}

func TestInstallResumeWithHTTPSIsQuiet(t *testing.T) {
	var runs [][]string
	f := noisyRunner(nil)
	f.RunFunc = func(a []string) error { runs = append(runs, a); return nil }
	f.OutputFunc = func([]string) (string, error) { return "present\n", nil } // pgdata present
	app, out, errb := quietApp(seedValidResume(t), f)
	app.tlsEnabled = true
	if err := app.resume(context.Background(), config.State{Schema: 1, AdminEmail: "you@example.edu"}); err != nil {
		t.Fatal(err)
	}
	noLoudCompose(t, runs)
	if !hasCall(f.Calls, joinHas("pull --policy missing proxy proxy-init")) {
		t.Fatalf("the proxy pre-pull still runs; calls=%v", f.Calls)
	}
	if s := out.String() + errb.String(); strings.Contains(s, "[+]") {
		t.Fatalf("an HTTPS re-run must hide Docker progress; got %q", s)
	}
}

func TestTurnOnTLSFailureStartsOnItsOwnLine(t *testing.T) {
	app, out := tlsEnableWorld(t, true)
	app.Runner.(*compose.FakeRunner).StreamFunc = func(w io.Writer, args []string) error {
		_, _ = io.WriteString(w, "[+] Running 1/2\n")
		return &compose.ExitError{Code: 1, Stderr: []byte("port is already allocated\n")}
	}
	if err := app.turnOnTLS(context.Background(), "learn.example.edu", "admin@example.edu"); err == nil {
		t.Fatal("want the failure")
	}
	o := out.String()
	if !strings.Contains(o, "  Turning on HTTPS …\n[+] Running 1/2\n") || strings.Contains(o, " ok") {
		t.Fatalf("Docker's output must start on its own line; got %q", o)
	}
}

func TestProxyPrePullNoteIsOneLine(t *testing.T) {
	f := noisyRunner(nil)
	f.OutputFunc = func([]string) (string, error) { return "present\n", nil }
	f.StreamFunc = func(_ io.Writer, a []string) error {
		if strings.Contains(strings.Join(a, " "), "proxy-init") {
			return &compose.ExitError{Code: 1, Stderr: []byte(" proxy Pulling\n proxy-init Pulling\nerror: registry unreachable\n")}
		}
		return nil
	}
	app, _, errb := quietApp(seedValidResume(t), f)
	app.tlsEnabled = true
	if err := app.resume(context.Background(), config.State{Schema: 1, AdminEmail: "you@example.edu"}); err != nil {
		t.Fatal(err)
	}
	want := "note: could not pre-pull the bundled proxy images (error: registry unreachable); continuing with cached images\n"
	if errb.String() != want {
		t.Fatalf("want %q; got %q", want, errb.String())
	}
}

func TestComposeNotesShowsStderrOnFailure(t *testing.T) {
	f := &compose.FakeRunner{StreamFunc: func(w io.Writer, _ []string) error {
		_, _ = io.WriteString(w, migrationNotice)
		return &compose.ExitError{Code: 1, Stderr: []byte("INFO  [alembic] Running upgrade\nsqlalchemy.exc.ProgrammingError: boom\n")}
	}}
	app, out, errb := quietApp(t.TempDir(), f)
	if err := app.composeNotes(context.Background(), "exec", "-T", "app", "alembic", "upgrade", "head"); err == nil || err.Error() != "exit code 1" {
		t.Fatalf("want exit code 1; got %v", err)
	}
	if strings.Count(out.String()+errb.String(), migrationNotice) != 1 {
		t.Fatalf("the notice prints once; out=%q err=%q", out.String(), errb.String())
	}
	if !strings.Contains(errb.String(), "ProgrammingError: boom") {
		t.Fatalf("a failed migration shows its stderr; got %q", errb.String())
	}
}

func TestTLSEnableStoppedWhileWaitingIsNotSuccess(t *testing.T) {
	app, out := tlsEnableWorld(t, false)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	probeDomainHTTPS = func(context.Context, string) bool { cancel(); return false }
	certWait = time.Minute
	err := app.tlsEnable(ctx, tlsEnableOpts{Domain: "learn.example.edu", Email: "admin@example.edu"})
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("a Ctrl-C during the certificate wait must fail the command; got %v", err)
	}
	if strings.Contains(out.String(), "will work once the certificate arrives") {
		t.Fatalf("a stopped wait must not print the normal ending; got %q", out.String())
	}
}
