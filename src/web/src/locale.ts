import { french } from './fr'

export type Language = 'fr' | 'en'

export function translate(language: Language, message: string, fallback = message) {
  return language === 'fr' ? french[message] ?? fallback : message
}
