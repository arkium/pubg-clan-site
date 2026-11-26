# « D'où viennent ces chiffres ? » — aide en bas des pages joueur et clan

> Plan du 2026-10-27, **implémenté le même jour** (lots 1 à 7, lot 7 en partie — §0). *Destiné à l'utilisateur et à
> l'équipe de développement.*
>
> Point de départ, un message de joueur : « ton site prend en compte les données de chaque joueur et clan depuis quel
> jour ? Quand on consulte les données d'un joueur, serait-il possible de sélectionner le mode de jeu (officiel,
> casu, tournoi, parties persos…) ? ». Aucune page ne répond clairement :
>
> - **depuis quand** : la Méthodologie dit que PUBG garde ses données environ 14 jours, pas que l'historique d'un
>   joueur commence environ 14 jours avant l'arrivée de son clan sur le site (ex. Pagiotte : arrivé le 23 mai 2026,
>   premières parties enregistrées le 12 mai) ;
> - **ce qui est compté** : aucune page ne dit que les pages d'un joueur ne comptent, pour la plupart, que les parties
>   normales — et elles ne suivent pas toutes la même règle (§3).

## 0. État (2026-10-27)

| Lot | Fait | Où |
|---|---|---|
| 1 | Inventaire relevé page par page dans le code (le §3 ci-dessous était faux sur plusieurs points, corrigé dans le registre) ; registre d'une entrée par page | `src/lib/page-scope-entries.ts` (entrées), `src/lib/page-scope.ts` (textes), `src/lib/page-scope.test.ts` (page ↔ entrée ↔ barre) |
| 2 | Service partagé avec l'outil `getDataCoverage` du Coach (résultats inchangés, clan compté sur ses **membres actifs** comme ses pages) ; deux routes en cache 5 min ; analyses en file | `src/lib/data-coverage-service.ts`, `GET /api/members/[id]/data-coverage` (`requireSameClanAsMember`), `GET /api/clans/[clanId]/data-coverage` (garde `clan.overview`, mode visiteur compris) — `data-coverage-route-contracts.test.ts`. Mesuré en lecture seule : clan 25 en 1,0 s à froid, un joueur en 0,17 s |
| 3 | `PageScopeNote` : `<details>` (texte général dans le HTML), dates lues **à la première ouverture seulement** ; classes `app-help-bar*`, partagées avec « Comment ça marche ? » du Coach | `src/components/ui/PageScopeNote.tsx`, `globals.css` |
| 4 | Barre posée en bas des 11 pages joueur et des 17 pages de clan (débriefing : vue d'un clan seulement, pas d'un tournoi) | `e2e/page-scope.spec.ts` |
| 5 | « En bref » de la vue d'ensemble replié dans la barre, liens compris, sans panneau propre. **2026-10-28** : même traitement pour l'annuaire, la Ligue, la lecture de zone et la carte des ressources, rangés dans une barre **« Comment c'est calculé ? »** (`CalculationHelp`, mêmes classes `app-help-bar*`, icône calculatrice) sous la méthode de la page ; la même barre remplace le guide de Joueurs (« Voir », contenu absent du HTML replié), l'explication du Power score (icône grise, « Voir ») et « Comment ça marche ? » des tournois, et arrive sur le comparateur. Sept pages seulement, choisies pour leurs calculs : les pages joueur et clan gardent « D'où viennent ces chiffres ? », le Coach son « Comment ça marche ? ». Le tableau de bord d'un joueur explique son profil de jeu (formule des rôles, trait de la moyenne du clan, ▲ / ▼) dans les « À savoir » de cette barre, pas dans une seconde barre | `ClanOverviewPage.tsx`, `ClanOverviewFindings.tsx` ; `src/components/ui/CalculationHelp.tsx`, `e2e/support/calculation-help.ts` |
| 6 | Méthodologie : section « Pages d'un joueur, pages d'un clan » générée par le registre, une ancre par page (`#page-joueur-dashboard`, `#page-clan-stats-maps`…) | `src/components/legal/PageScopeMethodology.tsx` |
| 5 bis | **2026-10-31** : contenu des deux barres harmonisé en grille de cartes `.app-panel-muted` (2 colonnes à partir de 768 px), sur le modèle du guide de la page Joueurs — lignes de `PageScopeNote`, méthodes et « En bref » des sept pages. Textes et seuils des méthodes lus dans la lib (`RESOURCE_METHOD_PARTS`, `ZONE_READING_METHOD_PARTS`, étapes de la formule de la Ligue) | `globals.css` (`.app-help-bar-rows`, `-row`, `-row--wide`, `-card-*`, `-chip*`), [charte](../ui/index.html#aide-pages) |
| 7 | Filtre « Type de partie » (`MatchTypeMenu`, Normal / Ranked / Casual / Tournois / Tous) sur **Parties, Activité, Cartes et Zones de drop** du joueur, défaut inchangé (Tous, Normal, Normal, Tous) | routes `matches`, `activity-heatmap`, `map-stats`, `telemetry/drop-zones` ; `parsePlayerMatchType`, `matchTypeWhere` (`src/lib/match-type-filter.ts`) |

**Lot 7, ce qui n'a pas été fait, et pourquoi.** Le relevé l'a montré : les chiffres clés du tableau de bord viennent
de `PlayerStats`, calculés pour les seules parties normales ; profil de jeu, armes, Némésis, objets et largages
agrégés (`MemberTelemetryStats`, `MemberWeaponStats`, `KillEvent`, `MemberItemUseStat`) n'ont **aucune dimension de
type**. Un filtre sur le tableau de bord, les armes, la Némésis, les objets ou le style de jeu n'aurait filtré qu'une
partie des cartes. Ces pages gardent leur règle, que la barre dit carte par carte (`matchTypes: 'mixed'`). Pour aller
plus loin : un type de partie dans ces agrégats (schéma, workers, rattrapage) — chantier à décider.

**Écarts relevés en chemin** — c) à g) corrigés le 2026-10-27 (`src/lib/aide-des-pages-fixes.test.ts`), a) vérifié,
b) et h) à trancher :

