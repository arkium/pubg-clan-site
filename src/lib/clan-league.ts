import { sessionDateOf } from '@/lib/match-sessions'
import type { StandardPeriod } from '@/lib/period'
import type { ClanMatchTypeFilter } from '@/types/squad-matches'

/**
 * Ligue Inter-Clans (`/clans-leaderboard`, docs/features/ligue-clans.md) : classements recalculés depuis les parties
 * d'un type donné, à n'importe quelle date — période en cours, période précédente (flèches, meilleure remontée), soirée
 * par soirée (fil de la ligue). Même règle que le comparateur : seules comptent les parties avec au moins un membre
 * actif du clan, et seules les stats de ses membres actifs. Module pur, testé par `clan-league.test.ts`.
 *
 * Power score (docs/TODO/score.md, 2026-10-04) : score brut (placement, dégâts, kills, knocks moyens) pondéré par le
 * volume — `priorMatches` parties fictives au niveau moyen de la ligue — et classement réservé aux clans qui ont joué
 * `minMatches` parties sur la période. Tous ces paramètres forment `LeagueSettings` : valeurs par défaut ci-dessous,
 * réglées par le SuperUser sur /settings/league (`league-settings-service.ts`, docs/features/ligue-clans.md §5).
 *
 * Bots et esprit d'équipe (docs/TODO/score-bots-equipe.md, 2026-12-03) : une partie Normal à beaucoup de bots compte
 * moins (`botGamePercent`) et l'indice Équipe, de 0 à 100, fait varier le Power score (`teamFactor`). Les deux sont
 * **neutres par défaut** : le SuperUser les active.
 */

// ── Réglages ────────────────────────────────────────────────────────────────────────────────────

export type LeagueSettings = {
  /** Points par place finale (index 0 = 1re place) ; au-delà de la liste, 0. */
  placementPoints: number[]
  /** Coefficients du score brut. */
  placementWeight: number
  damageWeight: number
  killWeight: number
  knockWeight: number
  /** M : parties fictives au niveau moyen de la ligue ajoutées à chaque clan (peu de parties → score proche de la moyenne). */
  priorMatches: number
  /** Parties minimum pour être classé, par type de partie et par période ; en dessous, « En qualification ». */
  minMatches: Record<LeagueMatchType, Record<StandardPeriod, number>>
  /** Minimum de parties pour un titre à la moyenne (plus gros dégâts, machine à knocks). */
  titleMinMatches: number
  /** Dernier rang « Dans la zone » ; au-delà, blue zone. Le podium reste 1 à 3. */
  zoneEnd: number
  /** Parties plus faciles (Normal seulement) : à partir de `botLowMin` bots, la partie compte pour `botLowPercent` %… */
  botLowMin: number
  botLowPercent: number
  /** … et à partir de `botHighMin` bots, pour `botHighPercent` %. 100 % partout : règle éteinte. */
  botHighMin: number
  botHighPercent: number
  /** Catégorie « Équipe » affichée et indice Équipe calculé. */
  teamEnabled: boolean
  /** Effet de l'indice sur le Power score, en % : 10 → de 0,90 à 1,10 ; 0 → catégorie seule. */
  teamAmplitude: number
  /** Poids des trois mesures de l'indice : places tenues par le clan, réanimations, assists. */
  teamSeatsWeight: number
  teamReviveWeight: number
  teamAssistWeight: number
}

const SAME_THRESHOLDS: Record<StandardPeriod, number> = { week: 5, month: 15, all: 30 }

/** Valeurs de docs/TODO/score.md (2026-10-04) : la ligue sans réglage enregistré. */
export const DEFAULT_LEAGUE_SETTINGS: LeagueSettings = {
  placementPoints: [10, 6, 5, 4, 3, 2, 1, 1],
  placementWeight: 250,
  damageWeight: 1,
  killWeight: 10,
  knockWeight: 5,
  priorMatches: 20,
  minMatches: {
    official: { ...SAME_THRESHOLDS },
    competitive: { ...SAME_THRESHOLDS },
    casual: { ...SAME_THRESHOLDS },
    custom: { ...SAME_THRESHOLDS },
  },
  titleMinMatches: 3,
  zoneEnd: 8,
  botLowMin: 20,
  botLowPercent: 100,
  botHighMin: 40,
  botHighPercent: 100,
  teamEnabled: false,
  teamAmplitude: 0,
  teamSeatsWeight: 50,
  teamReviveWeight: 30,
  teamAssistWeight: 20,
}

