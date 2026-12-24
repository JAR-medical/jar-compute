/** The speech models a user can choose, and what they cost. Also used by the pages, so nothing here needs Node. */

/** 'general' uses the included minutes first and detects the language. The others cost credits and have to be told the language. */
export const MODELS = [
  { id: 'general', name: 'General model', text: 'Your included minutes first, then your credits. Understands many languages.' },
  { id: 'jar-hypo', name: 'JAR Hypo', centsPerHour: 19, text: 'For German and English. Paid with the credits of your plan.' },
  { id: 'jar-hyper', name: 'JAR Hyper', centsPerHour: 39, text: 'Our largest model, for German and English. Paid with the credits of your plan.' },
];
export const MODEL_LANGUAGES = ['de', 'en'];
export const modelOf = (id) => MODELS.find((m) => m.id === id) || MODELS[0];
export const isChosen = (id) => modelOf(id) !== MODELS[0];

/** What JAR Hypo and JAR Hyper listen for: as chosen for them, else the first language of the user that they know. */
export const modelLanguage = ({ modelLanguage: chosen, languages }) => chosen || languages.find((l) => MODEL_LANGUAGES.includes(l)) || MODEL_LANGUAGES[0];

// 1 € = 10 credits. Plans and gifted credits are kept in seconds at the price of JAR Hypo, as in the database.
const PLAN_CENTS_PER_HOUR = 19;
export const centsOf = (seconds) => ((seconds || 0) * PLAN_CENTS_PER_HOUR) / 3600;
/** "1.9" or "100": two decimals for small amounts, one for larger ones. */
export const credits = (cents) => (cents / 10).toLocaleString('en-US', { maximumFractionDigits: cents < 100 ? 2 : 1 });
export const money = (cents) => (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'EUR' });

/** What gifted credits can pay for, or '' if that is everything. The services are those of the database. */
export function creditUse(services) {
  if (!Array.isArray(services) || !services.length) return '';
  const general = services.includes('compute') || services.includes('l4'), api = services.includes('eu');
  if (general && api) return '';
  return general ? 'dictation with the general model' : api ? 'JAR Hypo, JAR Hyper and your own applications' : '';
}
