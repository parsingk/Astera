// The pages of the web the app leads to.
import type { Language } from '../words'

/** It is written in Korean and in English. */
export const privacyLink = (language: Language): string => `https://astera.run/${language === 'ko' ? 'ko/' : ''}privacy/`
export const CONTACT = 'https://github.com/parsingk/Astera/issues'
