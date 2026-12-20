// The site's time zone. With none saved, the browser's own zone starts chosen
// and can be saved as it is; a zone the server does not know chooses nothing.
import { PanelForm } from './formBase.svelte';

const browserTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

export class TimeZoneForm extends PanelForm<string> {
  readonly zones: string[] = [];
  /** The zone chosen when the form opened. */
  readonly initial: string = '';
  value = $state('');

  /** The person picked another zone. */
  readonly changed = $derived(this.value !== this.initial);
  /** The chosen zone differs from the saved one, picked or not. */
  readonly savable = $derived(this.value !== '' && this.value !== this.saved);

  constructor(saved: string, zones: string[], browserZone = browserTimeZone()) {
    super(saved);
    const first = saved === '' ? browserZone : saved;
    this.zones = zones;
    this.initial = zones.includes(first) ? first : '';
    this.value = this.initial;
  }

  body(): { time_zone: string } {
    return { time_zone: this.value };
  }
}
