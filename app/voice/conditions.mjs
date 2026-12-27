/** What everybody has to accept before the first dictation. A higher number asks everybody again. */
export const CONDITIONS = 1;
export const accepted = (settings) => settings.conditions?.version === CONDITIONS;
