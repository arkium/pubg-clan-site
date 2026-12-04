# Documentation PUBG Clan Site

Index de toute la documentation technique du projet. Chaque doc décrit le comportement réel du code actuel.

**Mise à jour :** 2026-09-20 | **Stack :** Next.js 16.2.6 · React 19.2.4 · TypeScript 5 · Prisma 6.19.3 · Node 22 LTS

---

## Architecture

| Document | Contenu |
|---|---|
| [Stack](architecture/stack.md) | Tech stack, contraintes Node 22 / Next 16.x, gotchas critiques, variables d'environnement, commandes npm |
| [Data model](architecture/data-model.md) | 54 modèles Prisma par domaine, relations clés, champs métier importants, stratégie de périodes |
| [Structure du code](architecture/code-structure.md) | Organisation des dossiers, patterns page / hook / route API / service, conventions de nommage |
| [Plan application mobile](architecture/mobile-app-plan.md) | React Native vs Flutter, chantier auth (cookie → token), plan de développement par phases |
| [Référence API](architecture/api-reference.md) | Vue d'ensemble de toutes les routes API, auth requise, pertinence pour le mobile |

---

## Features

### Gestion du clan et des membres

| Document | Contenu |
|---|---|
| [Référencement (SEO)](features/seo.md) | Titres, descriptions, indexation et canoniques de toutes les pages calculés depuis le chemin (`src/lib/seo/page-seo.ts`, en-tête `x-pathname` posé par le proxy), `/sitemap.xml`, `/robots.txt`, données structurées, page 404, pages joueur en `noindex`, Google Search Console |
| [Pages légales et footer](features/pages-legales.md) | `/mentions-legales`, `/confidentialite`, `/confidentialite/demande`, `/a-propos`, publiques ; les trois premières liées depuis le footer (site et vitrine), le formulaire depuis la confidentialité ; formulaire « Retirer mes données » (table `PrivacyRequest`, alerte SuperUser, traitement manuel) ; ce que les pages affirment, vérifié contre le code |
| [Accueil](features/accueil.md) | Vitrine publique de `/` (visiteurs sans session) : compteurs, kill feed, 3 derniers Top 1, appel à rejoindre ; route publique `GET /api/home/showcase` et son cache |
| [Auth](features/auth.md) | Connexion, activation par invitation, reset mot de passe, bootstrap Owner, switch de membre, SuperUser, flux /join |
| [Clans](features/clans.md) | Structure clan, hiérarchie rôles + matrice permissions, flux /join et membres pending, sync PUBG, overview, crons |
| [Inscrire un nouveau clan](features/inscription-clan.md) | Parcours complet d'une nouvelle équipe, de la demande `/join` à la télémétrie : qui agit, où cliquer, ce que font les crons, checklist du SuperUser, limites |
| [Cycle de vie du clan d'un joueur](features/cycle-de-vie-clan.md) | Détection quotidienne des changements d'appartenance, clan technique `Ungrouped`, promotion et rétrogradation, archivage, journal des mutations, garde-fous d'exécution, propagation vers le miroir adversaire (§11) |
| [Débriefing tactique](features/debriefing.md) | Page d'un match (vue clan et tournoi) : en-tête, bande des équipes, onglets Chronologie / Replay / Escouade / Duels portés par `?tab=`, jetons de thème, données ajoutées au payload |
| [Leaderboard](features/leaderboard.md) | Calcul classement interne, périodes, periodKey, progression, badges Top performers |
| [Matchs](features/matches.md) | Modèles Match/SquadMatch/SquadMember, détection squad, sessions, stats des 13 champs API, synergies |
| [Membres et tableau de bord](features/membres.md) | Annuaire des membres (fiches, rôle, « a joué ce soir », réserve) et tableau de bord d'un joueur (une période, carte joueur, profil de jeu, cartes vers ses pages) ; décisions de cohérence, blocs déplacés |
| [Dashboard membre](features/member-dashboard.md) | PlayerStats vs MemberLifetimeStats, carrière d'un joueur, heatmap |

### Stats avancées et télémétrie

| Document | Contenu |
|---|---|
| [Awards](features/awards.md) | 11 awards fun, logique de calcul top 3, contrat API complet, formatage des valeurs |
| [Armes](features/weapons.md) | Stats armes télémétrie (MemberWeaponStats) + Weapon Mastery carrière (MemberWeaponMastery) |
| [Season stats](features/season-stats.md) | Stats ranked/normal par saison, tier, cron daily, contrats GET/POST |
| [Matchs d'un joueur](features/matchs-joueur.md) | `/members/[id]/matches` : carnet de vol — chiffres clés, chronologie paginée, barre des modes, soirées et cartes de fin de partie (débriefing, équipes, coéquipiers) ; `limit=all` |
| [Carrière PUBG d'un joueur](features/carriere-joueur.md) | `/members/[id]/stats` : plaque, états de service par mode, saisons (Cristal, palier suivant), vitrine des médailles du clan, hauts faits, fiches ; calendrier et carte Carrière du tableau de bord ; records d'une partie au maximum entre modes |
| [Armes d'un joueur](features/armes-joueur.md) | `/members/[id]/weapons` : onglets « Suivi par le site » (arme de prédilection, loadout, records, râtelier) et « Carrière PUBG » (maîtrise, niveaux d'expert) ; lancers sur la période |
| [Némésis](features/nemesis.md) | `/members/[id]/nemesis` : face-à-face et revanche, bilan, chasseurs et proies paginés, death cam ; tous les duels lus (plus de plafond à 500), duel inverse par adversaire, libellés d'armes côté serveur |
| [Joueurs](features/joueurs.md) | `/players` (menu, sous « Ligue ») : classement inter-clans des joueurs sur leurs parties de clan (podium, meilleurs par rôle Fragger / Medic / Ghost / Tireur à distance, flèches, recherche, filtre de clan, 10 lignes par page, « Mon rang ») et comparateur de deux ou trois joueurs ou moyennes de clan (radar, duels, lecture) |
| [Ligue Inter-Clans](features/ligue-clans.md) | `/clans-leaderboard` : podium en marches, fil de la ligue, titres, classement par cercle, « Mon clan » ; classements recalculés à la volée depuis les parties officielles (période précédente, soirée par soirée) |
| [Cartographie tactique](features/positions.md) | `/clans/[clanId]/stats/positions` « choisis un événement, lis la carte » : sept événements, un rendu, phase du cercle, zone chaude, rapport de force, qui … où ; `memberBreakdown` de la route |
| [Zones de drop](features/drop-zones.md) | LogParachuteLanding, normalisation xPct/yPct, contrat API ; pages clan et joueur « une question à la fois » (carte à deux lectures, épingles, spot favori, profil de saut, qui saute où) |
| [Tournois](features/tournois.md) | 4 modes de tournoi, partage des escouades mixtes, filtres de carte et de mode, page d'administration en 3 onglets, suppression sécurisée |
| [Mortier](features/mortier.md) | `/mortier` (menu, sous « Tournois ») : entraînement au réglage du mortier sur la grille de Sanhok (10 cibles par série, trois difficultés, dénivelé), « Artilleurs du clan », guide en quatre fiches ; séries enregistrées et recalculées côté serveur (table `MortarSeries`) |
| [Carte des ressources](features/carte-ressources.md) | `/carte-des-ressources` (menu) : véhicules observés dans les parties (emplacements recalculés chaque nuit) et points saisis par les joueurs (stations-service, garages, pontons, salles secrètes) — proposer, signaler, « Toujours là » ; vue SuperUser : file de validation, revérification après mise à jour PUBG, historique annulable |
| [Lecture de zone](features/lecture-de-zone.md) | `/lecture-de-zone` (menu, sous « Carte des ressources ») : ce que la ligne de vol du C-130 dit des cercles, sur toutes les parties du site — l'avion place le premier cercle, ensuite c'est le hasard (maquette recadrée sur les données réelles le 2026-10-06) — et entraînement « Où finit la zone ? » noté à chaque cercle, classement du clan (tables `ZoneReadingMatch`, `ZoneReadingSeries`) |
| [Cartes du clan](features/cartes-clan.md) | `/clans/[id]/stats/maps` : verdict, performance par carte comptée par partie d'escouade, écart aux autres clans, tendance, joueur phare ; page publique |
| [Statistiques](features/statistiques.md) | « Style de jeu du clan » (télémétrie par période : rôles, objets, synergies, coopération) et « Carrière PUBG du clan » (lifetime, sans période, engagement réel) ; décisions de cohérence, redirections |
| [Objets consommés](features/objets-consommes.md) | Soins, boosts, carburant et gadgets réellement utilisés : source `LogItemUse`, table `MemberItemUseStat`, page membre et section de « Style de jeu » |
| [Fin de zone](features/fin-de-zone.md) | Positions d'arrivée à chaque fermeture de cercle : détection des fermetures, bandes centre/bord/hors zone, biais de survie, page et rattrapage |
| [Villes et zones de combat](features/positions-villes.md) | Indicateurs de villes des tableaux de bord clan et membre : familles de métriques, rattachement des cellules aux villes, comparaison au clan, lien préfiltré, limite de données |

### Fonctionnalités sociales

| Document | Contenu |
|---|---|
| [Défis](features/challenges.md) | Modèles Challenge/Participant/Reward, 5 types, cycle de vie, routes API |
| [Rapports](features/reports.md) | Modèles Report/ReportSection, 7 types de sections, pipeline de génération, export HTML/PDF/JSON |
| [Notifications](features/notifications.md) | 5 types, préférences, 3 canaux (in-app/email/push), NotificationBell, routes API |
| [Notifications Discord](features/discord-notifications.md) | Webhooks par clan : alerte Top 1 automatique et diffusion manuelle des manches de tournoi, dédoublonnage, résilience réseau ; salon d'administration du SuperUser (demandes de clan, adhésions sans Owner, incidents du cycle de vie, demandes de confidentialité, carte des ressources, plafond et erreurs du Coach IA) |
| [Coach IA](features/coach-ia.md) | Assistant réservé aux membres connectés (tiroir, page plein écran, teaser visiteur, carte de la vitrine) : Gemini en flux côté serveur, 15 outils (13 fermés sur le clan du joueur, 2 sur les tournois publics), lexique des joueurs dans le prompt, quota horaire et budget de 2 € par compte et par mois, plafond global, page SuperUser `/settings/coach` (modèles avec « Tester », consommation, questions à relire), alertes Discord, conservation 12 mois, purge sur demande |

---

## Télémétrie

| Document | Contenu |
|---|---|
| [Vue d'ensemble](telemetry/overview.md) | Architecture, 3 modes de sync, flux de données, tables DB produites, variables d'env, statut phases |
| [Pipeline](telemetry/pipeline.md) | 5 étapes CDN→parse→persist, différence v1/v2, CLI batch, gestion erreurs, fichiers clés |
| [Parser](telemetry/parser.md) | 15 événements parsés, 5 non parsés, champs partiellement utilisés, distinction JSON brut vs agrégats |
| [Trajectoires replay](telemetry/replay-trajectories.md) | Reconstitution de l'avion de largage et du déplacement des joueurs : deux bases de temps, positions de spawn à `t=0`, sauts hors de l'avion, cercles de zone, format de piste |
| [Worker](telemetry/worker.md) | Worker séparé, queue, mémoire 512 Mo, backpressure, dead letter, **bug Readable.toWeb() Node 22** |
| [API — contrats](telemetry/api.md) | Contrats JSON des 30+ routes (clan analytics, queue management, member scope) |
| [Dashboard monitoring](telemetry/dashboard.md) | Pages dashboard/errors, métriques Prometheus, pages annexes télémétrie, améliorations restantes |
| [API PUBG](telemetry/pubg-api.md) | 11 endpoints consommés, endpoints non consommés, dictionnaires pubg-assets, contraintes CDN |
| [Assets pubg-assets](telemetry/pubg-assets.md) | Résolution icône/nom/catégorie depuis un ID télémétrie, convention `Weap`/`Proj`, sync visuel, runbook nouvelle arme |
| [Ops production](telemetry/ops.md) | Migration SQL manuelle, rollout TEL-403, backfill v1→v2, auto-cleanup, variables d'env, systemd |

---

## UI

| Document | Contenu |
|---|---|
| [Thèmes](ui/themes.md) | Tokens CSS, remapping automatique Tailwind, ThemeInitializer, règles absolues, classes utilitaires |
| [Composants](ui/components.md) | Catalogue des 10 composants UI, composants navigation, composants dashboard — props et exemples |
| [Patterns](ui/patterns.md) | Checklist nouvelle page, structure obligatoire, pattern fetch, parseurs URL, gestion états |
| [Tableaux](ui/tables.md) | Inventaire des tableaux de l'app, contrôles disponibles, patterns de tri, classes CSS partagées |

---

## Ops

| Document | Contenu |
|---|---|
| [Dev setup](ops/dev-setup.md) | Installation Windows/VSCode, Node 22 via nvm-windows, extensions VSCode, .env, multi-terminaux, problèmes courants |
| [Tests de rendu (Playwright)](ops/tests-e2e.md) | `npm run test:e2e` : bandeaux collants, période, captures ; toutes les API interceptées, aucune écriture en base |
| [Déploiement production](ops/deployment.md) | Variables d'env, build, 4 processus à démarrer, units systemd, migration DB, rollback, healthchecks |
| [Cron](ops/cron.md) | Jobs planifiés (dont `clan_lifecycle_membership_sync` et `db_maintenance`), actions manuelles, tables CronExecution et ClanLifecycleRun, pages de pilotage, variables d'env |
| [Performance de la base](ops/database-performance.md) | État mesuré de MariaDB (mémoire, requêtes lentes, index), script `db-health`, sélection du cron de résolution, recommandations en attente |
| [Paramètres admin](ops/settings.md) | Pages /settings/* — accueil Plateforme et boîte « À traiter », mise en route d'un clan, configuration, PUBG API, email, welcome, labels cartes/armes/phases, cycle de vie des clans (catégories armes supprimées le 2026-09-27) |
| [Permissions navigation](ops/nav-permissions.md) | Table NavItem en DB, CRUD depuis l'UI, rôles, ordre drag & drop inter-sections, page owner/superuser |
| [Bootstrap SuperUser](ops/superuser-bootstrap.md) | Procédure CLI pour accorder/révoquer le statut SuperUser, prérequis, matrice des droits |

---

## TODO

| Document | Contenu |
|---|---|
| [Coach IA — spécification et plan](TODO/chatbot-ia.md) | **Document de référence du chantier** (lots 0 à 8 livrés sur `feat/coach-ia` le 2026-10-24, lot 9 = tests de bout en bout et mise en production) : décisions (nom, budget de 2 € par compte et par mois, Gemini au moins cher choisi dans une liste du SuperUser), données, outils, routes, interface, page `/settings/coach`, conformité, maquettes Claude Design, tests, **plan d'implémentation à cases à cocher** (§13). Fiche : [Coach IA](features/coach-ia.md) ; charte : [section 44 de la doc UI](ui/index.html#coach-ia) |
| [Coach IA — pistes d'évolution](TODO/coach-ia-pistes.md) | Six axes (liens cliquables vers le replay et les fiches, boutons 1-clic, cohésion de l'escouade et croisements de télémétrie, benchmark face à la Ligue, chronique de soirée et records, mémoire du Coach — personnelle par compte et règles apprises) vérifiés contre le code le 2026-10-24 : ce qui existe, ce qui manque, effort, risques, ordre conseillé ; §7 : outils manquants d'après les 128 questions réelles (relevé du 2026-10-27 — coéquipiers en tête) |
| [« D'où viennent ces chiffres ? » — aide des pages](TODO/aide-des-pages.md) | Implémenté le 2026-10-27 : barre repliée en bas des 11 pages joueur et 17 pages de clan (période, parties comptées, source, date de départ des données), registre `src/lib/page-scope-entries.ts` partagé avec la Méthodologie, dates du service de `getDataCoverage`, « En bref » replié plutôt que caché, filtre de type sur 4 pages joueur ; ce qui reste (agrégats sans type) et écarts relevés en chemin (§0) |
| [Page « Cartes » du clan — brief](TODO/cartes-clan.md) | Refonte de la page heatmap-kills (livrée le 2026-10-23, fiche : [Cartes du clan](features/cartes-clan.md)) : constat, données par partie d'escouade (chiffres réels), règles, accès et liens, prompt Claude Design |
| [Place d'une partie partagée](TODO/place-partie-partagee.md) | Défaut relevé le 2026-10-27 : une partie partagée par plusieurs clans suivis ne garde que la place du clan qui l'a créée — 6 % de places fausses depuis le 1er octobre, Top 1 en trop ou manqués (Ligue, pages, alertes Discord, Coach). **Corrigé le 2026-10-27** (non déployé) : place = celle des membres actifs (`clanPlacementOf`, `CLAN_PLACEMENT_SQL`), contrôle statique, inventaire, mesures avant / après, recalculs à lancer (`scripts/recalc-shared-placement.ts`) |
| [Synchronisation des parties toutes les 30 minutes](TODO/synchro-parties-30-min.md) | Alerte Top 1 Discord 2,3 h après la partie en médiane (2026-10-27) : file PUBG pleine, deux appels limités par membre et `matches/{id}` en file alors que PUBG ne le limite pas. Implémenté (non déployé) : lecture par lots de 10, `matches/{id}` hors file, priorités, carrière toutes les 4 h avec rattrapage, délai affiché sur la page Discord, mesure `scripts/measure-sync-latency.ts` ; réglage à changer après déploiement |
| [Zones d'impact — statistiques de période et progression hebdomadaire](TODO/zones-d-impact.md) | Plan du 2026-10-29, implémenté le 2026-10-30 (non déployé, migration à appliquer) : les zones d'impact (tête, torse, bassin, bras, jambes), écrites par joueur et par partie depuis le 2026-09-13, deviennent une statistique de période — table `MemberBodyZoneStats` remplie par la passe d'agrégats existante (semaine précédente recalculée le lundi et le mardi), clan = somme des membres actifs, série des 8 dernières semaines, seuils 30 / 100 touches ; sections « Zones d'impact » des deux pages Style de jeu (`BodyZonePanel` partagé avec le débriefing), outil `getBodyZones` du Coach ; rattrapage `scripts/backfill-body-zone-stats.ts` (simulation par défaut) et contrôle `scripts/check-body-zone-stats.ts` |
| [Fraîcheur des parties — indicateur et alertes](TODO/fraicheur-des-parties.md) | Plan du 2026-10-28, implémenté le 2026-10-30 (non déployé) : la synchronisation mesure elle-même le délai fin de partie → site (médiane 15 min, 90 % sous 27 min depuis le 2026-10-27), la marge d'un tour et les tours sautés, résumé de 24 h dans `AppConfig` ; bloc « Fraîcheur des parties » sur `/settings/cron`, ligne « Quota » sur `/settings/pubg-api` (91 % du plafond), alerte « À traiter » et Discord aux seuils ; lot 6 (2026-10-29) : échecs PUBG classés (les 404 « partie pas encore publiée » ne rougissent plus la grille de /settings/pubg-api), parties en attente retentées au tour suivant et parties perdues signalées ; tests et contrôles après déploiement |
| [Power score : bots et esprit d’équipe](TODO/score-bots-equipe.md) | Codé le 2026-12-03, éteint par défaut : parties à beaucoup de bots comptées 60 % ou 50 %, catégorie « Équipe » (places tenues, réanimations, assists) et son effet de ± 10 % sur le Power score, formule squad / trio / duo étudiée, mesures et simulations sur novembre, **étapes de mise en service** (§9) |
| [Inventaire du reste à faire](TODO/inventaire-2026-10-20.md) | Relevé du 2026-10-20 de tous les documents `TODO/`, contrôlé contre le code : petits correctifs traités, chantiers restants, actions de production, décisions en attente, documents en retard |
| [Points à faire](TODO/todo.md) | Tâches restantes classées P1/P2/P3, idées de comparaison inter-clans, suggestions de stats et fonctionnalités |
| [Annuaire des joueurs](TODO/players.md) | Onglet « Joueurs » de `/settings/clans` (implémenté le 2026-09-25) : statuts de suivi, filtres, mesures de coût, tests |
| [Arrêt de suivi d'un clan](TODO/clan-archive.md) | Archivage d'un clan, même vide (implémenté le 2026-09-25) : sort des membres, réactivation, clans refusés, effets sur le cron et `/join` |
| [Bandeaux collants et période](TODO/sticky.md) | Spec de cohérence des pages joueurs : bandeau `DockingToolbar` unique, contrôle de période partagé (« Tous », calendaire), inventaire et phases, tests et documentation — **implémentée le 2026-09-26** |
| [Sous-domaine par clan](TODO/chickendinnerfr.md) | Spec : `<clan>.chickendinner.fr` redirige vers la vue d'ensemble du clan (en service depuis le 2026-10-31) ; champ `Clan.subdomain` unique, certificat wildcard, redirection dans le proxy sans Prisma ; sous-domaine persistant étudié, non planifié (§9) |
| [Liens courts](TODO/url-masking.md) | Spec : `/m/<match>`, `/t/<tournoi>` et `/j/<joueur>` redirigent vers les adresses canoniques (cuid tel quel, sans migration) ; clan d'un match partagé ; liens des embeds Discord fabriqués par le cron |
| [Refonte UI](TODO/refonte-ui.md) | Spec : look cohérent des pages joueurs — accent unique pour les états actifs, rangs en médailles SVG, tri au clic sur l'en-tête, podium et distinctions, liste mobile ; `dark:` et hauteurs conservés. Fiches : [composants-refonte.md](ui/composants-refonte.md) |
| [GEO & SEO — propositions](TODO/geo-seo-propositions.md) | Vérification du contrôle GEO/SEO reçu ([geo-seo.md](TODO/geo-seo.md)) : Search Console (438 pages pas encore explorées), `robots.txt` qui bloque `/api/` au rendu de Google, HTML initial sans contenu (cause racine GEO), en-têtes de sécurité, doublon `www`, plan par lots et décisions du 2026-10-18 |

---

## Archive

Les 43 fichiers de l'ancienne documentation sont conservés dans [archive/](archive/) et ne sont plus maintenus. Ils servent de référence historique uniquement.

---

## Parcours de lecture recommandés

### Nouveau développeur sur le projet
1. [Stack](architecture/stack.md) — comprendre les contraintes techniques
2. [Structure du code](architecture/code-structure.md) — savoir où trouver quoi
3. [Data model](architecture/data-model.md) — comprendre les données
4. [Patterns UI](ui/patterns.md) — savoir comment créer une page

### Comprendre une feature
- Classement → [Leaderboard](features/leaderboard.md)
- Matchs clan → [Matchs](features/matches.md) puis [Dashboard membre](features/member-dashboard.md)
- Armes / Précision → [Armes](features/weapons.md) + [Parser](telemetry/parser.md)
- Awards → [Awards](features/awards.md)
- Season ranked → [Season stats](features/season-stats.md)
- Zones de drop / pression au drop → [Zones de drop](features/drop-zones.md)

### Travailler sur la télémétrie
1. [Vue d'ensemble](telemetry/overview.md) — architecture générale
2. [Pipeline](telemetry/pipeline.md) — comment les données circulent
3. [Parser](telemetry/parser.md) — quels événements sont exploités
4. [Worker](telemetry/worker.md) — comment le worker tourne et ses contraintes mémoire
5. [API](telemetry/api.md) — contrats des routes

### Mettre en production
1. [Ops production](telemetry/ops.md) — migration SQL, rollout, backfill
2. [Déploiement](ops/deployment.md) — variables, processus, systemd
3. [Dashboard monitoring](telemetry/dashboard.md) — surveiller après déploiement

### Mettre en place l'environnement de développement
1. [Dev setup](ops/dev-setup.md) — Node 22, VSCode, MySQL local, .env, multi-terminaux

### Ajouter un composant / une page
1. [Composants](ui/components.md) — vérifier si le composant existe déjà
2. [Patterns](ui/patterns.md) — structure obligatoire et checklist
3. [Thèmes](ui/themes.md) — règles de couleurs et tokens

---

## Points critiques à ne jamais oublier

- **Node 24 interdit** — le script `predev` bloque, utiliser Node 22 LTS
- **`Readable.toWeb()` interdit** — bug V8 Fatal Error sur Node 22, voir [Worker](telemetry/worker.md)
- **`params` est une Promise** dans Next.js 16 — toujours `await params`
- **Ne pas lancer `prisma migrate deploy`** en production — risque de conflit de checksum
- **Ne jamais hardcoder `bg-white` ou `border-gray-200`** — passer par les tokens CSS
- **Migrations SQL manuelles** sur `smk.arkium.group:3306` — runbook dans [Ops production](telemetry/ops.md)
