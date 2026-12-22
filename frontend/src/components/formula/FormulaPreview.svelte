<script lang="ts">
  import { namesIn, parseFormula } from '../../lib/formula/calc';
  import { mathFor, previewMessage } from '../../lib/formula/mathml';
  import { isBlank } from '../../lib/formula/problem';
  import { chemFor } from '../../lib/formula/chem';

  interface Props {
    text: string;
    kind: 'math' | 'chem';
    names: string[];
    caseSensitive: boolean;
    /** Off for a stored answer: its variables may have changed since it was typed. */
    checkNames?: boolean;
    errorId: string;
  }

  let { text, kind, names, caseSensitive, checkNames = true, errorId }: Props = $props();

  const drawn = $derived.by((): { el: MathMLElement | null; message: string | null } => {
    if (isBlank(text)) return { el: null, message: null };
    if (kind === 'chem') {
      const c = chemFor(text);
      return { el: c.el, message: c.hint };
    }
    const known = checkNames ? names : (namesIn(text, caseSensitive) ?? names);
    const parsed = parseFormula(text, known, caseSensitive);
    return parsed.ok ? { el: mathFor(parsed.node), message: null } : { el: null, message: previewMessage(text, parsed) };
  });

  function show(el: MathMLElement) {
    return (box: HTMLElement) => {
      box.replaceChildren(el);
    };
  }
</script>

{#if drawn.el}
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div class="formula-box" tabindex="0" {@attach show(drawn.el)}></div>
{/if}
{#if drawn.message}
  <p class="formula-message" id={errorId}>{drawn.message}</p>
{/if}

<style>
  .formula-box {
    margin-top: var(--space-1);
    padding: var(--space-1) var(--space-2);
    overflow-x: auto;
    overflow-y: hidden;
    max-width: 100%;
    font-size: 1.15em;
  }

  .formula-message {
    margin: var(--space-1) 0 0;
    font-size: 13px;
    color: var(--muted);
  }
</style>