/** Valeurs mesurées et proposées (docs/TODO/score-bots-equipe.md §3 et §5), à appliquer en un clic sur /settings/league. */
export const PROPOSED_BOT_RULE = { botLowMin: 20, botLowPercent: 60, botHighMin: 40, botHighPercent: 50 } satisfies Partial<LeagueSettings>
export const PROPOSED_TEAM_RULE = {
  teamEnabled: true,
  teamAmplitude: 10,
  teamSeatsWeight: 50,
  teamReviveWeight: 30,
  teamAssistWeight: 20,
} satisfies Partial<LeagueSettings>

// ── Bots ────────────────────────────────────────────────────────────────────────────────────────

type BotRule = Pick<LeagueSettings, 'botLowMin' | 'botLowPercent' | 'botHighMin' | 'botHighPercent'>

/** La règle des bots change quelque chose : au moins un palier sous 100 %. */
export const botRuleActive = (settings: BotRule) => settings.botLowPercent < 100 || settings.botHighPercent < 100

/** Part d'une partie qui compte, en % : 100 sous le premier palier, ou si le nombre de bots est inconnu. */
export function botGamePercent(bots: number | null | undefined, settings: BotRule = DEFAULT_LEAGUE_SETTINGS): number {
  if (bots === null || bots === undefined || bots < settings.botLowMin) return 100
  return bots < settings.botHighMin ? settings.botLowPercent : settings.botHighPercent
}

// ── Équipe ──────────────────────────────────────────────────────────────────────────────────────

/** Places d'une équipe selon le mode PUBG (`duo-fpp`, `esports-squad`…) ; `null` : pas un mode d'équipe (solo, TDM…). */
export function teamCapacity(gameMode: string | null | undefined): number | null {
  if (!gameMode) return null
  if (gameMode.includes('squad')) return 4
  return gameMode.includes('duo') ? 2 : null
}

/** Ce que l'indice Équipe d'un clan mesure ; `null` : pas de donnée (mesure neutre, 50). */
export type LeagueTeam = {
  /** 0 à 100 ; 50 = dans la moyenne des clans classés. */
  index: number
  /** Part des places de l'équipe tenues par des membres du clan (0 à 1). */
  seats: number | null
  /** Réanimations par mise à terre subie, sur les parties analysées. */
  reviveRate: number | null
  assistsPerKill: number | null
}

/**
 * Note de 0 à 100 d'une valeur parmi les autres : 0 pour la plus basse, 100 pour la plus haute, à égalité la même note.
 * Seule de son espèce, ou sans valeur : 50.
 */
export function percentileOf(value: number | null, all: ReadonlyArray<number | null>): number {
  if (value === null) return 50
  const known = all.filter((entry): entry is number => entry !== null)
  if (known.length <= 1) return 50
  const below = known.filter((entry) => entry < value).length
  const equal = known.filter((entry) => entry === value).length
  return ((below + (equal - 1) / 2) / (known.length - 1)) * 100
}

/** Multiplicateur du Power score : 1 à l'indice 50, ± `teamAmplitude` % à 0 et 100. Neutre sans catégorie Équipe. */
export function teamFactor(index: number | null, settings: Pick<LeagueSettings, 'teamEnabled' | 'teamAmplitude'> = DEFAULT_LEAGUE_SETTINGS): number {
  if (!settings.teamEnabled || index === null) return 1
  return 1 + (settings.teamAmplitude / 100) * ((index - 50) / 50)
}

export function placementPoints(placement: number, scale: readonly number[] = DEFAULT_LEAGUE_SETTINGS.placementPoints) {
  return Number.isInteger(placement) && placement >= 1 && placement <= scale.length ? scale[placement - 1] : 0
}

type ScoreWeights = Pick<LeagueSettings, 'placementWeight' | 'damageWeight' | 'killWeight' | 'knockWeight'>

