package cmd

import (
	"context"
	"fmt"
	"regexp"
	"strings"

	"github.com/svkucheryavski/mathion/cli/internal/config"
)

// externalProxyGuide is the guide section for running your own HTTPS proxy.
const externalProxyGuide = "https://github.com/svkucheryavski/mathion/blob/main/docs/self-hosting.md#tls--reverse-proxy-external"

var (
	pinRe     = regexp.MustCompile(`PIN: (\d+)`)
	minutesRe = regexp.MustCompile(`It expires in (\d+) minutes`)
)

// plainArg is what a shell reads as one plain word.
var plainArg = regexp.MustCompile(`^[A-Za-z0-9@%+:,./_-]+$`)

// shellArg quotes s for a printed command the admin may paste into a shell.
func shellArg(s string) string {
	if plainArg.MatchString(s) {
		return s
	}
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

// pinLine is the printed command that gives a new PIN; `--` keeps an email starting with - from reading as a flag.
func pinLine(email string) string {
	if strings.HasPrefix(email, "-") {
		return "sudo mathion pin -- " + shellArg(email)
	}
	return "sudo mathion pin " + shellArg(email)
}

const panelLines = "  Then open the admin panel to set up email and your first course:\n      sudo mathion panel\n"

// printEnding tells the admin how to sign in, or what is left before the site can be reached.
func (a *App) printEnding(ctx context.Context, domain, email string, h httpsResult) {
	if !h.On {
		a.printOffEnding(email, h)
		return
	}
	a.printOnHeader(domain, email, h)
	out, err := a.Runner.Output(ctx, a.composeArgs("exec", "-T", "app", "python", "-m", "mathion.superuser", "pin", "--", email)...)
	pin, mins := pinRe.FindStringSubmatch(out), minutesRe.FindStringSubmatch(out)
	switch {
	case err != nil || strings.TrimSpace(out) == "":
		fmt.Fprintf(a.Out, "  Run %s to get a sign-in PIN.\n", pinLine(email))
	case pin != nil && mins != nil:
		fmt.Fprintf(a.Out, "  First PIN:     %s   (works for %s minutes)\n", pin[1], mins[1])
	default:
		fmt.Fprintf(a.Out, "  First PIN:     %s\n", strings.Join(strings.Fields(out), " "))
	}
	if h.Pending && err == nil && strings.TrimSpace(out) != "" {
		fmt.Fprintf(a.Out, "  If the PIN runs out before the site opens, run %s for a new one.\n", pinLine(email))
	}
	fmt.Fprint(a.Out, "\n"+panelLines)
}

// printRerunEnding is the ending of a re-run on a site that already has HTTPS: no new PIN.
func (a *App) printRerunEnding(domain, email string, h httpsResult) {
	a.printOnHeader(domain, email, h)
	fmt.Fprintf(a.Out, "  Run %s to get a sign-in PIN.\n\n%s", pinLine(email), panelLines)
}

func (a *App) printOnHeader(domain, email string, h httpsResult) {
	if h.Pending {
		fmt.Fprintf(a.Out, "\nMathion is installed. https://%s will work once the certificate arrives.\n\n", domain)
		fmt.Fprint(a.Out, "  If HTTPS does not start within a few minutes, check that your provider's firewall allows ports 80 and 443.\n\n")
	} else {
		fmt.Fprintf(a.Out, "\n✓ Mathion is running at https://%s\n\n", domain)
	}
	fmt.Fprintf(a.Out, "  Sign in with:  %s\n", email)
}

func (a *App) printOffEnding(email string, h httpsResult) {
	fmt.Fprintln(a.Out, "\nMathion is installed but cannot be reached until HTTPS is set up.")
	fmt.Fprintf(a.Out, "  HTTPS is not on: %s.\n\n", h.Reason)
	turnOn := "Turn it on with:"
	if h.PortBusy {
		turnOn = "Once the port is free, turn it on with:"
	}
	if h.NextCmd != "" {
		fmt.Fprintf(a.Out, "  %s\n      %s\n  Or run sudo mathion install again: it asks about HTTPS once more.\n  Or put your own HTTPS proxy in front, as the guide shows:\n      %s\n\n", turnOn, h.NextCmd, externalProxyGuide)
	} else {
		fmt.Fprintf(a.Out, "  Put your own HTTPS proxy in front, as the guide shows:\n      %s\n\n", externalProxyGuide)
	}
	fmt.Fprintf(a.Out, "  Then run:  %s\n  and open the admin panel to set up email and your first course:\n      sudo mathion panel\n", pinLine(email))
}

// rerunHTTPS finishes a re-run: the HTTPS step when it is off, then the matching ending.
func (a *App) rerunHTTPS(ctx context.Context, email string, o installOpts) error {
	m, err := config.ReadEnvFile(a.CfgDir)
	if err != nil {
		return err
	}
	domain := config.NormalizeSiteAddress(strings.TrimPrefix(strings.TrimPrefix(m["MATHION_BASE_URL"], "https://"), "http://"))
	if a.tlsEnabled {
		ok, err := a.waitForCertificate(ctx, domain, installRecheck)
		if err != nil {
			return err
		}
		a.printRerunEnding(domain, email, httpsResult{On: true, Pending: !ok})
		return nil
	}
	if probeDomainHTTPS(ctx, domain) { // HTTPS already served, e.g. by the admin's own proxy
		a.printRerunEnding(domain, email, httpsResult{On: true})
		return nil
	}
	h, err := a.httpsStep(ctx, domain, email, o)
	if err != nil {
		return err
	}
	a.printEnding(ctx, domain, email, h)
	return nil
}
