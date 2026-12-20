// -----------------------------------------------------------------------------
// The user-facing texts: the connection status and the action answers, in
// English and French. The source is named as its terms ask (attribution);
// the integration itself carries no brand.
// -----------------------------------------------------------------------------

import { dutchTime } from './model.js';

export const SOURCE = {
  en: 'Source: Rijkswaterstaat, WaterWebservices (CC0); unofficial integration, not affiliated with Rijkswaterstaat.',
  fr: 'Source : Rijkswaterstaat, WaterWebservices (CC0) ; intégration non officielle, sans lien avec Rijkswaterstaat.',
};

/** Why a read failed, by RwsError kind. */
export function reason(kind) {
  switch (kind) {
    case 'limited':
      return { en: 'too many requests, paused', fr: 'trop de requêtes, en pause' };
    case 'server':
      return { en: 'service unavailable, paused', fr: 'service indisponible, en pause' };
    case 'unknown':
      return { en: 'unknown location code', fr: 'code de lieu inconnu' };
    case 'answer':
      return { en: 'unexpected answer', fr: 'réponse inattendue' };
    case 'missing':
      return {
        en: 'no measured water level at this location',
        fr: "pas de hauteur d'eau mesurée à ce lieu",
      };
    case 'http':
      return { en: 'refused by the service', fr: 'refusé par le service' };
    default:
      return { en: 'network error', fr: 'erreur réseau' };
  }
}

export const T = {
  noLocation: {
    en: 'No location chosen: enter location codes (or names) in the configuration. The "Search locations" button finds them.',
    fr: 'Aucun lieu choisi : saisissez des codes (ou des noms) de lieux dans la configuration. Le bouton « Chercher des lieux » les trouve.',
  },
  paused: (until) => ({
    en: `The data service asked to slow down or is unavailable: paused until ${dutchTime(until)}.`,
    fr: `Le service de données a demandé de ralentir ou est indisponible : en pause jusqu'à ${dutchTime(until)}.`,
  }),
  ok: ({ locations, interval, fresh }) => ({
    en: `${locations} location(s), ${fresh} with a current water level, read every ${interval} min.`,
    fr: `${locations} lieu(x), dont ${fresh} avec une hauteur d'eau actuelle, lus toutes les ${interval} min.`,
  }),
  failed: (r) => ({
    en: `Last read failed (${r.en}); no value older than 2 hours is shown as current.`,
    fr: `La dernière lecture a échoué (${r.fr}) ; aucune valeur de plus de 2 heures n'est montrée comme actuelle.`,
  }),
  latestOnly: (name, at) => ({
    en: `No current water level (older than 2 hours is not shown): the latest measurement, of ${name}, dates from ${dutchTime(at)}.`,
    fr: `Aucune hauteur d'eau actuelle (plus de 2 heures n'est pas montré) : la dernière mesure, de ${name}, date du ${dutchTime(at)}.`,
  }),
  noneReturned: {
    en: 'No current water level: the service returned no measurement for these locations.',
    fr: "Aucune hauteur d'eau actuelle : le service n'a renvoyé aucune mesure pour ces lieux.",
  },
  notReadYet: {
    en: 'No current water level: no measurement read yet.',
    fr: "Aucune hauteur d'eau actuelle : aucune mesure lue pour l'instant.",
  },
  unknown: (codes) => ({
    en: `Unknown location code(s), not read: ${codes.join(', ')}.`,
    fr: `Code(s) de lieu inconnu(s), non lu(s) : ${codes.join(', ')}.`,
  }),
  missing: (n) => ({
    en: `${n} location(s) without a measured water level.`,
    fr: `${n} lieu(x) sans hauteur d'eau mesurée.`,
  }),
  unresolved: (names) => ({
    en: `Not found or ambiguous, use the location code: ${names.join(', ')}.`,
    fr: `Introuvable ou ambigu, utilisez le code du lieu : ${names.join(', ')}.`,
  }),
  listUnavailable: {
    en: 'The list of locations could not be read yet: names are resolved once it is.',
    fr: "La liste des lieux n'a pas encore pu être lue : les noms seront résolus ensuite.",
  },
  tooMany: (max) => ({
    en: `Only the first ${max} locations are read.`,
    fr: `Seuls les ${max} premiers lieux sont lus.`,
  }),
  forecastsFailed: (n) => ({
    en: `${n} forecast(s) not read this time; a forecast older than 12 hours is not shown.`,
    fr: `${n} prévision(s) non lue(s) cette fois ; une prévision de plus de 12 heures n'est pas montrée.`,
  }),
  dataUnreadable: (code) => ({
    en: `The state file in /data cannot be read (${code}): it is not overwritten, and the first read waits a full interval.`,
    fr: `Le fichier d'état dans /data est illisible (${code}) : il n'est pas écrasé, et la première lecture attend un intervalle entier.`,
  }),
  configFailed: (at) => ({
    en: `The configuration could not be read from Gladys: new try at ${dutchTime(at)}.`,
    fr: `La configuration n'a pas pu être lue depuis Gladys : nouvel essai à ${dutchTime(at)}.`,
  }),
};