/** Score brut : points de placement moyens × 250 + dégâts moyens + kills moyens × 10 + knocks moyens × 5 (par défaut). */
export function clanRawScore(
  input: { avgPlacementPoints: number; avgDamage: number; avgKills: number; avgKnocks: number },
  weights: ScoreWeights = DEFAULT_LEAGUE_SETTINGS
): number {
  return (
    input.avgPlacementPoints * weights.placementWeight +
    input.avgDamage * weights.damageWeight +
    input.avgKills * weights.killWeight +
    input.avgKnocks * weights.knockWeight
  )
}

/** Part de chaque terme dans un score brut (0 à 1) : sert à viser 35 à 45 % pour le placement. */
export function scoreShares(input: { avgPlacementPoints: number; avgDamage: number; avgKills: number; avgKnocks: number }, weights: ScoreWeights = DEFAULT_LEAGUE_SETTINGS) {
  const terms = {
    placement: input.avgPlacementPoints * weights.placementWeight,
    damage: input.avgDamage * weights.damageWeight,
    kills: input.avgKills * weights.killWeight,
    knocks: input.avgKnocks * weights.knockWeight,
  }
  const total = terms.placement + terms.damage + terms.kills + terms.knocks
  const share = (value: number) => (total > 0 ? value / total : 0)
  return { placement: share(terms.placement), damage: share(terms.damage), kills: share(terms.kills), knocks: share(terms.knocks) }
}

/**
 * Power score — la seule formule du site : (n × score brut + M × score moyen de la ligue) / (n + M), n = parties du clan,
 * fois le facteur équipe (`teamFactor`, 1 par défaut). Avec peu de parties, le score reste proche de la moyenne ; plus un
 * clan joue, plus son propre niveau pèse.
 */
export function clanPowerScore(
  input: { matches: number; rawScore: number; leagueScore: number; teamIndex?: number | null },
  settings: Pick<LeagueSettings, 'priorMatches' | 'teamEnabled' | 'teamAmplitude'> = DEFAULT_LEAGUE_SETTINGS
): number {
  const prior = settings.priorMatches
  if (input.matches + prior === 0) return 0
  return ((input.matches * input.rawScore + prior * input.leagueScore) / (input.matches + prior)) * teamFactor(input.teamIndex ?? null, settings)
}

// ── Types de partie ─────────────────────────────────────────────────────────────────────────────

/** Types de partie de la ligue (sélecteur de la page) : pas de « Tous », chaque type a son classement. */
export type LeagueMatchType = Exclude<ClanMatchTypeFilter, 'all'>

/** `short` : libellé du sélecteur segmenté sur mobile ; `noun` : « sans partie … » dans les phrases. */
export const LEAGUE_MATCH_TYPE_OPTIONS: Array<{ value: LeagueMatchType; label: string; short: string; noun: string; hint: string }> = [
  { value: 'official', label: 'Normal', short: 'Normal', noun: 'normale', hint: 'parties officielles (matchmaking normal)' },
  { value: 'competitive', label: 'Ranked', short: 'Ranked', noun: 'Ranked', hint: 'parties classées (Ranked)' },
  { value: 'casual', label: 'Casual', short: 'Casual', noun: 'casual', hint: 'parties casual, lobbies de bots compris' },
  { value: 'custom', label: 'Tournois / Custom', short: 'Tournois', noun: 'de tournoi ou custom', hint: 'parties personnalisées, tournois compris' },
]

/**
 * Filtre « Type de partie » des pages qui proposent aussi « Tous » (vue d'ensemble et classement d'un clan, pages
 * joueur) : les libellés courts de la Ligue, un seul vocabulaire sur tout le site (« Normal », jamais « Officiel » —
 * docs/TODO/aide-des-pages.md §0, f), et Ranked partout où « Tous » le compte.
 */
export const MATCH_TYPE_FILTER_OPTIONS: ReadonlyArray<{ value: ClanMatchTypeFilter; label: string }> = [
  ...LEAGUE_MATCH_TYPE_OPTIONS.map((option) => ({ value: option.value, label: option.short })),
  { value: 'all', label: 'Tous' },
]

/** Valeurs de `SquadMatch.matchType` couvertes par chaque type (même règle que `matchTypeMatchesFilter`). */
export function leagueMatchTypeValues(matchType: LeagueMatchType): string[] {
  if (matchType === 'casual') return ['casual', 'airoyale']
  return [matchType]
}

export function parseLeagueMatchType(value: string | null): LeagueMatchType {
  return LEAGUE_MATCH_TYPE_OPTIONS.some((option) => option.value === value) ? (value as LeagueMatchType) : 'official'
}

