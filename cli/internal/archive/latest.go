// Package archive assembles and selects mathion backup archives.
package archive

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"time"
)

// backupNameRe matches a backup filename and captures the 16-char timestamp token.
var backupNameRe = regexp.MustCompile(`^mathion-backup-(\d{8}T\d{6}Z)-.+\.tar\.gz$`)

// tailRe captures a trailing `-<digits>` before .tar.gz: a collision counter or the end of the version.
var tailRe = regexp.MustCompile(`^(.+)-(\d+)\.tar\.gz$`)

// tsLayout is the UTC layout of the captured timestamp token (trailing Z literal).
const tsLayout = "20060102T150405Z"

type candidate struct {
	ts    time.Time
	n     int // collision counter; 1 when the name has none
	mtime time.Time
	name  string
}

// SelectLatest returns the path of the newest mathion backup in dir. Among the
// regular files (directories and symlinks are ignored) named
// mathion-backup-<YYYYMMDDTHHMMSSZ>-<version>.tar.gz, the newest timestamp token
// wins; a same-second tie is broken by the collision counter (highest; a trailing
// -<digits> counts only when another backup shares the name without it), then by
// file mtime (newest), then by filename (deterministic). It errors when dir cannot be read or holds no backup.
func SelectLatest(dir string) (string, error) {
	cands, err := listBackups(dir)
	if err != nil {
		return "", err
	}
	if len(cands) == 0 {
		return "", fmt.Errorf("no backups matching mathion-backup-*.tar.gz in %s", dir)
	}
	return filepath.Join(dir, cands[0].name), nil
}

// listBackups returns dir's regular backup files, newest first (SelectLatest's order).
func listBackups(dir string) ([]candidate, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}

	var cands []candidate
	for _, e := range entries {
		m := backupNameRe.FindStringSubmatch(e.Name())
		if m == nil {
			continue
		}
		info, err := e.Info()
		if err != nil || !info.Mode().IsRegular() {
			continue // vanished between readdir and stat, or not a regular file
		}
		ts, err := time.Parse(tsLayout, m[1])
		if err != nil {
			continue // regex already constrains the shape; defensive
		}
		cands = append(cands, candidate{ts: ts, n: 1, mtime: info.ModTime(), name: e.Name()})
	}
	setCounters(cands)

	sort.Slice(cands, func(i, j int) bool {
		a, b := cands[i], cands[j]
		if !a.ts.Equal(b.ts) {
			return a.ts.After(b.ts)
		}
		if a.n != b.n {
			return a.n > b.n
		}
		if !a.mtime.Equal(b.mtime) {
			return a.mtime.After(b.mtime)
		}
		return a.name > b.name
	})
	return cands, nil
}

// setCounters sets n from a trailing -<digits> only when it is a real collision
// counter: the name without it is also a backup, or another backup shares that stem.
// A version tag such as beta-10 has neither, so its 10 is not a counter.
func setCounters(cands []candidate) {
	names := make(map[string]bool, len(cands))
	stems := make(map[string]int, len(cands))
	for _, c := range cands {
		names[c.name] = true
		if m := tailRe.FindStringSubmatch(c.name); m != nil {
			stems[m[1]]++
		}
	}
	for i, c := range cands {
		m := tailRe.FindStringSubmatch(c.name)
		if m == nil || (!names[m[1]+".tar.gz"] && stems[m[1]] < 2) {
			continue
		}
		if v, err := strconv.Atoi(m[2]); err == nil {
			cands[i].n = v
		}
	}
}