- **a) Semaine et mois — à décider.** Bornes calculées à l'heure **locale du serveur** (`src/lib/period.ts`). Vérifié
  le 2026-10-27 sans accès SSH, par les bornes que le serveur écrit en base : `PlayerStats` de la semaine du 26 octobre
  commence à `2026-10-26T00:00:00Z` (739 lignes), les mois au 1er à 00:00 UTC, base en `@@system_time_zone = UTC` — le
  **serveur de production tourne en UTC**. Une semaine commence donc le lundi à 1 h (2 h en été) heure de Paris, et
  une partie du lundi 0 h 30 compte dans la semaine d'avant. Quelques lignes (6 semaines, 7 mois) commencent à 22:00
  UTC : écrites depuis un poste à l'heure de Paris. Correctif proposé : `TZ=Europe/Paris` dans les **quatre** services
  (web, telemetry-worker, cron, telemetry-aggregates), en même temps, puis un recalcul des agrégats de la période en
  cours ; ou des bornes calculées explicitement à l'heure de Paris dans `period.ts` et ses copies.
- **b) Conservation des positions — décidé le 2026-11-26.** La Méthodologie et la barre annoncent 60 jours (90 pour un
  Top 1 ou un custom) ; l'interrupteur de /settings/database s'ouvre la nuit qui suit ce déploiement, et la purge
  tient alors la durée annoncée (docs/ops/database-performance.md §4.4).
- **c) Objets consommés — corrigé.** Plus de date écrite (la page disait 17/09, le Coach 18/09, les données du clan 25
  partent du 7) : `loadItemUseStats` rend `trackingStart` (première partie avec un objet, toutes périodes), lu par les
  états vides des deux pages (`itemTrackingSentence`, `clan-playstyle.ts`) et par `getItemUsage` du Coach
  (`trackedSince`).
- **d) Cartes d'un joueur — corrigé.** Une ligne par partie (`onePerMatch`, `map-stats/route.ts`) : en périmètre
  « clan », une partie à quatre membres comptait quatre parties ; en « meilleure équipe », parties et victoires étaient
  multipliées par la taille de l'équipe. Place = la meilleure des membres, kills et dégâts additionnés, durée de la partie.
- **e) Classement du clan — corrigé.** Le mode (Duo / Trio / Squad) compte les membres actifs du clan dans la partie
  (`_count` filtré par `clanPlacementMemberWhere`), comme la liste des parties ; il comptait tous les joueurs suivis
  du lobby. Mesuré en lecture seule sur le clan 25 : 800 lignes sur 2 000 en 30 jours changent de mode.