export const leagueMatchTypeOption = (matchType: LeagueMatchType) =>
  LEAGUE_MATCH_TYPE_OPTIONS.find((option) => option.value === matchType) ?? LEAGUE_MATCH_TYPE_OPTIONS[0]

// ── Classement ──────────────────────────────────────────────────────────────────────────────────

/** Une partie d'un clan : stats cumulées de ses membres actifs présents. */
export type LeagueMatchRow = {
  clanId: number
  matchId: string
  createdAt: Date
  placement: number
  damage: number
  kills: number
  knocks: number
  /** Bots du lobby ; `null` : inconnu, ou type de partie hors de la règle des bots (Normal seulement). */
  bots?: number | null
  /** Indice Équipe : mode PUBG, membres actifs présents, assists. */
  gameMode?: string | null
  members?: number
  assists?: number
  /** Réanimations et mises à terre subies des membres dont la partie est analysée ; `null` : partie pas analysée. */
  revives?: number | null
  knocksTaken?: number | null
}

export type LeagueClan = { clanId: number; name: string; tag: string; imageUrl: string | null }

export type LeagueStanding = LeagueClan & {
  matches: number
  wins: number
  winRate: number
  /** Points de placement moyens (barème `PLACEMENT_POINTS`). */
  avgPlacementPoints: number
  avgDamage: number
  avgKills: number
  avgKnocks: number
  /** Score brut du clan (parties à bots déjà réduites), avant la pondération par le volume. */
  rawScore: number
  powerScore: number
  /** Rang au Power score (1 = premier), parmi les clans classés. */
  rank: number
  /** Indice Équipe et ses mesures ; `null` : catégorie éteinte (/settings/league). */
  team?: LeagueTeam | null
  /** Part des parties plus faciles (bots à partir du premier palier), 0 à 1 ; `null` : règle éteinte ou bots inconnus. */
  easyShare?: number | null
}

/** Clan qui a joué sur la période, sous le minimum de parties : pas de rang. */
export type LeagueQualifier = LeagueClan & { matches: number; required: number }

export type LeagueAverage = {
  /** Lignes clan × partie de la fenêtre, tous clans confondus (qualifiés ou non). */
  matches: number
  avgPlacementPoints: number
  avgDamage: number
  avgKills: number
  avgKnocks: number
  /** Moyennes après la réduction des parties à bots : ce que le score brut additionne (identiques sans cette règle). */
  scored: { avgPlacementPoints: number; avgDamage: number; avgKills: number; avgKnocks: number }
  /** Score brut des totaux mis en commun — pas la moyenne des scores des clans. */
  rawScore: number
}

export type LeagueTable = { standings: LeagueStanding[]; qualifying: LeagueQualifier[]; league: LeagueAverage }

type Terms = { points: number; damage: number; kills: number; knocks: number }
type Totals = Terms & {
  matches: number
  wins: number
  /** Les mêmes termes, chaque partie réduite selon ses bots : ce que le score additionne. */
  scored: Terms
  /** Parties dont le nombre de bots est connu, et parties plus faciles parmi elles. */
  botsKnown: number
  easy: number
  team: TeamTotals
}
type TeamTotals = { games: number; seats: number; capacity: number; assists: number; kills: number; revives: number; knocksTaken: number }

const emptyTerms = (): Terms => ({ points: 0, damage: 0, kills: 0, knocks: 0 })
const emptyTotals = (): Totals => ({
  ...emptyTerms(),
  matches: 0,
  wins: 0,
  scored: emptyTerms(),
  botsKnown: 0,
  easy: 0,
  team: { games: 0, seats: 0, capacity: 0, assists: 0, kills: 0, revives: 0, knocksTaken: 0 },
})

/** Moyennes affichées (parties entières) et moyennes comptées (parties à bots réduites), d'où vient le score brut. */
function averagesOf(totals: Totals, settings: LeagueSettings) {
  const per = (value: number) => (totals.matches > 0 ? value / totals.matches : 0)
  const mean = (terms: Terms) => ({ avgPlacementPoints: per(terms.points), avgDamage: per(terms.damage), avgKills: per(terms.kills), avgKnocks: per(terms.knocks) })
  const scored = mean(totals.scored)
  return { averages: mean(totals), scored, rawScore: clanRawScore(scored, settings) }
}

