// The unfinished drafts an import window lists: each shows once its status says it is not built.
import { SvelteMap } from 'svelte/reactivity';
import type { Version } from '../types';
import { draftIsBuilt } from './run';

export class UnfinishedDrafts {
  #built = new SvelteMap<number, boolean>();
  #asked = new Set<number>();
  #gone = false;
  #candidates: () => Version[];
  readonly list = $derived.by(() => this.#candidates().filter((v) => this.#built.get(v.id) === false));

  /** Create during component init; `candidates` is read reactively, so a reloaded page list is asked about too. */
  constructor(candidates: () => Version[]) {
    this.#candidates = candidates;
    $effect(() => {
      for (const v of candidates()) {
        if (this.#asked.has(v.id)) continue;
        this.#asked.add(v.id);
        void draftIsBuilt(v.id).then((built) => { if (!this.#gone) this.#built.set(v.id, built); });
      }
    });
    $effect(() => () => { this.#gone = true; });
  }
}
