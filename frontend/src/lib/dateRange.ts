const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Two ISO dates in short words: "1 Sep – 20 Dec 2025". */
export function dateRange(from: string, to: string): string {
  const day = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]}`;
  const year = (iso: string) => iso.slice(0, 4);
  const end = `${day(to)} ${year(to)}`;
  if (from === to) return end;
  return `${day(from)}${year(from) === year(to) ? '' : ` ${year(from)}`} – ${end}`;
}
