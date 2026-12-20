/** `text` cut to at most `maximum` UTF-16 units, never between the halves of a surrogate pair. */
export function clipText(text: string, maximum: number): string {
  if (text.length <= maximum) return text;
  const last = text.charCodeAt(maximum - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? maximum - 1 : maximum);
}

/** Lines as the task parser numbers them: LF, CRLF and a lone CR each end one. */
export function splitLines(text: string): Array<string> {
  return text.split(/\r\n|\r|\n/);
}