- **f) Vocabulaire — corrigé.** Un seul jeu de libellés, `MATCH_TYPE_FILTER_OPTIONS` (`clan-league.ts`) : Normal,
  Ranked, Casual, Tournois, Tous — vue d'ensemble, classement, pages joueur ; « Normal » sur les distinctions et le
  badge de type. Ranked ajouté à la vue d'ensemble (cache des matchs : type `competitive` en plus, calculé à la lecture
  tant que la nuit ne l'a pas écrit) et au classement (calculé à la lecture). Réanimations croisées : pas calculées
  pour Ranked (agrégats de synergies), la barre le dit.
- **g) Activité d'un joueur — corrigé.** Jours et heures à l'heure de Paris quel que soit le fuseau du serveur
  (`parisSlotOf`), « Jours actifs » = soirées (`activeSessionDays`, `sessionDateOf`) ; en UTC, les heures étaient
  décalées d'une à deux heures.
- **h) Défis — à décider.** Le type `squad_synergy` n'a pas de calcul de progression (reste à 0) ; les badges des
  récompenses ne sont jamais écrits.
- **i) Comparateur de clans — corrigé le 2026-10-28.** Heatmap d'activité à l'heure de Paris (`parisSlotOf`, ligne 0 =
  dimanche comme le composant) et régularité du « Pouls » comptée en soirées (`sessionDateOf`) : le calcul lisait
  l'heure et la date UTC du serveur (`getHours`, `toISOString().slice(0, 10)`). Le cache (`ClanComparatorCache`) est
  recalculé par le recalcul de la nuit : les anciennes valeurs restent affichées jusque-là. Restent à l'heure du
  serveur, comme a) : les bornes semaine et mois du comparateur (`getPeriodBounds`).

## 1. Décisions

| # | Sujet | Proposition | État |
|---|---|---|---|
| D1 | Titre de la barre | **« D'où viennent ces chiffres ? »** (annonce les deux réponses : depuis quand, ce qui est compté) plutôt que « De quoi on parle ? » | proposé |
| D2 | Forme | La barre repliée de « Comment ça marche ? » (tournois, Coach IA) : icône accent, « Afficher » / « Masquer », chevron ; repliée par défaut, **dans le HTML** (`<details>`) | proposé |
| D3 | Une seule source | Un registre `src/lib/page-scope.ts` lu par la barre **et** par la Méthodologie : les trois textes (page, barre, Méthodologie) ne peuvent pas diverger | proposé |
| D4 | Dates réelles | Le calcul de l'outil `getDataCoverage` du Coach devient un service partagé, servi aux pages par deux routes : la barre et le Coach donnent les mêmes dates | proposé |
| D5 | Filtre de type sur les pages joueur | Normal / Ranked / Casual / Tournois · Custom / Tous, comme les pages de clan — la vraie réponse au joueur, et des barres plus simples | proposé — « oui » de l'utilisateur à confirmer au lot 7 |
| D6 | « En bref » de la vue d'ensemble d'un clan | **Jamais invisible** : un texte montré aux robots et caché aux visiteurs est du « texte caché » au sens de la politique anti-spam de Google (risque de pénalité manuelle), et le bloc porte les seuls liens explorables vers les 12 autres pages du clan. Le **replier dans la barre** de la page : reste dans le HTML, liens compris | proposé |
| D7 | Méthodologie | Nouvelle section « Pages d'un joueur, pages d'un clan », générée par le registre ; chaque barre renvoie à sa ligne | proposé |

## 2. Contenu de la barre

Quatre lignes, qui suivent les filtres de la page (période, type de partie, carte, joueur) :

| Ligne | Exemple (tableau de bord d'un joueur, filtre « Semaine ») |
|---|---|
| **Période** | Semaine du 26 octobre : lundi 0 h → dimanche 23 h 59 (heure de Paris) ; soirée de 6 h à 6 h quand la page compte par soirée |
| **Parties comptées** | Parties normales seulement — Ranked, Casual et parties perso exclues ; avec un filtre de type : « Type : Ranked » |
| **Source** | Résultats officiels PUBG ; sur une page tirée de la télémétrie : « parties analysées : 736 sur 812 (91 %) » |
| **Depuis quand** | Données depuis le 12 mai 2026, environ 14 jours avant l'arrivée sur le site ; selon la page : positions sur la carte gardées `GEO_RETENTION_DAYS` jours (`GEO_PROTECTED_RETENTION_DAYS` pour un Top 1 ou une partie custom), objets consommés depuis le 18 septembre 2026, fins de zone depuis septembre 2026, carrière PUBG depuis la création du compte |
| *Lien* | Méthodologie › Pages d'un joueur (ou d'un clan), à l'ancre de la page |

