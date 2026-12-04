# Power score : tenir compte des bots et de l'esprit d'équipe

> ✅ **Codé le 2026-12-03** (branche `feat/score-bots-equipe`), **éteint par défaut** : rien ne change en ligne avant que le
> SuperUser ouvre les règles. Reste à faire : §9 (mise en service). Suite de [score.md](score.md) ; référence :
> [ligue-clans.md](../features/ligue-clans.md) §1 ter.

## 1. En bref

| Sujet | Aujourd'hui | Proposition |
|---|---|---|
| **Bots** | Un Top 1 contre 50 bots vaut un Top 1 sans bot | Une partie avec beaucoup de bots compte moins (60 % ou 50 %) |
| **Esprit d'équipe** | Absent de la Ligue | Une **7e catégorie « Équipe »**, notée de 0 à 100, qui fait aussi varier le Power score de ± 10 % au plus |
| **Placement** | 45 % du Power score | Ne rien changer : garder le coefficient 250 |
| **Activité, régularité** | Activité affichée, régularité absente | Les afficher, sans les mettre dans le Power score |

Les six catégories actuelles (Power, Placement, Win rate, Dégâts, Kills, Knocks) restent.

## 2. La demande

Un joueur a fait cinq remarques. Voici ce qui existe déjà et ce qui manque :

| Remarque | Ce qui existe | Ce qui manque |
|---|---|---|
| **Placement et survie** : garder un poids fort | 45 % du Power score ; catégories Placement et Win rate | Le taux de top 10 existe dans le comparateur, pas dans la Ligue |
| **Jeu collectif** : équipes complètes, assists, réanimations | Comparateur : axe « Teamplay » du radar et part des duos, trios, squads. Style de jeu du clan : rôle Medic, synergies | **Rien dans la Ligue ni dans le Power score** |
| **Bots** : un lobby facile ne vaut pas un lobby difficile | Nombre de bots enregistré pour chaque partie | **Rien dans le Power score.** Le niveau réel des adversaires humains n'est pas connu |
| **Activité** : ne pas la confondre avec le niveau | Parties et joueurs actifs affichés ; minimum de parties pour être classé | Rien : jouer plus ne rapporte déjà pas de points |
| **Régularité** | Rien | Une mesure à afficher (§6) |

Il a aussi envoyé une formule qui multiplie le score selon le nombre de joueurs du clan (squad × 1,15, trio × 1,05,
duo × 0,95). Elle est étudiée au §4.

**Son ressenti sur les combats est juste, mais pas à cause des kills.** Parts du Power score en novembre :
placement 45 %, **dégâts 50 %**, kills 3 %, knocks 2 %.

## 3. Les bots

### Ce que disent les chiffres

Parties Normal des 60 derniers jours (34 878 résultats de clan). Chaque clan est comparé à ses propres parties à moins
de 10 bots, dans le même mode :

| Bots | Top 1 obtenus | Top 1 habituels | Kills | Dégâts | Score brut |
|---|---|---|---|---|---|
| 10 à 19 | 8,0 % | 6,7 % | × 1,06 | × 1,04 | × 1,06 |
| 20 à 39 | 14,7 % | 5,6 % | × 1,59 | × 1,37 | × 1,66 |
| 40 à 49 | 16,4 % | 4,0 % | × 2,01 | × 1,63 | × 1,85 |
| 50 et plus | 19,1 % | 5,5 % | × 2,31 | × 1,77 | × 1,97 |

- Moins de 20 bots : presque aucun effet, et c'est le cas de **89 %** des parties.
- 20 bots et plus : 11 % des parties, mais **26 % des Top 1**.
- Tout monte (place, kills, dégâts) : corriger la place seule ne suffit pas.

### La règle proposée

Toute la partie (place, dégâts, kills, knocks) est multipliée :

| Bots | La partie compte pour |
|---|---|
| Moins de 20, ou nombre inconnu | 100 % |
| 20 à 39 | 60 % |
| 40 et plus | 50 % |

- Les pourcentages viennent des mesures : une partie qui rapporte 1,85 à 1,97 fois trop compte pour moitié.
- La règle s'applique aussi au score moyen de la ligue.
- **Normal seulement** : aucun bot en Ranked, environ 91 par partie en Casual, rarement en Custom.
- Parties, Top 1 et win rate affichés ne changent pas.
- **Pas de classement « bots »** : un clan ne choisit pas ses adversaires. On affiche plutôt, par clan, la part de ses
  parties à 20 bots et plus. Mot à utiliser : « parties plus faciles », jamais « pénalité ».

### Limites

- L'heure compte peut-être aussi : il y a surtout des bots entre 3 h et 8 h (heure de Paris), et en duo FPP.
- Le nombre de bots manque pour 3 % des parties de l'historique, surtout avant août 2026.
- La taille du lobby (64 ou 100) n'est pas enregistrée : on compte en nombre de bots, pas en pourcentage.

