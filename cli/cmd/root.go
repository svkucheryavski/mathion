package cmd

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"

	"github.com/spf13/cobra"
	"github.com/svkucheryavski/mathion/cli/internal/compose"
	"github.com/svkucheryavski/mathion/cli/internal/config"
	"github.com/svkucheryavski/mathion/cli/internal/dockersetup"
	"github.com/svkucheryavski/mathion/cli/internal/prompt"
)

type App struct {
	CfgDir     string
	Project    string
	Runner     compose.Runner
	Out        io.Writer
	Err        io.Writer
	In         io.Reader
	tlsEnabled bool // read fail-safe at startup; toggled by tls enable/disable

	// Install-time seams, set in Execute.
	Prompt        *prompt.Prompter
	DockerCmd     dockersetup.Cmd
	DockerDaemon  func() string
	ReadOSRelease func() (dockersetup.OS, error)
	InstallDocker func(ctx context.Context, o dockersetup.OS, arch string, composeOnly bool) error
}

// buildVersion / buildDefaultImage are overridden by main via SetBuildInfo,
// which in turn receives goreleaser ldflags at release time.
var buildVersion, buildDefaultImage = "dev", "v0.1.1"

// osExit is the process-exit seam Execute's error mapping and the update signal
// handler's second-signal hard-exit call; a var so tests can drive them without
// terminating the test process.
var osExit = os.Exit

func SetBuildInfo(v, img string) { buildVersion, buildDefaultImage = v, img }

func (a *App) composeArgs(sub ...string) []string {
	base := []string{
		"compose", "-p", a.Project,
		"-f", a.CfgDir + "/docker-compose.yml",
		"--env-file", a.CfgDir + "/.env",
	}
	if a.tlsProfileWanted(sub) {
		base = append(base, "--profile", "tls")
	}
	return append(base, sub...)
}

// tlsProfileWanted decides whether `--profile tls` is added, keyed on the subcommand
// sub[0] — the three-way split (spec §4.3):
//   - containment / inspection (down/stop/rm/ps/logs): ALWAYS, so `mathion stop`/
//     `uninstall`/`tls disable` reach a running proxy; harmless no-op when the on-disk
//     compose declares no tls profile (verified: rc=0 on Compose v5.1.2).
//   - start (up/start/create/run): ONLY when TLS is enabled, so the proxy is never
//     started on a non-TLS deployment.
//   - everything else (pull/exec/config/…) and an empty sub: NEVER — install's
//     whole-project `compose pull` must not fetch the proxy images (would fail in
//     air-gapped registries); TLS resume/restore pull the proxy images explicitly.
func (a *App) tlsProfileWanted(sub []string) bool {
	if len(sub) == 0 {
		return false
	}
	switch sub[0] {
	case "down", "stop", "rm", "ps", "logs":
		return true
	case "up", "start", "create", "run":
		return a.tlsEnabled
	default:
		return false
	}
}

// tlsEnabledFromEnv reports whether bundled TLS is active for this deployment. It
// FAILS CLOSED: an unreadable, incomplete, or internally inconsistent .env — including
// one that smuggled a Compose interpolation payload into a TLS value — reads as
// DISABLED, so no start-path command ever activates --profile tls over a .env that
// Compose would expand a secret from. (enable/disable only ever write validated state;
// this guards a hand-edited, partially-written, or restored .env on every start.)
func tlsEnabledFromEnv(cfgDir string) bool {
	m, err := config.ReadEnvFile(cfgDir)
	if err != nil {
		return false
	}
	if strings.TrimSpace(m["MATHION_TLS_DOMAIN"]) == "" {
		return false
	}
	return config.ValidateEnvComplete(m) == nil
}

func (a *App) compose(ctx context.Context, sub ...string) error {
	return a.Runner.Run(ctx, a.composeArgs(sub...)...)
}

// composeQuiet runs a compose step silently; on failure it shows Docker's output.
func (a *App) composeQuiet(ctx context.Context, sub ...string) error {
	var out bytes.Buffer
	return a.quietStep(ctx, &out, &out, sub)
}

// composeNotes is composeQuiet but lets the step's stdout through (migration notices).
func (a *App) composeNotes(ctx context.Context, sub ...string) error {
	var none bytes.Buffer
	return a.quietStep(ctx, a.Out, &none, sub)
}

func (a *App) quietStep(ctx context.Context, stdout io.Writer, held *bytes.Buffer, sub []string) error {
	err := a.Runner.Stream(ctx, stdout, a.composeArgs(sub...)...)
	if err == nil {
		return nil
	}
	var ee *compose.ExitError
	if !errors.As(err, &ee) {
		return err
	}
	_, _ = a.Err.Write(held.Bytes())
	_, _ = a.Err.Write(ee.Stderr)
	if ctx.Err() != nil {
		return ctx.Err()
	}
	return fmt.Errorf("exit code %d", ee.Code)
}

