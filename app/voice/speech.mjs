/** The speech models a user can choose, and what they cost. Also used by the pages, so nothing here needs Node. */

/**
 * 'jar-hypo' is the default model (German) and uses the included minutes first, then credits, just like 'general'.
 * Paid public-API models ('jar-hyper') cost credits and run on api.jar-medical.tech with zero retention.
 */
export const DEFAULT_MODEL = 'jar-hypo';
export const MODELS = [
  { id: 'jar-hypo', name: 'JAR hypo', text: 'Default model for German. Uses your included minutes first, then your credits.' },
  { id: 'general', name: 'General model', text: 'Your included minutes first, then your credits. Understands many languages.' },
  { id: 'jar-hyper', name: 'JAR hyper', centsPerHour: 39, text: 'Our largest model, for German. Paid with your credits.' },
];
export const MODEL_LANGUAGES = ['de'];
export const modelOf = (id) => MODELS.find((m) => m.id === id) || MODELS[0];
/** Paid public-API models (credits only, zero retention, separate endpoint). */
export const isChosen = (id) => Boolean(modelOf(id).centsPerHour);
/** Models that only understand German (no automatic language detection). */
export const isGermanOnly = (id) => ['jar-hypo', 'jar-hyper'].includes(modelOf(id).id);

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
  return general ? 'dictation with JAR hypo and the general model' : api ? 'the paid speech models and your own applications' : '';
}