/** Une partie dans les totaux de l'indice Équipe ; une partie sans équipe (solo, TDM…) n'y compte pas. */
function addTeamGame(team: TeamTotals, row: LeagueMatchRow) {
  const capacity = teamCapacity(row.gameMode)
  if (capacity === null || !row.members) return
  team.games += 1
  team.capacity += capacity
  // Deux équipes du clan dans la même partie : l'équipe est complète, jamais plus.
  team.seats += Math.min(row.members, capacity)
  team.assists += row.assists ?? 0
  team.kills += row.kills
  if (row.knocksTaken !== null && row.knocksTaken !== undefined) {
    team.knocksTaken += row.knocksTaken
    team.revives += row.revives ?? 0
  }
}

/**
 * Indice Équipe de chaque clan classé : trois mesures notées de 0 à 100 parmi les clans classés, pondérées par les
 * réglages, puis ramenées vers 50 quand le clan a peu de parties (les mêmes `priorMatches` que le Power score).
 */
function teamIndexes(totals: ReadonlyMap<number, TeamTotals>, settings: LeagueSettings): Map<number, LeagueTeam> {
  const measures = [...totals].map(([clanId, team]) => ({
    clanId,
    games: team.games,
    seats: team.capacity > 0 ? team.seats / team.capacity : null,
    reviveRate: team.knocksTaken > 0 ? team.revives / team.knocksTaken : null,
    assistsPerKill: team.kills > 0 ? team.assists / team.kills : null,
  }))
  const all = {
    seats: measures.map((entry) => entry.seats),
    reviveRate: measures.map((entry) => entry.reviveRate),
    assistsPerKill: measures.map((entry) => entry.assistsPerKill),
  }
  const weights = settings.teamSeatsWeight + settings.teamReviveWeight + settings.teamAssistWeight
  const result = new Map<number, LeagueTeam>()
  for (const { clanId, games, ...values } of measures) {
    const raw =
      weights > 0
        ? (settings.teamSeatsWeight * percentileOf(values.seats, all.seats) +
            settings.teamReviveWeight * percentileOf(values.reviveRate, all.reviveRate) +
            settings.teamAssistWeight * percentileOf(values.assistsPerKill, all.assistsPerKill)) /
          weights
        : 50
    const volume = games + settings.priorMatches
    result.set(clanId, { index: volume > 0 ? (games * raw + settings.priorMatches * 50) / volume : 50, ...values })
  }
  return result
}

/**
 * Classement entre `from` (inclus) et `to` (exclu) — même règle quelle que soit la fenêtre (période, période
 * précédente, soirée par soirée) : score moyen de la ligue sur toutes les lignes de la fenêtre, Power score pondéré,
 * rang pour les clans d'au moins `minMatches` parties, les autres « En qualification ».
 */