// lastErrLine gives a compose failure's last stderr line, or the error itself.
func lastErrLine(err error) string {
	var ee *compose.ExitError
	if errors.As(err, &ee) {
		lines := strings.Split(strings.TrimSpace(string(ee.Stderr)), "\n")
		if l := strings.TrimSpace(lines[len(lines)-1]); l != "" {
			return l
		}
		return fmt.Sprintf("exit code %d", ee.Code)
	}
	return err.Error()
}

func resolveCfgDir() string {
	if v := os.Getenv("MATHION_CONFIG_DIR"); v != "" {
		return v
	}
	return "/etc/mathion"
}

func resolveProject() string {
	if v := os.Getenv("MATHION_PROJECT_OVERRIDE"); v != "" {
		return v
	}
	return "mathion_prod"
}

// driftHookExcluded reports whether the compose-drift pre-run notice must be SUPPRESSED
// for the executing command c (spec §4.1): commands that re-materialize the embedded
// compose and report their own next-step (reconcile/update/install), teardown (uninstall),
// self-update (owns its post-swap line), and machine/first-contact surfaces (licenses, version
// --short, the completion machinery by ancestry, help, __complete). --help and
// non-runnable parents short-circuit to flag.ErrHelp BEFORE the pre-run, so they need no
// entry here.
func driftHookExcluded(c *cobra.Command) bool {
	for p := c; p != nil; p = p.Parent() {
		if p.Name() == "completion" {
			return true
		}
	}
	switch c.Name() {
	case "__complete", "help", "reconcile", "update", "install", "uninstall", "self-update", "licenses":
		return true
	case "version":
		short, _ := c.Flags().GetBool("short") // flags are parsed before the pre-run runs
		return short
	}
	return false
}

func newRootCmd(app *App) *cobra.Command {
	root := &cobra.Command{
		Use:           "mathion",
		Short:         "Self-host and manage a Mathion deployment",
		SilenceUsage:  true,
		SilenceErrors: true,
	}
	// Route the precise compose-drift notice to stderr before every non-excluded
	// management command (spec §4.1). Read-only: it prints or stays silent, then returns
	// nil — never a non-nil error, never a Docker/compose action. maybeWarnComposeDrift is
	// FIFO-safe + byte-bounded (Task 1), so this does no unbounded read.
	root.PersistentPreRunE = func(c *cobra.Command, _ []string) error {
		if !driftHookExcluded(c) {
			maybeWarnComposeDrift(app.Err, app.CfgDir)
		}
		return nil
	}
	root.AddCommand(
		newInstallCmd(app), newStartCmd(app), newStopCmd(app), newStatusCmd(app),
		newLogsCmd(app), newPinCmd(app), newSuperuserCmd(app), newVersionCmd(app),
		newUninstallCmd(app), newBackupCmd(app), newRestoreCmd(app), newUpdateCmd(app),
		newSelfUpdateCmd(app), newTLSCmd(app), newReconcileCmd(app), newBrandingCmd(app),
		newLicensesCmd(app), newPanelCmd(app),
	)
	return root
}

func Execute() {
	app := &App{
		CfgDir:  resolveCfgDir(),
		Project: resolveProject(),
		Runner:  compose.ExecRunner{},
		Out:     os.Stdout, Err: os.Stderr, In: os.Stdin,
	}
	app.tlsEnabled = tlsEnabledFromEnv(app.CfgDir)
	app.Prompt = prompt.New(app.In, app.Err, prompt.StdinIsTerminal(os.Stdin)) // questions stay visible when stdout goes to a file
	app.DockerDaemon = dockerDaemon
	app.DockerCmd = dockersetup.ExecCmd{}
	app.ReadOSRelease = readOSRelease
	app.InstallDocker = func(ctx context.Context, o dockersetup.OS, arch string, composeOnly bool) error {
		return dockerSteps(arch, app.Out, composeOnly).Install(ctx, o)
	}
	if err := newRootCmd(app).ExecuteContext(context.Background()); err != nil {
		app.Err.Write([]byte("error: " + err.Error() + "\n"))
		osExit(exitCode(err))
	}
}

// dockerSteps installs Docker and Compose, or only Compose next to the admin's own Docker packages.
func dockerSteps(arch string, out io.Writer, composeOnly bool) dockersetup.Steps {
	s := dockersetup.NewSteps(arch, out)
	if composeOnly {
		s.Packages = []string{"docker-compose-plugin"}
	}
	return s
}
