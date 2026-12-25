/** The speech models a user can choose, and what they cost. Also used by the pages, so nothing here needs Node. */

/**
 * 'general' uses the included minutes first and detects the language. The others cost credits and only know German.
 * The pages name one of them only when the service offers it, or when it is chosen already.
 */
export const MODELS = [
  { id: 'general', name: 'General model', text: 'Your included minutes first, then your credits. Understands many languages.' },
  { id: 'jar-hypo', name: 'JAR hypo', centsPerHour: 19, text: 'For German. Paid with your credits.' },
  { id: 'jar-hyper', name: 'JAR hyper', centsPerHour: 39, text: 'Our largest model, for German. Paid with your credits.' },
];
export const MODEL_LANGUAGES = ['de'];
export const modelOf = (id) => MODELS.find((m) => m.id === id) || MODELS[0];
export const isChosen = (id) => modelOf(id) !== MODELS[0];

/** What JAR hypo and JAR hyper listen for: as chosen for them, else the first language of the user that they know. */
export const modelLanguage = ({ modelLanguage: chosen, languages }) => MODEL_LANGUAGES.find((l) => l === chosen) || languages.find((l) => MODEL_LANGUAGES.includes(l)) || MODEL_LANGUAGES[0];

// 1 € = 10 credits. Plans and gifted credits are kept in seconds at the price of JAR hypo, as in the database.
export const PLAN_CENTS_PER_HOUR = 19;
export const centsOf = (seconds) => ((seconds || 0) * PLAN_CENTS_PER_HOUR) / 3600;
/** "1.9" or "100": two decimals for small amounts, one for larger ones. */
export const credits = (cents) => (cents / 10).toLocaleString('en-US', { maximumFractionDigits: cents < 100 ? 2 : 1 });
export const money = (cents) => (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'EUR' });

/** What gifted credits can pay for, or '' if that is everything. The services are those of the database. */
export function creditUse(services) {
  if (!Array.isArray(services) || !services.length) return '';
  const general = services.includes('compute') || services.includes('l4'), api = services.includes('eu');
  if (general && api) return '';
  return general ? 'dictation with the general model' : api ? 'the paid speech models and your own applications' : '';
}