export function leagueTableBetween(
  rows: readonly LeagueMatchRow[],
  clans: readonly LeagueClan[],
  from: Date | null,
  to: Date | null,
  minMatches: number,
  settings: LeagueSettings = DEFAULT_LEAGUE_SETTINGS
): LeagueTable {
  const byClan = new Map<number, Totals>()
  const all = emptyTotals()
  for (const row of rows) {
    const time = row.createdAt.getTime()
    if ((from && time < from.getTime()) || (to && time >= to.getTime())) continue
    const points = placementPoints(row.placement, settings.placementPoints)
    const part = botGamePercent(row.bots, settings) / 100
    const botsKnown = row.bots !== null && row.bots !== undefined
    let clanTotals = byClan.get(row.clanId)
    if (!clanTotals) {
      clanTotals = emptyTotals()
      byClan.set(row.clanId, clanTotals)
    }
    // Le clan et la ligue entière : le score moyen met en commun toutes les lignes, qualifiés ou non.
    for (const entry of [clanTotals, all]) {
      entry.matches += 1
      if (row.placement === 1) entry.wins += 1
      entry.points += points
      entry.damage += row.damage
      entry.kills += row.kills
      entry.knocks += row.knocks
      entry.scored.points += points * part
      entry.scored.damage += row.damage * part
      entry.scored.kills += row.kills * part
      entry.scored.knocks += row.knocks * part
    }
    if (botsKnown) {
      clanTotals.botsKnown += 1
      if (row.bots! >= settings.botLowMin) clanTotals.easy += 1
    }
    addTeamGame(clanTotals.team, row)
  }
  const overall = averagesOf(all, settings)
  const league: LeagueAverage = { matches: all.matches, ...overall.averages, scored: overall.scored, rawScore: overall.rawScore }

  const ranked: Array<{ clan: LeagueClan; totals: Totals }> = []
  const qualifying: LeagueQualifier[] = []
  for (const clan of clans) {
    const totals = byClan.get(clan.clanId)
    if (!totals || totals.matches === 0) continue
    if (totals.matches < minMatches) qualifying.push({ ...clan, matches: totals.matches, required: minMatches })
    else ranked.push({ clan, totals })
  }

  // L'indice Équipe compare les clans classés entre eux : il se calcule une fois la liste connue.
  const teams = settings.teamEnabled ? teamIndexes(new Map(ranked.map(({ clan, totals }) => [clan.clanId, totals.team])), settings) : null
  const botsCount = botRuleActive(settings)
  const standings: LeagueStanding[] = ranked.map(({ clan, totals }) => {
    const { averages, rawScore } = averagesOf(totals, settings)
    const team = teams?.get(clan.clanId) ?? null
    return {
      ...clan,
      matches: totals.matches,
      wins: totals.wins,
      winRate: totals.wins / totals.matches,
      ...averages,
      rawScore,
      powerScore: clanPowerScore({ matches: totals.matches, rawScore, leagueScore: league.rawScore, teamIndex: team?.index }, settings),
      rank: 0,
      team,
      easyShare: botsCount && totals.botsKnown > 0 ? totals.easy / totals.botsKnown : null,
    }
  })
  qualifying.sort((a, b) => b.matches - a.matches || a.name.localeCompare(b.name, 'fr'))
  return { standings: rankStandings(standings), qualifying, league }
}

/** Clans classés seulement (fil de la ligue, période précédente) : même règle que `leagueTableBetween`. */
export function standingsBetween(
  rows: readonly LeagueMatchRow[],
  clans: readonly LeagueClan[],
  from: Date | null,
  to: Date | null,
  minMatches: number,
  settings: LeagueSettings = DEFAULT_LEAGUE_SETTINGS
): LeagueStanding[] {
  return leagueTableBetween(rows, clans, from, to, minMatches, settings).standings
}

function rankStandings(standings: LeagueStanding[]) {
  standings.sort((a, b) => b.powerScore - a.powerScore || b.matches - a.matches || a.name.localeCompare(b.name, 'fr'))
  standings.forEach((standing, index) => {
    standing.rank = index + 1
  })
  return standings
}

// ── Critères ────────────────────────────────────────────────────────────────────────────────────

export type LeagueCriterion = 'power' | 'placement' | 'winRate' | 'damage' | 'kills' | 'knocks' | 'team'

const integer = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 })
const oneDecimal = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })

/**
 * Les colonnes affichent les valeurs brutes ; seul le Power score est pondéré. Le win rate reste un critère. `plate` et
 * `unit` : la plaque de score du podium (« 1 788 PTS », « 14,8 % WR » — demande du 2026-10-18, comme la page Joueurs).
 */
export const LEAGUE_CRITERIA: Array<{
  key: LeagueCriterion
  label: string
  long: string
  value: (standing: LeagueStanding) => number
  format: (value: number) => string
  plate: (value: number) => string
  unit: string
}> = [
  { key: 'power', label: 'Power', long: 'Power score', value: (s) => s.powerScore, format: (v) => integer.format(Math.round(v)), plate: (v) => integer.format(Math.round(v)), unit: 'pts' },
  { key: 'placement', label: 'Placement', long: 'Points de placement moyens', value: (s) => s.avgPlacementPoints, format: (v) => oneDecimal.format(v), plate: (v) => oneDecimal.format(v), unit: 'pts' },
  { key: 'winRate', label: 'Win rate', long: 'Win rate', value: (s) => s.winRate, format: (v) => `${oneDecimal.format(v * 100)} %`, plate: (v) => oneDecimal.format(v * 100), unit: '% WR' },
  { key: 'damage', label: 'Dégâts', long: 'Dégâts moyens', value: (s) => s.avgDamage, format: (v) => integer.format(Math.round(v)), plate: (v) => integer.format(Math.round(v)), unit: 'dégâts' },
  { key: 'kills', label: 'Kills', long: 'Kills moyens', value: (s) => s.avgKills, format: (v) => oneDecimal.format(v), plate: (v) => oneDecimal.format(v), unit: 'kills' },
  { key: 'knocks', label: 'Knocks', long: 'Knocks moyens', value: (s) => s.avgKnocks, format: (v) => oneDecimal.format(v), plate: (v) => oneDecimal.format(v), unit: 'knocks' },
  { key: 'team', label: 'Équipe', long: 'Esprit d’équipe', value: (s) => s.team?.index ?? 0, format: (v) => integer.format(Math.round(v)), plate: (v) => integer.format(Math.round(v)), unit: '/ 100' },
]

