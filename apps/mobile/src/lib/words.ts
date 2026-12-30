// Where a line may end. Android ends a Korean one after any letter; iOS is told not to (`lineBreakStrategyIOS`).
const JOINER = String.fromCharCode(0x2060)

/** The text, with nothing but its spaces to break a line at where it is Korean. For the eye alone: it is not what is copied or
 *  read aloud. */
export const whole = (text: string): string => text.replace(/[가-힣](?=\S)|\S(?=[가-힣])/gu, `$&${JOINER}`)

/** The same of a piece of a line, with something drawn in another way before or after it. */
export const inside = (text: string, before: boolean, after: boolean): string => `${before && /^\S/.test(text) ? JOINER : ''}${whole(text)}${after && /[가-힣]$/.test(text) ? JOINER : ''}`

const LARGE = 1.3
/** Where a person has large text, a line that was broken by hand inside a sentence runs on: with a space, but for Japanese,
 *  which has none between its words. */
export const flow = (text: string, scale: number): string => (scale > LARGE ? text.replace(/(?<=[、ぁ-ヿ一-鿿])\n/g, '').replace(/(?<![.?!。])\n/g, ' ') : text)

/** A name somebody gave, as one line: what would break it, or turn the text after it around, is left out. */
export const plain = (text: string): string => text.replace(/[\u202a-\u202e\u2066-\u2069]/gu, '').replace(/[\p{Cc}\s]+/gu, ' ').trim()