## 4. La formule de l'image (squad × 1,15, trio × 1,05, duo × 0,95)

**L'idée de départ est vraie.** À clan égal, en mode squad et avec moins de 20 bots (25 clans) :

| Membres du clan présents | Top 1 | Score brut moyen |
|---|---|---|
| 2 | 4,8 % | 782 |
| 3 | 6,0 % | 1 036 |
| 4 | **8,3 %** | **1 369** |

**Mais la formule ne convient pas :**

1. **Elle compte deux fois la même chose.** Le score additionne les dégâts et kills des membres présents : à quatre, il
   est déjà 1,75 fois plus haut qu'à deux. Environ 80 % de cet écart vient de cette addition, le reste de la place.
2. **Elle pénalise un vrai duo.** En mode duo, deux membres du clan forment une équipe complète : 15 % des parties.
3. **Elle mesure la présence, pas l'entraide.** Quatre joueurs qui ne se relèvent jamais ont le bonus maximum.
4. **« Trio » n'est pas un mode PUBG.** C'est un squad avec trois membres du clan ; le site ne sait pas si la quatrième
   place était vide ou prise par un inconnu.

Effet simulé sur novembre : entre × 0,95 et × 1,05 selon les clans (aucun n'approche 1,15), top 4 inchangé, 2 clans sur
37 bougent d'au moins 5 places.

## 5. L'esprit d'équipe : la catégorie « Équipe »

### Le constat

La part d'équipes complètes d'un clan n'a **aucun lien** avec son Power score (corrélation 0,05). Le joueur a raison :
la Ligue ne dit rien de la cohésion.

### L'indice, de 0 à 100

| Mesure | Question | Poids | Lien avec le Power score |
|---|---|---|---|
| **Places tenues par le clan** | Joue-t-on ensemble ? 4 sur 4 en squad = 100 %, 2 sur 4 = 50 %, 2 sur 2 en duo = 100 % | 50 % | 0,06 (aucun) |
| **Réanimations par mise à terre subie** | Relève-t-on les siens ? | 30 % | 0,64 (fort) |
| **Assists par kill** | Tire-t-on ensemble sur la même cible ? | 20 % | 0,26 (faible) |

- Chaque mesure est notée de 0 à 100 par rapport aux autres clans classés, comme les scores de la page Joueurs.
- Peu de parties : l'indice est ramené vers 50, avec le même M = 20 que le Power score.
- On n'utilise pas le nombre brut d'assists ou de réanimations : il suit surtout le niveau (lien de 0,72 à 0,75 avec le
  Power score). L'ajouter reviendrait à compter le niveau deux fois.

**Résultat sur novembre** : 1 La_Fistiniere (88), 2 Aurore_Funeste (74), 3 Les-Ratz (73), 4 Les_visiteurs (73),
5 LesTetesBrulees (69). Aurore_Funeste est 25e et LesTetesBrulees 36e au Power score : la catégorie met bien en avant
d'autres clans. Le lien global avec le Power score est de 0,45.

### Dans le Power score

```
Score d'une partie = (placement × 250 + dégâts + kills × 10 + knocks × 5) × coefficient bots
Score du clan      = moyenne de ses parties, rapprochée du score moyen de la ligue (M = 20, inchangé)
Power score        = score du clan × facteur équipe
Facteur équipe     = de 0,90 (indice 0) à 1,10 (indice 100) ; 1,00 à l'indice 50
```

### Effet simulé sur novembre (37 clans classés)

| Règle | Clans qui changent de rang | D'au moins 5 places | Écart moyen |
|---|---|---|---|
| Bots seuls | 30 | 9 | 3,3 places |
| Bots + équipe ± 5 % | 29 | 11 | 3,5 places |
| **Bots + équipe ± 10 %** (proposé) | 30 | 15 | 3,6 places |
| Bots + équipe ± 15 % | 29 | 15 | 3,8 places |

- Dans tous les cas, le top 4 ne bouge pas : La_Fistiniere, Les-Ratz, LaBagarre, Shootallhaters.
- **Par rapport à « bots seuls », ± 10 % déplace 22 clans, aucun d'au moins 5 places** : l'équipe nuance le classement
  sans l'écraser.
- Bots + ± 10 %, plus fortes baisses : FRENCH_REPUBLIC 12 → 30, LaTeamFrance 7 → 15, ONCRAINTDEGUN 13 → 20.
- Plus fortes hausses : LesGenies 33 → 25, Les_visiteurs 17 → 11, BOFTEAM 19 → 13, teambaguette 22 → 16,
  Aurore_Funeste 25 → 19.

### Limites

- Une partie n'entre dans la Ligue qu'à partir de deux membres du clan : un duo vaut toujours 100 % des places, un squad
  au moins 50 %. Les clans qui jouent beaucoup en duo partent donc avec une bonne note de places.
- Les réanimations et assists donnés à un inconnu comptent aussi.
- La mise à terre subie vient de la télémétrie : disponible pour 99 % des parties de novembre, mais après l'import.

## 6. Le reste

- **Placement : garder 250.** [score.md](score.md) proposait environ 170 pour viser 40 %. Avec la règle des bots, le
  placement pèse 44,6 % à 250 et 35,3 % à 170. La cible est 35 à 45 % : 250 y entre, et le joueur demande un poids fort.
- **Régularité : à afficher, pas à compter.** Écart moyen du score d'une semaine à l'autre : de 5 % à 42 %. Le clan le plus
  régulier (LesTetesBrulees) est 36e : on peut être régulier à un niveau modeste. Les clans qui jouent peu paraissent
  aussi plus irréguliers.
- **Activité : rien à faire**, elle est déjà séparée du niveau.
- **Niveau réel des adversaires humains** : pas de donnée fiable, hors périmètre.

## 7. Décisions

Accord du 2026-12-03 : « implémenter selon ta proposition ». Chaque règle s'ouvre séparément sur /settings/league.

| # | Question | Réponse |
|---|---|---|
| 1 | Règle des bots 100 / 60 / 50 % ? | Oui, à ouvrir |
| 2 | Catégorie « Équipe » dans « Classer par » ? | Oui, à ouvrir |
| 3 | L'équipe compte-t-elle dans le Power score, et de combien ? | Oui, ± 10 %, réglable (0 % = éteint) |
| 4 | Garder le coefficient de placement à 250 ? | Oui |
| 5 | Afficher la régularité ? | Plus tard |

## 8. Plan — fait le 2026-12-03

**Lot 1 — Données**
- [x] `SquadMatch.botCount`, écrit à l'import ; migration `20261203180000_add_league_bots_and_knocks_taken`
- [x] `SquadMember.knocksTaken`, écrit à l'analyse de la télémétrie
- [x] `loadLeagueRows` : mode PUBG, membres présents, assists, réanimations, bots, mises à terre
- [x] Rattrapage : `scripts/backfill-league-bots-team.ts` (simulation par défaut)

**Lot 2 — Calcul** (`src/lib/clan-league.ts`, une seule formule sur tout le site)
- [x] Part comptée selon les bots, indice Équipe, facteur équipe ; même règle pour la période, la période précédente et le
  fil de la ligue
- [x] Tests. **Ancien et nouveau calcul comparés sur les vraies parties, réglages par défaut : 679 scores, aucune
  différence**

**Lot 3 — Réglages et aperçu** (`/settings/league`)
- [x] Cartes « Parties pleines de bots » et « Esprit d'équipe », boutons « Valeurs proposées », aperçu avant / après

**Lot 4 — Page publique**
- [x] Catégorie « Équipe », part de parties pleines de bots
- [x] « Comment c'est calculé ? », Méthodologie, Coach IA, [ligue-clans.md](../features/ligue-clans.md), e2e

## 9. Mise en service (à faire par le SuperUser)

**Dans cet ordre.** Ouvrir les règles avant le rattrapage fausserait les scores : les anciennes parties, sans nombre de bots,
compteraient en entier.

- [ ] 1. **Déployer** : `deploy.sh` applique la migration (deux colonnes ajoutées instantanément), puis construit le site
- [ ] 2. **Vérifier** que le classement n'a pas bougé
- [ ] 3. **Simuler le rattrapage** : `npx tsx scripts/backfill-league-bots-team.ts`
- [ ] 4. **Lancer le rattrapage** : la même commande avec `--apply` (écrit dans la base)
- [ ] 5. **Regarder l'aperçu** : /settings/league → « Valeurs proposées » dans chaque carte. Le comparer au §5
- [ ] 6. **Enregistrer** : les bots d'abord, l'équipe ensuite, par exemple
- [ ] 7. **Prévenir les clans** : FRENCH_REPUBLIC et LaTeamFrance perdraient le plus de places (§5)
- [ ] 8. Une fois l'équipe ouverte, compléter les deux textes qui citent les termes du score : `HomeShowcase.tsx` et
  `page-seo.ts` (« placement, dégâts, kills et knocks »)

**Revenir en arrière** : /settings/league → 100 % partout, catégorie fermée, « Enregistrer ». Aucun déploiement.

## 10. Origine des chiffres

Base de production, lecture seule, 2026-12-03. Parties Normal, membres actifs, place de `loadLeagueRows`. Bots et équipes :
60 derniers jours. Simulations : novembre 2026, réglages par défaut (les seuls en service ce jour-là), minimum 15 parties.
« Lien » = corrélation entre clans : 0 = aucun, 1 = total. Scripts jetables ; `scripts/measure-league-score.ts` donne
désormais les bots et l'indice Équipe de chaque clan (après la migration).