/** Critères proposés : « Équipe » seulement quand le SuperUser a ouvert la catégorie (/settings/league). */
export const leagueCriteria = (settings: Pick<LeagueSettings, 'teamEnabled'> | null | undefined) =>
  LEAGUE_CRITERIA.filter((criterion) => criterion.key !== 'team' || settings?.teamEnabled === true)

export const leagueCriterion = (key: LeagueCriterion) => LEAGUE_CRITERIA.find((criterion) => criterion.key === key)!

/** Classement selon un critère ; égalité : Power score, puis nom. Le rang affiché est celui du critère. */
export function rankByCriterion<S extends LeagueStanding>(standings: readonly S[], key: LeagueCriterion): Array<S & { position: number }> {
  const criterion = leagueCriterion(key)
  return [...standings]
    .sort((a, b) => criterion.value(b) - criterion.value(a) || b.powerScore - a.powerScore || a.name.localeCompare(b.name, 'fr'))
    .map((standing, index) => ({ ...standing, position: index + 1 }))
}

/** Écart au clan juste devant, dans le format du critère : « cible : Bof Team à 44 ». */
export function targetAhead<S extends LeagueStanding & { position: number }>(ranked: readonly S[], clanId: number, key: LeagueCriterion) {
  const index = ranked.findIndex((standing) => standing.clanId === clanId)
  if (index <= 0) return null
  const criterion = leagueCriterion(key)
  const ahead = ranked[index - 1]
  return { name: ahead.name, gap: criterion.format(criterion.value(ahead) - criterion.value(ranked[index])) }
}

// ── Zones du classement ─────────────────────────────────────────────────────────────────────────

/** Podium 1–3, « Dans la zone » 4 à `zoneEnd` (8 par défaut), « Blue zone » au-delà. */
export function leagueZones<S extends { position: number }>(ranked: readonly S[], zoneEnd = DEFAULT_LEAGUE_SETTINGS.zoneEnd) {
  return {
    podium: ranked.slice(0, 3),
    zone: ranked.slice(3, zoneEnd),
    blue: ranked.slice(zoneEnd),
  }
}

// ── Fil de la ligue ─────────────────────────────────────────────────────────────────────────────

export type LeagueFeedEvent = {
  /** Soirée (`AAAA-MM-JJ`) du changement. */
  date: string
  kind: 'first' | 'climb' | 'overtake' | 'zone-in' | 'zone-out'
  clan: string
  text: string
  /** Pour le tri : plus le score est haut, plus l'événement est marquant. */
  weight: number
}

const ORDINAL = (rank: number) => (rank === 1 ? '1re' : `${rank}e`)

/**
 * Événements entre deux classements successifs (la veille et le jour même) : prise de la 1re place, remontée d'au
 * moins deux places, dépassement d'un clan du top 8, entrée ou sortie de la zone. Un clan qui n'était pas classé la
 * veille n'est pas un événement (premier match de la période).
 */