Règles d'écriture : tutoiement ; vocabulaire du site (« parties normales » pour `official`, libellés des filtres
`LEAGUE_MATCH_TYPE_OPTIONS`) ; **jamais de faux zéro** pendant un chargement (« — », CLAUDE.md piège n° 13) ; aucun
chiffre en dur dans le texte : dates et parts viennent du service (D4), seuils des constantes du code.

## 3. Inventaire de départ (historique — le registre `page-scope-entries.ts` fait foi)

**À vérifier après le chantier « place d'une partie partagée »** ([place-partie-partagee.md](place-partie-partagee.md)),
qui modifie plusieurs de ces routes. « Lu » = vu dans le code le 2026-10-27 ; le reste est à relever.

### Pages d'un joueur (`/members/[id]/…`, 11 pages de données)

| Page | Source | Parties comptées | Période | Note |
|---|---|---|---|---|
| `dashboard` | `Match` du joueur ; classement du clan ; carrière PUBG | **normales** (lu : `matchType: 'official'`) | filtre de page ; calendrier : 5 dernières semaines | la carte « Carrière » n'a pas de période |
| `stats` (Carrière PUBG) | `MemberLifetimeStats`, `MemberSeasonStats` (API PUBG, nuit) | **toutes les parties du compte, hors du site** | aucune | seule page qui remonte avant l'arrivée sur le site |
| `matches` | `Match` du joueur | **tous les types**, avec une étiquette (lu) | Semaine / Mois / Tous | |
| `heatmap` (activité) | `Match` / `SquadMatch` | **normales** (lu) | à relever | |
| `map-stats` | `Match` / `SquadMatch` | **normales** (lu) | à relever | |
| `drop-zones` | télémétrie (`landingSamples`) | **tous les types** (aucun filtre de type dans la route) | Semaine / Mois / Tous | périmètre joueur, duo, clan |
| `weapons` | `MemberWeaponStats` (télémétrie) | à relever | Tous / Mois | |
| `items` | `MemberItemUseStat`, `MemberThrowableStat` | à relever | filtre de période (lu) | objets par objet depuis le 18 septembre 2026 |
| `nemesis` | `KillEvent` (kill feed) | à relever | semaine / mois / tout l'historique suivi (lu) | |
| `playstyle` | `MemberTelemetryStats` ; binômes : `ClanSynergyTelemetryStats` | binômes : **normales** (lu) ; le reste à relever | filtre de période | rôles relatifs au meilleur du clan |
| `rewards` | à relever | à relever | à relever | |

Hors du chantier : `notifications`, `notification-preferences` (pages personnelles, sans statistique).

### Pages d'un clan (`/clans/[clanId]/…`, 17 pages hors administration)

