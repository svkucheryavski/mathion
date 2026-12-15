// Text rules shared by the editor and the student board.

/** Only spaces, control and invisible format characters (a zero-width space): the server refuses it as text. */
export function blankText(text: string): boolean {
  return /^[\s\p{Cc}\p{Cf}]*$/u.test(text);
}

/** Text to show: spaces, controls and zero-width characters dropped at both ends. */
export function shownText(text: string): string {
  return text.replace(/^[\s\p{Cc}\u00ad\u200b\u2060]+|[\s\p{Cc}\u00ad\u200b\u2060]+$/gu, '');
}