export function feedBetween(
  before: readonly LeagueStanding[],
  after: readonly LeagueStanding[],
  date: string,
  zoneEnd = DEFAULT_LEAGUE_SETTINGS.zoneEnd
): LeagueFeedEvent[] {
  if (before.length === 0) return []
  const rankBefore = new Map(before.map((standing) => [standing.clanId, standing.rank]))
  const byRankBefore = new Map(before.map((standing) => [standing.rank, standing]))
  const events: LeagueFeedEvent[] = []
  for (const standing of after) {
    const previous = rankBefore.get(standing.clanId)
    if (previous === undefined || previous === standing.rank) continue
    const gained = previous - standing.rank
    if (standing.rank === 1) {
      const dethroned = byRankBefore.get(1)
      events.push({ date, kind: 'first', clan: standing.name, text: dethroned ? `a sorti ${dethroned.name} de la 1re place` : 'prend la 1re place', weight: 100 })
      continue
    }
    if (previous > zoneEnd && standing.rank <= zoneEnd) {
      events.push({ date, kind: 'zone-in', clan: standing.name, text: `entre dans la zone (${ORDINAL(standing.rank)})`, weight: 60 + gained })
      continue
    }
    if (previous <= zoneEnd && standing.rank > zoneEnd) {
      events.push({ date, kind: 'zone-out', clan: standing.name, text: 'tombe en blue zone', weight: 55 })
      continue
    }
    if (gained >= 2) {
      events.push({ date, kind: 'climb', clan: standing.name, text: `remonte de ${gained} places (${ORDINAL(standing.rank)})`, weight: 40 + gained })
      continue
    }
    if (gained === 1 && standing.rank <= zoneEnd) {
      const passed = byRankBefore.get(standing.rank)
      if (passed) events.push({ date, kind: 'overtake', clan: standing.name, text: `passe devant ${passed.name}`, weight: 30 - standing.rank })
    }
  }
  return events
}

/**
 * Fil de la ligue sur les soirées données (de la plus ancienne à la plus récente) : classement cumulé de la période à
 * la fin de chaque soirée, comparé à celui de la veille. Les plus récents d'abord, puis les plus marquants.
 */
export function leagueFeed(
  rows: readonly LeagueMatchRow[],
  clans: readonly LeagueClan[],
  from: Date | null,
  sessionDates: readonly string[],
  minMatches: number,
  settings: LeagueSettings = DEFAULT_LEAGUE_SETTINGS,
  limit = 5
) {
  const inPeriod = rows.filter((row) => !from || row.createdAt.getTime() >= from.getTime())
  const bySession = inPeriod.map((row) => ({ row, session: sessionDateOf(row.createdAt) }))
  const upTo = (date: string) => bySession.filter((entry) => entry.session <= date).map((entry) => entry.row)
  const events: LeagueFeedEvent[] = []
  for (let index = 1; index < sessionDates.length; index += 1) {
    // Clans classés seulement (seuil de la période) : franchir le seuil n'est pas un événement.
    const before = standingsBetween(upTo(sessionDates[index - 1]), clans, null, null, minMatches, settings)
    const after = standingsBetween(upTo(sessionDates[index]), clans, null, null, minMatches, settings)
    events.push(...feedBetween(before, after, sessionDates[index], settings.zoneEnd))
  }
  return events.sort((a, b) => b.date.localeCompare(a.date) || b.weight - a.weight).slice(0, limit)
}

// ── Titres ──────────────────────────────────────────────────────────────────────────────────────

/** `titleMinMatches` : minimum de parties pour un titre à la moyenne (en deçà, une seule partie ferait un record). */
export function leagueTitles(
  standings: readonly LeagueStanding[],
  previousRanks: ReadonlyMap<number, number> | null,
  titleMinMatches = DEFAULT_LEAGUE_SETTINGS.titleMinMatches
) {
  const eligible = standings.filter((standing) => standing.matches >= titleMinMatches)
  const best = (pick: (standing: LeagueStanding) => number) =>
    eligible.reduce<LeagueStanding | null>((top, standing) => (!top || pick(standing) > pick(top) ? standing : top), null)
  const damage = best((standing) => standing.avgDamage)
  const knocks = best((standing) => standing.avgKnocks)
  let climb: { standing: LeagueStanding; places: number } | null = null
  if (previousRanks) {
    for (const standing of standings) {
      const previous = previousRanks.get(standing.clanId)
      if (previous === undefined) continue
      const places = previous - standing.rank
      if (places > 0 && (!climb || places > climb.places)) climb = { standing, places }
    }
  }
  return {
    damage: damage ? { clanId: damage.clanId, name: damage.name, value: damage.avgDamage } : null,
    knocks: knocks ? { clanId: knocks.clanId, name: knocks.name, value: knocks.avgKnocks } : null,
    climb: climb ? { clanId: climb.standing.clanId, name: climb.standing.name, places: climb.places } : null,
  }
}
