/**
 * ASCII codes that text and byte parsers compare against (`charCodeAt`, file bytes).
 * Only the codes some parser needs are listed; add one when a parser needs it. A code read from text is cast to
 * compare it with these, in parentheses: `(text.charCodeAt(index) as CharacterCode) <= CharacterCode.SPACE`.
 * Without them esbuild (tsx, Vite) reads `as CharacterCode <` as the start of type arguments, though `tsc` accepts it.
 */
export const enum CharacterCode {
  NUL = 0,
  LINE_FEED = 10,
  SPACE = 32,
  QUOTE = 34,
  MINUS = 45,
  SLASH = 47,
  DIGIT_ZERO = 48,
  LOWERCASE_A = 97,
  CLOSING_BRACE = 125,
}
