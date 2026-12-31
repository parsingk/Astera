import type { Language } from '../../words'
import { en } from './en'
import { es } from './es'
import { ja } from './ja'
import { ko } from './ko'

export type ExampleKey = keyof typeof ko
export const SAYS: Readonly<Record<Language, Record<ExampleKey, string>>> = { ko, en, ja, es }
