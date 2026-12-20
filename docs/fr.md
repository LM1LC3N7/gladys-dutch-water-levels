# Dutch Water Levels (hauteurs d'eau néerlandaises)

> **Jamais testé contre le vrai service par une installation Gladys pour
> l'instant.** Les appels ont été vérifiés à la main sur les WaterWebservices
> 2.0 le 2026-12-20 ; l'intégration elle-même n'a tourné que contre un faux
> service dans ses tests. Vos retours sont les bienvenus sur le forum Gladys.

**Pas un système d'alerte.** Suivez les messages officiels sur l'eau et les
crues des autorités néerlandaises. Intégration non officielle, sans lien avec
Rijkswaterstaat ni l'État néerlandais, et non approuvée par eux.

Source des données : **Rijkswaterstaat, WaterWebservices** (domaine public,
Public Domain Mark 1.0). « Rijkswaterstaat » et « Waterinfo » sont des noms de
l'État néerlandais, cités ici seulement pour créditer la source.

## Ce qu'elle fait

Pour chaque lieu choisi (un marégraphe de la côte, une échelle de rivière, une
écluse…), l'intégration amène dans Gladys :

| Fonction                                                | Unité | Ce que c'est                                                                                                                            |
| ------------------------------------------------------- | ----- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Water level (cm NAP)                                    | cm    | La dernière hauteur mesurée par rapport au NAP (Normaal Amsterdams Peil, le zéro néerlandais)                                           |
| Water level (cm MSL) / (cm, local reference) / (cm TAW) | cm    | La même, aux quelques lieux mesurés par rapport à un autre plan de référence ; chaque plan a sa propre fonction, jamais mélangée au NAP |
| Measured at (Dutch time)                                | texte | La date de la hauteur la plus récente, par ex. `2026-12-20 13:40 CET` (heure néerlandaise)                                              |
| Forecast in 1 hour (cm NAP)                             | cm    | La hauteur prévue dans une heure (le point de prévision le plus proche, à 10 minutes au plus)                                           |
| Highest forecast, 48 h (cm NAP)                         | cm    | La hauteur la plus haute prévue sur les 48 prochaines heures (ou jusqu'à la fin de la prévision, si elle est plus courte)               |
| Highest forecast at (Dutch time)                        | texte | Quand cette hauteur la plus haute est attendue                                                                                          |

Les fonctions de prévision n'existent que là où Rijkswaterstaat prévoit la
hauteur d'eau (environ 180 lieux, surtout la côte et les grands fleuves). Un
appareil s'appelle `Water level – <nom du lieu>`.

## Configuration

1. Installez l'intégration depuis le store de Gladys, ouvrez sa configuration.
2. **Lieux** : les codes des lieux, séparés par des virgules, par ex.
   `hoekvanholland, vlissingen, nijmegen.waal` (20 au maximum). Un code est en
   minuscules, des mots reliés par des points. Vous pouvez aussi saisir un
   nom, par ex. `Hoek van Holland` : il doit désigner un seul lieu. Le bouton
   **Chercher des lieux** donne les codes : tapez une ville ou une rivière
   (`Nijmegen`, `Waal`, `Maas`).
3. **Intervalle de lecture** : 10 minutes (par défaut) à 60 minutes. Les
   hauteurs sont mesurées toutes les 10 minutes : lire plus vite
   n'apporterait rien de neuf.
4. **Lire les prévisions** : activé par défaut. Désactivé, aucun appel de
   prévision n'est fait et aucune fonction de prévision n'est publiée.
5. Enregistrez, puis ouvrez l'onglet **Découverte** et ajoutez les appareils
   voulus.

Le bouton **Tester les lieux** affiche les dernières valeurs de chaque lieu,
avec la date de chaque mesure et l'heure de la prochaine lecture. Il ne lit le
service que si une lecture est due de toute façon : cliquer ne fait pas lire
plus souvent.

## Quand elle lit

- Les hauteurs mesurées de tous les lieux : **un appel par intervalle**
  (10 minutes ou plus), au démarrage puis une fois par intervalle.
- La prévision de chaque lieu : **un appel par lieu toutes les 6 heures**
  (Rijkswaterstaat calcule ses prévisions toutes les 6 heures), à une seconde
  d'écart. Un lieu sans prévision est redemandé un jour plus tard. Une
  prévision en échec est réessayée une heure plus tard.
- La liste des lieux (pour les noms et la recherche) : environ 1,6 Mo, lue
  seulement si un nom est configuré ou si vous utilisez la recherche, une fois
  par semaine au plus (une heure après un échec).
- L'heure de chaque tentative est écrite dans `/data` **avant** l'appel : un
  redémarrage, une reconnexion à Gladys ou une configuration enregistrée à
  nouveau ne font pas lire plus tôt. Un lieu ajouté à la configuration est lu
  une minute après la dernière lecture, pas avant.
- Après un **429** (trop de requêtes) ou un **5xx** (service indisponible),
  tous les appels sont en pause : le temps demandé par le service
  (`Retry-After`, entre 1 minute et 6 heures), ou 10 minutes, puis 20, 40…
  jusqu'à 6 heures. La pause est gardée dans `/data` d'un redémarrage à
  l'autre. Le statut affiche sa fin.

## Ce qui est publié, et ce qui ne l'est pas

- Une hauteur mesurée de plus de **3 heures** n'est pas publiée comme
  actuelle : la fonction garde sa dernière valeur dans Gladys, avec sa date,
  et le statut compte les lieux « avec une hauteur d'eau actuelle ».
- Une prévision lue il y a plus de **12 heures** n'est plus publiée.
- Une valeur que le service marque manquante (`999999999`, code qualité
  `99`), un texte, ou une valeur hors de la plage plausible (−10 m à +100 m)
  reste inconnue : elle n'est jamais publiée comme 0.
- Le service envoie, pour chaque lieu, toutes les séries qu'il a eues
  (anciennes échelles comprises) : la mesure la plus récente de chaque plan de
  référence l'emporte.
- L'âge des données est mesuré sur l'horloge du service (son en-tête `Date`) :
  un conteneur à l'horloge fausse ne montre pas une vieille donnée comme neuve.

## Le statut

Le statut de connexion de l'intégration affiche : le nombre de lieux et ceux
qui ont une hauteur actuelle, l'intervalle, la pause ou le dernier échec, les
codes inconnus, les noms introuvables, les lieux sans hauteur mesurée, les
prévisions non lues, et la source. Il est « connecté » quand au moins un lieu a
une hauteur actuelle, ou quand la dernière lecture a réussi.

## Limites

- 20 lieux au maximum ; un seul appel les lit tous.
- Un code inconnu fait refuser tout l'appel par le service : l'intégration le
  note (« Code de lieu inconnu ») et relit aussitôt les autres, dans le même
  tour ; le code inconnu n'est plus demandé tant que la configuration ne
  change pas ou que l'intégration ne redémarre pas.
- Les prévisions sont celles de Rijkswaterstaat, sans leur incertitude.
- Les hauteurs sont en cm ; un capteur de niveau de Gladys peut les afficher
  dans une autre unité de longueur sur le tableau de bord.
- `/data` illisible (droits, erreur disque) : le fichier n'est pas écrasé, il
  est relu toutes les 10 secondes, et la première lecture attend un intervalle
  entier (l'heure de la dernière lecture est inconnue). Le statut le dit.

## Vie privée

Ni compte, ni clé, ni donnée personnelle : les appels ne portent que les codes
des lieux et la période de la prévision, et un User-Agent qui nomme
l'intégration.

## Crédits et marques

Données : Rijkswaterstaat, WaterWebservices, domaine public (Public Domain
Mark 1.0). « Rijkswaterstaat », « Waterinfo » et le logo de l'État néerlandais
appartiennent à l'État néerlandais ; aucun logo n'est utilisé. Intégration non
officielle, sans lien avec Rijkswaterstaat et non approuvée par lui (not
affiliated). Voir `THIRD_PARTY_NOTICES.md`.