| Page | Filtre de type déjà présent (lu) | Note |
|---|---|---|
| `overview` | type et mode (indicateurs de villes) | reçoit aussi « En bref » replié (D6) |
| `matches`, `matches/session/[date]` | — (mode d'équipe) | tous les types, soirée de 6 h à 6 h |
| `leaderboard` | oui | |
| `awards` (Distinctions) | oui | |
| `members` | — | effectif |
| `stats` (Style de jeu) | oui | |
| `stats/maps` (Cartes) | oui | |
| `stats/career` | — | carrière PUBG des comptes, aucune période |
| `stats/opponents` | à relever | kill feed |
| `stats/positions` | à relever | télémétrie, positions limitées par la rétention |
| `stats/weapons` | à relever | télémétrie |
| `stats/zone-closures` | à relever | fins de zone depuis septembre 2026, biais de survie |
| `drop-zones` | — | tous les types |
| `challenges`, `challenges/[challengeId]` | à relever | règles du défi |
| `telemetry/matches/[matchId]/debrief` | — | une partie : état de la télémétrie, rétention des positions |

Hors du chantier : `coach` (a déjà son « Comment ça marche ? »), `settings/**` (administration).

**Incohérence à trancher** (D5) : sur les pages joueur, tableau de bord, activité et cartes ne comptent que les
parties normales, la liste des parties et les largages comptent tout. La barre la rendra visible ; le filtre de type
la supprime.

## 4. Lots

| Lot | Contenu | Contrôles |
|---|---|---|
| **0** | Attendre que l'autre session ait commité la place partagée, la rétention des positions et la réécriture de la Méthodologie (copie de travail du 2026-10-27) | `git status` propre sur les fichiers concernés |
| **1** | Inventaire complet (§3) relu par l'utilisateur, puis registre `src/lib/page-scope.ts` : une entrée par page (source, types, période, date de départ, notes, ancre) | Test : chaque `page.tsx` de `src/app/members/[id]/` et de `src/app/clans/[clanId]/` (hors `settings/`, `coach/`, pages personnelles) a une entrée, et chaque entrée une page — sur le modèle de `ui-conformance.test.ts` |
| **2** | Service partagé `src/lib/data-coverage-service.ts` (repris de `getDataCoverage`, qui l'appelle ensuite) ; `GET /api/members/[id]/data-coverage` (`requireSameClanAsMember`, lecture seule) et `GET /api/clans/[clanId]/data-coverage` (même garde que les pages du clan, mode visiteur compris) ; cache de 5 minutes ; ajout de la fraîcheur (dernière synchronisation, analyses en attente — piste 7b de [coach-ia-pistes.md](coach-ia-pistes.md)) | Tests de contrat dans `src/lib/` ; mesure sur la vraie base en lecture seule (le Coach : 250 ms joueur, 610 ms clan) ; outil du Coach inchangé dans ses résultats |
| **3** | Composant `PageScopeNote` (« D'où viennent ces chiffres ? »), patron commun avec `CoachHelp` et le guide des tournois (classes de barre généralisées) ; props : clé du registre, période, type, carte, données du service | Rendu selon les filtres (Vitest pur sur le texte produit) ; contraste clair et sombre ; mobile replié |
| **4** | Pose en bas des 28 pages (`app-container`, après le contenu, avant le pied de page) | Test de présence du lot 1 ; e2e : réponses figées des deux routes dans `e2e/support/pages.ts`, présence et dépliage sur un échantillon de pages ; captures de référence régénérées |
| **5** | « En bref » de la vue d'ensemble replié dans la barre (D6), liens compris ; même traitement proposé pour l'annuaire, la Ligue, la lecture de zone et la carte des ressources | HTML du serveur : mots et liens inchangés (`scripts/seo-raw-html-audit.ts`) ; `structured-data.test.ts` ; e2e de la vue d'ensemble |
| **6** | Méthodologie : section « Pages d'un joueur, pages d'un clan » générée par le registre, une ancre par page ; `METHODOLOGY_UPDATED_AT` | `e2e/legal.spec.ts` ; liens des barres vers les ancres |
| **7** | Filtre de type sur les pages joueur (D5) : `matchType` dans les routes `dashboard`, `activity-heatmap`, `map-stats`, `calendar`, `drop-zones`… ; filtre dans le bandeau (`ToolbarGroup` « Type de partie », libellés `LEAGUE_MATCH_TYPE_OPTIONS`, « Tous ») ; défaut : Normal, comme aujourd'hui | Tests de route par type ; e2e des pages joueur ; bandeau docké sur mobile (`ui-conformance.test.ts`) |

Contrôles de chaque lot : `npx tsc --noEmit`, `npm run lint`, `npm run test:telemetry` (dont `tutoiement.test.ts`),
e2e des pages touchées puis suite complète sur le build si l'interface change (`E2E_PORT=3001`). Aucune écriture en
base : le chantier ne fait que lire.

## 5. Risques

- **Textes qui dérivent** des calculs : le registre est la seule source, et le test du lot 1 échoue sur une page sans
  entrée ; une règle de calcul changée sans son entrée reste possible — le registre cite pour chaque page la route ou
  le service qui la porte, à relire à chaque changement.
- **Hauteur sur mobile** : barre repliée par défaut, une ligne.
- **Coût des dates** : une lecture SQL par page ouverte, mise en cache ; jamais le bilan complet de télémétrie.
- **Mode visiteur** : les pages de clan sont publiques ; la route du clan ne doit rien dire de plus que les pages
  (pas de pseudo ni de compte, des dates et des volumes seulement).
