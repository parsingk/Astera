// JSON with comments and trailing commas, as several agents write their settings. Pure.

const COMMENT = /"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g
const TRAILING_COMMA = /"(?:\\.|[^"\\])*"|,(?=\s*[}\]])/g
const keepStrings = (m: string): string => (m.startsWith('"') ? m : '')

/** JSON.parse, the comments and trailing commas left out first. Throws as it does. */
export const parseJsonc = (text: string): unknown => JSON.parse(text.replace(COMMENT, keepStrings).replace(TRAILING_COMMA, keepStrings))
