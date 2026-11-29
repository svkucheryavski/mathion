package archive

import (
	"context"
	"os"
	"path/filepath"
)

// PruneFailure is one backup that could not be removed.
type PruneFailure struct {
	Name string
	Err  error
}

// PruneBackups removes all but the keep newest backups in dir, never a protect path.
// removed holds base names, newest first; err means dir could not be listed or ctx ended.
func PruneBackups(ctx context.Context, dir string, keep int, protect ...string) (removed []string, failed []PruneFailure, err error) {
	cands, err := listBackups(dir)
	if err != nil {
		return nil, nil, err
	}
	kept := map[string]bool{}
	for _, p := range protect {
		kept[filepath.Clean(p)] = true
	}
	for i, c := range cands {
		path := filepath.Join(dir, c.name)
		if i < keep || kept[path] {
			continue
		}
		if ctx.Err() != nil {
			return removed, failed, ctx.Err()
		}
		if rmErr := os.Remove(path); rmErr != nil {
			failed = append(failed, PruneFailure{Name: c.name, Err: rmErr})
			continue
		}
		removed = append(removed, c.name)
	}
	return removed, failed, nil
}
