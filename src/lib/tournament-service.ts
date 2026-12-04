import { countBotsInMatch } from '@/lib/encountered-players'
import { prisma } from '@/lib/prisma'
import { fetchMatchOverview } from '@/lib/pubg'
import { isValidDiscordWebhookUrl } from '@/lib/discord/discord-config'
import { normalizeTournamentGameMode, normalizeTournamentMapName } from '@/lib/tournament-filters'
import { TournamentInputError, tournamentInstant, tournamentWindowEnd } from '@/lib/tournament-schedule'
import { normalizeTournamentTitle } from '@/lib/tournament-title'

/**
 * Mode de tournoi, choisi par le clan organisateur et stocké dans `Tournament.rules` :
 * - `inter_clan` : clans en compétition, une ligne de classement par clan ;
 * - `custom_teams` : équipes fixes, éventuellement inter-clans, une ligne par équipe ;
 * - `solo_ffa` : classement individuel, une ligne par joueur ;
 * - `intra_clan` : scrims internes, une ligne par escouade du clan organisateur.
 */
export type TournamentMode = 'inter_clan' | 'custom_teams' | 'solo_ffa' | 'intra_clan'

/** Escouade mixte en mode inter-clans : chaque clan marque tout, ou au prorata de son effectif. */
export type MixedSquadRule = 'full_share' | 'prorata'

export const TOURNAMENT_MODES: TournamentMode[] = ['inter_clan', 'custom_teams', 'solo_ffa', 'intra_clan']

export type TournamentRulesInput = {
  mode?: string | null
  mixedSquadRule?: string | null
  placementPoints?: Record<string | number, number> | null
  killPoints?: number | string | null
  winBonus?: number | string | null
  bestOfRounds?: number | null
}

export type NormalizedTournamentRules = {
  mode: TournamentMode
  mixedSquadRule: MixedSquadRule
  placementPoints: Record<number, number>
  killPoints: number
  winBonus: number
  bestOfRounds: number | null
}

type TournamentMemberRow = {
  memberId: number
  member: {
    clanId: number | null
    displayName?: string | null
  }
  kills: number
  placement: number
  /** Dégâts infligés, utilisés par le MVP de manche et le classement solo. Absent des fixtures de test. */
  damage?: number
}

type TournamentMatchLike = {
  id: string
  createdAt: Date | string
  mapName?: string | null
  gameMode?: string | null
  placement?: number | null
  members: TournamentMemberRow[]
}

export type TournamentTeam = {
  key: string
  clanId: number
  memberIds: number[]
  members: TournamentMemberRow[]
  bestPlacement: number
  totalKills: number
  /** Part de l'escouade PUBG détenue par ce clan (1 quand l'escouade est mono-clan). */
  placementShare: number
}

export type TournamentStanding = {
  clanId: number
  totalPoints: number
  totalKills: number
  matchesPlayed: number
  wins: number
  bestPlacement: number | null
  averagePlacement: number
}

const DEFAULT_PLACEMENT_POINTS: Record<number, number> = {
  1: 15,
  2: 12,
  3: 10,
  4: 8,
  5: 6,
  6: 4,
  7: 2,
  8: 1,
  9: 1,
  10: 1,
}

function asNumber(value: number | string | null | undefined, fallback: number) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return fallback
}

export function normalizeTournamentRules(
  input?: TournamentRulesInput | null
): NormalizedTournamentRules {
  const placementPoints = { ...DEFAULT_PLACEMENT_POINTS }

  if (input?.placementPoints && typeof input.placementPoints === 'object') {
    for (const [rawKey, rawValue] of Object.entries(input.placementPoints)) {
      const placement = Number(rawKey)
      const points = asNumber(rawValue, 0)
      if (Number.isInteger(placement) && placement > 0) {
        placementPoints[placement] = points
      }
    }
  }

  const bestOfRounds =
    typeof input?.bestOfRounds === 'number' && Number.isFinite(input.bestOfRounds)
      ? Math.max(1, Math.trunc(input.bestOfRounds))
      : input?.bestOfRounds !== null && input?.bestOfRounds !== undefined
        ? Math.max(1, Math.trunc(Number(input.bestOfRounds)))
        : null

  return {
    mode: TOURNAMENT_MODES.includes(input?.mode as TournamentMode) ? (input!.mode as TournamentMode) : 'inter_clan',
    mixedSquadRule: input?.mixedSquadRule === 'prorata' ? 'prorata' : 'full_share',
    placementPoints,
    killPoints: asNumber(input?.killPoints, 0),
    winBonus: asNumber(input?.winBonus, 0),
    bestOfRounds,
  }
}

function buildTeamKey(memberIds: number[]) {
  return [...memberIds].sort((left, right) => left - right).join(':')
}

/**
 * Équipes PUBG d'une manche. Une partie personnalisée range tout le lobby sous une seule ligne `SquadMatch`
 * (`materializeTournamentCustomMatches`) : c'est le placement, rang de l'équipe commun à ses joueurs, qui sépare les
 * escouades. Sans placement (0), le joueur reste seul.
 *
 * Incident du 2026-10-10 : sans ce découpage, les 71 joueurs suivis d'une manche formaient une seule « escouade » — parts
 * au prorata calculées sur 71 (points à rallonge de décimales) et « détail par escouade » mélangeant tous les clans.
 */
export function splitIntoPubgTeams<T extends { memberId: number; placement: number }>(members: T[]): T[][] {
  const teams = new Map<string, T[]>()
  for (const member of members) {
    const key = member.placement > 0 ? `place:${member.placement}` : `member:${member.memberId}`
    const team = teams.get(key) ?? []
    team.push(member)
    teams.set(key, team)
  }
  return [...teams.values()].sort((left, right) => left[0].placement - right[0].placement)
}

/** Une entrée par clan et par équipe PUBG : une escouade mixte en donne une par clan, un clan à deux escouades aussi. */
export function groupMatchIntoTeams(
  match: TournamentMatchLike,
  participatingClanIds: number[]
): TournamentTeam[] {
  const allowed = new Set(participatingClanIds)
  const tracked = (match.members ?? []).filter((member) => {
    const clanId = member?.member.clanId
    return !!member && clanId !== null && allowed.has(clanId)
  })

  const teams: TournamentTeam[] = []
  for (const pubgTeam of splitIntoPubgTeams(tracked)) {
    const byClan = new Map<number, TournamentMemberRow[]>()
    for (const member of pubgTeam) {
      const clanId = member.member.clanId as number
      const existing = byClan.get(clanId) ?? []
      existing.push(member)
      byClan.set(clanId, existing)
    }

    for (const [clanId, members] of [...byClan.entries()].sort((left, right) => left[0] - right[0])) {
      const memberIds = [...new Set(members.map((member) => member.memberId))].sort((left, right) => left - right)
      teams.push({
        key: buildTeamKey(memberIds),
        clanId,
        memberIds,
        members,
        bestPlacement: members.reduce((min, member) => Math.min(min, member.placement), Number.MAX_SAFE_INTEGER),
        totalKills: members.reduce((sum, member) => sum + member.kills, 0),
        // Part de l'escouade PUBG détenue par ce clan : 4 joueurs suivis sur 5 donnent 4/5 du placement au prorata.
        placementShare: members.length / pubgTeam.length,
      })
    }
  }

  return teams
}

export type TournamentTeamScore = {
  placementScore: number
  killScore: number
  winBonus: number
  points: number
}

export function scoreTournamentTeam(
  team: Pick<TournamentTeam, 'bestPlacement' | 'totalKills'> & { placementShare?: number },
  rules: NormalizedTournamentRules
): TournamentTeamScore {
  // `placementShare` < 1 en mode inter-clans au prorata : une escouade 2 + 2 partage placement et bonus en deux.
  // Les kills ne sont jamais partagés, ils sont déjà comptés joueur par joueur.
  const share = typeof team.placementShare === 'number' && team.placementShare > 0 ? team.placementShare : 1
  const placementScore = (rules.placementPoints[team.bestPlacement] ?? 0) * share
  const killScore = team.totalKills * rules.killPoints
  const winBonus = (team.bestPlacement === 1 ? rules.winBonus : 0) * share

  return { placementScore, killScore, winBonus, points: placementScore + killScore + winBonus }
}

export type TournamentRoundScore = TournamentTeamScore & {
  clanId: number
  bestPlacement: number
  totalKills: number
}

type TournamentClanRound = TournamentRoundScore & { totalDamage: number }

/**
 * Résultat de chaque clan dans une manche, en inter-clans : la somme de ses escouades (« Cumul par clan »). Un clan qui
 * aligne deux escouades marque le placement de chacune ; une escouade mixte partage le sien si le prorata est choisi.
 */
function scoreClanRounds(
  match: TournamentMatchLike,
  participatingClanIds: number[],
  rules: NormalizedTournamentRules
): TournamentClanRound[] {
  const byClan = new Map<number, TournamentClanRound>()

  for (const team of groupMatchIntoTeams(match, participatingClanIds)) {
    // Le partage au prorata ne s'applique que s'il a été choisi : sinon chaque clan marque tout le placement.
    const score = scoreTournamentTeam(
      { ...team, placementShare: rules.mixedSquadRule === 'prorata' ? team.placementShare : 1 },
      rules
    )
    const current = byClan.get(team.clanId) ?? {
      clanId: team.clanId,
      bestPlacement: Number.MAX_SAFE_INTEGER,
      totalKills: 0,
      totalDamage: 0,
      placementScore: 0,
      killScore: 0,
      winBonus: 0,
      points: 0,
    }
    current.bestPlacement = Math.min(current.bestPlacement, team.bestPlacement)
    current.totalKills += team.totalKills
    current.totalDamage += team.members.reduce((sum, member) => sum + (member.damage ?? 0), 0)
    current.placementScore += score.placementScore
    current.killScore += score.killScore
    current.winBonus += score.winBonus
    current.points += score.points
    byClan.set(team.clanId, current)
  }

  return [...byClan.values()].sort((left, right) => left.clanId - right.clanId)
}

/**
 * Score d'une seule manche (un match custom), clan par clan — utilise le meme
 * bareme que le classement general, sans la selection `bestOfRounds` qui n'a de
 * sens que sur le cumul.
 */
export function computeTournamentRoundScores(
  match: TournamentMatchLike,
  participatingClanIds: number[],
  rulesInput: TournamentRulesInput | NormalizedTournamentRules = {}
): TournamentRoundScore[] {
  const rules = normalizeTournamentRules(rulesInput)

  return scoreClanRounds(match, participatingClanIds, rules)
    .map(({ clanId, bestPlacement, totalKills, placementScore, killScore, winBonus, points }) => ({
      clanId,
      bestPlacement,
      totalKills,
      placementScore,
      killScore,
      winBonus,
      points,
    }))
    .sort((left, right) => {
      if (right.points !== left.points) return right.points - left.points
      if (right.totalKills !== left.totalKills) return right.totalKills - left.totalKills
      return left.bestPlacement - right.bestPlacement
    })
}

export function computeTournamentStandings(
  matches: TournamentMatchLike[],
  participatingClanIds: number[],
  rulesInput: TournamentRulesInput | NormalizedTournamentRules = {}
): TournamentStanding[] {
  const rules = normalizeTournamentRules(rulesInput)
  const standings = new Map<number, TournamentStanding>()
  // Une entrée par clan et par manche : `bestOfRounds` retient les meilleures manches du clan, quelles que soient ses
  // escouades.
  const teamScores = new Map<number, { clanId: number; entries: Array<{ points: number; totalKills: number; bestPlacement: number; wins: number }> }>()

  for (const match of matches) {
    for (const round of scoreClanRounds(match, participatingClanIds, rules)) {
      const aggregate = teamScores.get(round.clanId) ?? { clanId: round.clanId, entries: [] }
      aggregate.entries.push({
        points: round.points,
        totalKills: round.totalKills,
        bestPlacement: round.bestPlacement,
        wins: round.bestPlacement === 1 ? 1 : 0,
      })
      teamScores.set(round.clanId, aggregate)
    }
  }

  for (const team of teamScores.values()) {
    const selectedEntries =
      rules.bestOfRounds !== null && rules.bestOfRounds !== undefined
        ? [...team.entries].sort((left, right) => right.points - left.points).slice(0, rules.bestOfRounds)
        : team.entries

    for (const entry of selectedEntries) {
      const existing = standings.get(team.clanId) ?? {
        clanId: team.clanId,
        totalPoints: 0,
        totalKills: 0,
        matchesPlayed: 0,
        wins: 0,
        bestPlacement: null,
        averagePlacement: 0,
      }

      existing.totalPoints += entry.points
      existing.totalKills += entry.totalKills
      existing.wins += entry.wins
      existing.bestPlacement = existing.bestPlacement === null ? entry.bestPlacement : Math.min(existing.bestPlacement, entry.bestPlacement)
      existing.averagePlacement += entry.bestPlacement
      existing.matchesPlayed += 1
      standings.set(team.clanId, existing)
    }
  }

  const finalStandings = Array.from(standings.values()).map((standing) => ({
    ...standing,
    averagePlacement:
      standing.matchesPlayed > 0 ? standing.averagePlacement / standing.matchesPlayed : 0,
  }))

  return finalStandings.sort((left, right) => {
    if (right.totalPoints !== left.totalPoints) return right.totalPoints - left.totalPoints
    if (right.totalKills !== left.totalKills) return right.totalKills - left.totalKills
    if (left.bestPlacement !== right.bestPlacement) {
      if (left.bestPlacement === null) return 1
      if (right.bestPlacement === null) return -1
      return left.bestPlacement - right.bestPlacement
    }
    return 0
  })
}

/**
 * Participant d'un classement, selon le mode : un clan, une équipe fixe, ou un joueur.
 * Le moteur ne manipule que des identifiants ; les noms sont résolus à la lecture, côté route.
 */
export type TournamentParticipant =
  | { kind: 'clan'; clanId: number }
  | { kind: 'team'; memberIds: number[]; clanIds: number[] }
  | { kind: 'player'; memberId: number; clanId: number | null }

export type TournamentModeStanding = {
  key: string
  participant: TournamentParticipant
  totalPoints: number
  totalKills: number
  /** Dégâts cumulés du participant : affichés en mode solo, où ils départagent vraiment les joueurs. */
  totalDamage: number
  matchesPlayed: number
  wins: number
  bestPlacement: number | null
  averagePlacement: number
}

type ModeEntry = {
  key: string
  participant: TournamentParticipant
  bestPlacement: number
  totalKills: number
  totalDamage: number
  /** Points de la manche, déjà calculés : en inter-clans, la somme des escouades du clan. */
  score: TournamentTeamScore
}

/**
 * Découpe une manche en participants selon le mode choisi. Une escouade mixte produit une entrée par clan en
 * inter-clans, mais une seule entrée d'équipe en `custom_teams` : c'est tout l'intérêt de ce mode.
 */
export function groupMatchByMode(
  match: TournamentMatchLike,
  participatingClanIds: number[],
  rules: NormalizedTournamentRules,
  organizerClanId?: number
): ModeEntry[] {
  if (rules.mode === 'inter_clan') {
    return scoreClanRounds(match, participatingClanIds, rules).map((round) => ({
      key: `clan:${round.clanId}`,
      participant: { kind: 'clan', clanId: round.clanId },
      bestPlacement: round.bestPlacement,
      totalKills: round.totalKills,
      totalDamage: round.totalDamage,
      score: {
        placementScore: round.placementScore,
        killScore: round.killScore,
        winBonus: round.winBonus,
        points: round.points,
      },
    }))
  }

  const allowed = new Set(participatingClanIds)
  const eligible = (match.members ?? []).filter((member) => {
    const clanId = member?.member.clanId
    if (clanId === null || clanId === undefined) return false
    // Scrims internes : seuls les membres du clan organisateur concourent.
    if (rules.mode === 'intra_clan') return organizerClanId !== undefined && clanId === organizerClanId
    return allowed.has(clanId)
  })

  if (eligible.length === 0) return []

  if (rules.mode === 'solo_ffa') {
    return eligible.map((member) => ({
      key: `player:${member.memberId}`,
      participant: { kind: 'player', memberId: member.memberId, clanId: member.member.clanId },
      bestPlacement: member.placement,
      totalKills: member.kills,
      totalDamage: member.damage ?? 0,
      score: scoreTournamentTeam({ bestPlacement: member.placement, totalKills: member.kills }, rules),
    }))
  }

  // `custom_teams` et `intra_clan` : chaque escouade PUBG est un participant, identifiée par ses membres suivis.
  return splitIntoPubgTeams(eligible).map((team) => {
    const memberIds = [...new Set(team.map((member) => member.memberId))].sort((left, right) => left - right)
    const clanIds = [...new Set(team.map((member) => member.member.clanId).filter((id): id is number => id !== null))].sort(
      (left, right) => left - right
    )
    const bestPlacement = team.reduce((min, member) => Math.min(min, member.placement), Number.MAX_SAFE_INTEGER)
    const totalKills = team.reduce((sum, member) => sum + member.kills, 0)

    return {
      key: `team:${buildTeamKey(memberIds)}`,
      participant: { kind: 'team', memberIds, clanIds },
      bestPlacement,
      totalKills,
      totalDamage: team.reduce((sum, member) => sum + (member.damage ?? 0), 0),
      score: scoreTournamentTeam({ bestPlacement, totalKills }, rules),
    }
  })
}

type TrackedSquad = { key: string; rounds: Map<number, number>; clanIds: Set<number> }

/** Escouade suivie sur tout le tournoi : ses joueurs, les plus réguliers d'abord, remplaçants compris. */
function trackedSquadParticipant(squad: TrackedSquad): TournamentParticipant {
  const memberIds = [...squad.rounds.entries()]
    .sort((left, right) => right[1] - left[1] || left[0] - right[0])
    .map(([memberId]) => memberId)
  return { kind: 'team', memberIds, clanIds: [...squad.clanIds].sort((left, right) => left - right) }
}

/**
 * Rattache chaque escouade d'une manche à une escouade déjà vue : celle avec qui elle partage la majorité de ses joueurs
 * suivis. Un remplaçant ou un absent ne crée donc pas une nouvelle escouade ; un joueur qui change d'escouade ne fusionne
 * pas les deux. Incident du 2026-10-10 : identifiée par sa composition exacte, l'escouade de Pagiotte apparaissait deux
 * fois au « détail par escouade » dès qu'un joueur la rejoignait.
 */
function assignTrackedSquads(entries: ModeEntry[], squads: TrackedSquad[]): ModeEntry[] {
  const memberIdsOf = (entry: ModeEntry) => (entry.participant.kind === 'team' ? entry.participant.memberIds : [])
  const candidates: Array<{ entryIndex: number; squad: TrackedSquad; overlap: number }> = []
  entries.forEach((entry, entryIndex) => {
    const memberIds = memberIdsOf(entry)
    for (const squad of squads) {
      const overlap = memberIds.filter((memberId) => squad.rounds.has(memberId)).length
      if (overlap * 2 > memberIds.length) candidates.push({ entryIndex, squad, overlap })
    }
  })
  candidates.sort((left, right) => right.overlap - left.overlap)

  const assigned = new Map<number, TrackedSquad>()
  const taken = new Set<TrackedSquad>()
  for (const candidate of candidates) {
    if (assigned.has(candidate.entryIndex) || taken.has(candidate.squad)) continue
    assigned.set(candidate.entryIndex, candidate.squad)
    taken.add(candidate.squad)
  }

  return entries.map((entry, entryIndex) => {
    if (entry.participant.kind !== 'team') return entry
    let squad = assigned.get(entryIndex)
    if (!squad) {
      squad = { key: entry.key, rounds: new Map(), clanIds: new Set() }
      squads.push(squad)
    }
    for (const memberId of entry.participant.memberIds) squad.rounds.set(memberId, (squad.rounds.get(memberId) ?? 0) + 1)
    for (const clanId of entry.participant.clanIds) squad.clanIds.add(clanId)
    return { ...entry, key: squad.key }
  })
}

/**
 * Les participants de chaque manche, dans l'ordre chronologique. En équipes libres et en intra-clan, une escouade garde
 * la même clé d'une manche à l'autre malgré ses remplaçants ; `participants` donne sa composition sur tout le tournoi.
 * Chaque manche garde sa propre composition, pour que son tableau dise qui a joué ce soir-là.
 */
export function groupMatchesByMode(
  matches: TournamentMatchLike[],
  participatingClanIds: number[],
  rulesInput: TournamentRulesInput | NormalizedTournamentRules = {},
  organizerClanId?: number
): { rounds: Array<{ match: TournamentMatchLike; entries: ModeEntry[] }>; participants: Map<string, TournamentParticipant> } {
  const rules = normalizeTournamentRules(rulesInput)
  const ordered = [...matches].sort(
    (left, right) => new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime()
  )
  const tracksSquads = rules.mode === 'custom_teams' || rules.mode === 'intra_clan'
  const squads: TrackedSquad[] = []
  const participants = new Map<string, TournamentParticipant>()

  const rounds = ordered.map((match) => {
    const grouped = groupMatchByMode(match, participatingClanIds, rules, organizerClanId)
    const entries = tracksSquads ? assignTrackedSquads(grouped, squads) : grouped
    for (const entry of entries) if (!participants.has(entry.key)) participants.set(entry.key, entry.participant)
    return { match, entries }
  })
  for (const squad of squads) participants.set(squad.key, trackedSquadParticipant(squad))

  return { rounds, participants }
}

/**
 * Classement générique, quel que soit le mode. `computeTournamentStandings` reste la vue par clan, utilisée
 * partout où le classement est affiché clan par clan (inter-clans).
 */
export function computeTournamentModeStandings(
  matches: TournamentMatchLike[],
  participatingClanIds: number[],
  rulesInput: TournamentRulesInput | NormalizedTournamentRules = {},
  organizerClanId?: number
): TournamentModeStanding[] {
  const rules = normalizeTournamentRules(rulesInput)
  const byParticipant = new Map<string, { participant: TournamentParticipant; entries: Array<{ points: number; totalKills: number; totalDamage: number; bestPlacement: number }> }>()
  const { rounds, participants } = groupMatchesByMode(matches, participatingClanIds, rules, organizerClanId)

  for (const { entries } of rounds) {
    for (const entry of entries) {
      const { points } = entry.score
      const aggregate = byParticipant.get(entry.key) ?? { participant: participants.get(entry.key) ?? entry.participant, entries: [] }
      aggregate.entries.push({
        points,
        totalKills: entry.totalKills,
        totalDamage: entry.totalDamage,
        bestPlacement: entry.bestPlacement,
      })
      byParticipant.set(entry.key, aggregate)
    }
  }

  const standings: TournamentModeStanding[] = []
  for (const [key, aggregate] of byParticipant) {
    const selected =
      rules.bestOfRounds !== null && rules.bestOfRounds !== undefined
        ? [...aggregate.entries].sort((left, right) => right.points - left.points).slice(0, rules.bestOfRounds)
        : aggregate.entries

    const standing: TournamentModeStanding = {
      key,
      participant: aggregate.participant,
      totalPoints: 0,
      totalKills: 0,
      totalDamage: 0,
      matchesPlayed: selected.length,
      wins: 0,
      bestPlacement: null,
      averagePlacement: 0,
    }

    for (const entry of selected) {
      standing.totalPoints += entry.points
      standing.totalKills += entry.totalKills
      standing.totalDamage += entry.totalDamage
      standing.wins += entry.bestPlacement === 1 ? 1 : 0
      standing.bestPlacement =
        standing.bestPlacement === null ? entry.bestPlacement : Math.min(standing.bestPlacement, entry.bestPlacement)
      standing.averagePlacement += entry.bestPlacement
    }
    standing.averagePlacement = selected.length > 0 ? standing.averagePlacement / selected.length : 0
    standings.push(standing)
  }

  return standings.sort((left, right) => {
    if (right.totalPoints !== left.totalPoints) return right.totalPoints - left.totalPoints
    if (right.totalKills !== left.totalKills) return right.totalKills - left.totalKills
    if (left.bestPlacement !== right.bestPlacement) {
      if (left.bestPlacement === null) return 1
      if (right.bestPlacement === null) return -1
      return left.bestPlacement - right.bestPlacement
    }
    return 0
  })
}

export async function getTournamentMatches(tournamentId: string) {
  const tournament = await prisma.tournament.findUnique({
    where: { id: tournamentId },
    select: {
      organizerClanId: true,
      startDate: true,
      endDate: true,
      gameMode: true,
      mapName: true,
    },
  })

  if (!tournament) {
    throw new Error('Tournament not found')
  }

  // Fin précise (heure de Paris) ou dernier jour entier : src/lib/tournament-schedule.ts.
  const endDate = tournamentWindowEnd(tournament.endDate)

  return prisma.squadMatch.findMany({
    where: {
      matchType: 'custom',
      createdAt: {
        gte: tournament.startDate,
        lte: endDate,
      },
      ...(tournament.gameMode ? { gameMode: tournament.gameMode } : {}),
      ...(tournament.mapName ? { mapName: tournament.mapName } : {}),
      members: {
        // Un membre du clan ORGANISATEUR doit etre present dans le match :
        // c'est lui qui heberge chaque partie perso du tournoi (voir principe
        // produit, docs/TODO/todo.md "Idees - Tournois entre clans"). Sans ce
        // filtre, un match custom d'un tout autre clan tracke tombant dans la
        // meme fenetre de dates/mode se glisse dans le classement (bug
        // constate le 2026-08-30). L'inclusion ci-dessous (pour l'attribution
        // des points) reste volontairement ouverte a tous les clans suivis.
        some: {
          member: {
            isActive: true,
            clanId: tournament.organizerClanId,
            clan: { isActive: true },
          },
        },
      },
    },
    include: {
      members: {
        where: {
          member: {
            isActive: true,
            clan: { isActive: true },
          },
        },
        select: {
          memberId: true,
          kills: true,
          damage: true,
          placement: true,
          member: {
            select: {
              id: true,
              clanId: true,
              displayName: true,
            },
          },
        },
      },
    },
    orderBy: { createdAt: 'desc' },
  })
}

export function getTrackedTournamentClanIds(matches: TournamentMatchLike[]) {
  return Array.from(
    new Set(
      matches.flatMap((match) => match.members.map((member) => member.member.clanId))
        .filter((clanId): clanId is number => clanId !== null)
    )
  )
}

export type TournamentRoundContext = {
  id: string
  title: string
  status: string
  roundNumber: number
  totalRounds: number
  scores: Array<TournamentRoundScore & { tag: string | null; name: string | null }>
}

/**
 * Contexte d'une manche pour le débriefing en vue tournoi : numéro de manche (#1 = la plus ancienne) et
 * points de chaque clan participant selon le barème du tournoi. `null` si le tournoi n'existe pas ou si le
 * match n'en est pas une manche — c'est le contrôle d'accès des routes de télémétrie des tournois.
 */
export async function loadTournamentRoundContext(
  tournamentId: string,
  squadMatchId: string
): Promise<TournamentRoundContext | null> {
  const tournament = await prisma.tournament.findUnique({
    where: { id: tournamentId },
    select: { id: true, title: true, status: true, rules: true },
  })
  if (!tournament) return null

  const matches = [...(await getTournamentMatches(tournamentId))].sort(
    (left, right) => new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime()
  )
  const roundIndex = matches.findIndex((match) => match.id === squadMatchId)
  if (roundIndex === -1) return null

  const participatingClanIds = getTrackedTournamentClanIds(matches)
  const roundScores = computeTournamentRoundScores(
    matches[roundIndex],
    participatingClanIds,
    tournament.rules as TournamentRulesInput
  )
  const clans = await prisma.clan.findMany({
    where: { id: { in: roundScores.map((score) => score.clanId) } },
    select: { id: true, tag: true, name: true },
  })
  const clanById = new Map(clans.map((clan) => [clan.id, clan]))

  return {
    id: tournament.id,
    title: tournament.title,
    status: tournament.status,
    roundNumber: roundIndex + 1,
    totalRounds: matches.length,
    scores: roundScores.map((score) => ({
      ...score,
      tag: clanById.get(score.clanId)?.tag ?? null,
      name: clanById.get(score.clanId)?.name ?? null,
    })),
  }
}

/**
 * Range chaque partie personnalisée de la fenêtre sous une ligne `SquadMatch` qui porte tous les joueurs suivis du lobby.
 * Sources : les parties déjà importées des joueurs du clan organisateur (`Match`) et celles que la synchronisation vient
 * de découvrir dans leurs listes PUBG (`discovered`, src/lib/tournament-round-discovery.ts) — une manche regardée en
 * observateur par l'organisateur est ainsi trouvée par ses coéquipiers qui l'ont jouée.
 */
export async function materializeTournamentCustomMatches(
  tournamentId: string,
  options: { discovered?: Array<{ pubgMatchId: string; shard: string }> } = {}
) {
  const tournament = await prisma.tournament.findUnique({
    where: { id: tournamentId },
    select: {
      organizerClanId: true,
      startDate: true,
      endDate: true,
    },
  })

  if (!tournament) throw new Error('Tournament not found')

  const startAt = tournament.startDate.getTime()
  const endAt = tournamentWindowEnd(tournament.endDate).getTime()
  const sourceMatches = await prisma.match.findMany({
    where: {
      matchType: 'custom',
      member: { clanId: tournament.organizerClanId },
      pubgCreatedAt: { gte: tournament.startDate, lte: new Date(endAt) },
    },
    select: { pubgMatchId: true, member: { select: { platformShard: true } } },
  })

  // Une partie par identifiant PUBG, avec le shard où la lire.
  const shardByPubgId = new Map<string, string>()
  for (const match of sourceMatches) shardByPubgId.set(match.pubgMatchId, match.member.platformShard)
  for (const round of options.discovered ?? []) {
    if (!shardByPubgId.has(round.pubgMatchId)) shardByPubgId.set(round.pubgMatchId, round.shard)
  }

  const existing = await prisma.squadMatch.findMany({
    where: { pubgMatchId: { in: [...shardByPubgId.keys()] } },
    select: { pubgMatchId: true },
  })
  const existingIds = new Set(existing.map((match) => match.pubgMatchId))
  let materializedCount = 0
  const errors: string[] = []

  const trackedMembers = await prisma.clanMember.findMany({
    where: { isActive: true, clan: { isActive: true } },
    select: { id: true, pubgAccountId: true, pubgPlayerName: true },
  })
  const membersByAccountId = new Map(
    trackedMembers.filter((member) => member.pubgAccountId).map((member) => [member.pubgAccountId!, member])
  )
  const membersByName = new Map(trackedMembers.map((member) => [member.pubgPlayerName.trim().toLowerCase(), member]))

  for (const [pubgMatchId, shard] of shardByPubgId) {

    try {
      const details = await fetchMatchOverview(pubgMatchId, shard, { clanId: tournament.organizerClanId, source: 'tournament-sync', priority: 'high' })
      // Une partie découverte est déjà filtrée ; ce contrôle garde la règle en un seul endroit.
      const createdAt = new Date(details.createdAt).getTime()
      if (details.matchType !== 'custom' || createdAt < startAt || createdAt > endAt) continue
      const trackedParticipants = new Map<number, { memberId: number; kills: number; damage: number; assists: number; revives: number; placement: number; knockouts: number; headshotKills: number; timeSurvived: number; rideDistance: number; walkDistance: number; swimDistance: number; boosts: number; heals: number; vehicleDestroys: number; roadKills: number; longestKill: number; teamKills: number; weaponsAcquired: number }>()

      for (const roster of details.rosters) {
        for (const participant of roster.participants) {
          const member = membersByAccountId.get(participant.playerId) ?? membersByName.get(participant.playerName.trim().toLowerCase())
          if (!member) continue
          trackedParticipants.set(member.id, {
            memberId: member.id, kills: participant.kills, damage: participant.damageDealt, assists: participant.assists,
            revives: participant.revives, placement: participant.position, knockouts: participant.knockouts,
            headshotKills: participant.headshotKills, timeSurvived: participant.timeSurvived, rideDistance: participant.rideDistance,
            walkDistance: participant.walkDistance, swimDistance: participant.swimDistance, boosts: participant.boosts,
            heals: participant.heals, vehicleDestroys: participant.vehicleDestroys, roadKills: participant.roadKills,
            longestKill: participant.longestKill, teamKills: participant.teamKills, weaponsAcquired: participant.weaponsAcquired,
          })
        }
      }

      const members = Array.from(trackedParticipants.values())
      if (members.length === 0) continue
      const existingMatch = existingIds.has(pubgMatchId)
        ? await prisma.squadMatch.findUnique({ where: { pubgMatchId }, select: { id: true, members: { select: { memberId: true } } } })
        : null

      if (existingMatch) {
        const existingMemberIds = new Set(existingMatch.members.map((member) => member.memberId))
        const missingMembers = members.filter((member) => !existingMemberIds.has(member.memberId))
        if (missingMembers.length > 0) {
          await prisma.squadMember.createMany({ data: missingMembers.map(({ memberId, ...member }) => ({ squadMatchId: existingMatch.id, memberId, ...member })) })
          materializedCount += 1
        }
      } else {
        await prisma.squadMatch.create({
          data: {
            pubgMatchId, gameMode: details.gameMode, matchType: details.matchType, mapName: details.mapName,
            placement: Math.min(...members.map((member) => member.placement)), createdAt: new Date(details.createdAt),
            totalKills: members.reduce((total, member) => total + member.kills, 0), totalDamage: members.reduce((total, member) => total + member.damage, 0),
            totalAssists: members.reduce((total, member) => total + member.assists, 0), totalRevives: members.reduce((total, member) => total + member.revives, 0),
            botCount: countBotsInMatch(details),
            members: { create: members },
          },
        })
        materializedCount += 1
      }
    } catch (error) {
      errors.push(`${pubgMatchId}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  return {
    sourceRowCount: sourceMatches.length,
    sourceMatchCount: shardByPubgId.size,
    materializedCount,
    alreadyMaterializedCount: existingIds.size,
    errors,
  }
}

export type TournamentRulesValue = TournamentRulesInput['placementPoints'] | null

export type TournamentCreateInput = {
  title: string
  description?: string | null
  startDate: Date | string
  endDate: Date | string
  /** Heure de début, de Paris (« 21:00 ») ; absente : journée entière (src/lib/tournament-schedule.ts). */
  startTime?: string | null
  /** Heure de fin, de Paris (« 03:00 ») ; absente : jusqu'à la fin du dernier jour. */
  endTime?: string | null
  gameMode?: string | null
  mapName?: string | null
  status?: 'draft' | 'active' | 'finished'
  rules?: TournamentRulesInput | null
  discordWebhookUrl?: string | null
}

function normalizeDiscordWebhookOverride(value: string | null | undefined) {
  const trimmed = (value ?? '').trim()

  if (!trimmed) return null

  if (!isValidDiscordWebhookUrl(trimmed)) {
    throw new Error(
      'Le webhook Discord du tournoi doit commencer par https://discord.com/api/webhooks/ ou https://discordapp.com/api/webhooks/'
    )
  }

  return trimmed
}

export type TournamentUpdateInput = Partial<TournamentCreateInput>

export async function listClanTournaments(clanId: number) {
  return prisma.tournament.findMany({
    where: {
      organizerClanId: clanId,
    },
    include: {
      organizerClan: { select: { id: true, name: true, tag: true } },
    },
    orderBy: [{ status: 'asc' }, { startDate: 'desc' }],
  })
}

export async function getTournamentForClan(clanId: number, tournamentId: string) {
  const tournament = await prisma.tournament.findUnique({
    where: { id: tournamentId },
    include: {
      organizerClan: { select: { id: true, name: true } },
    },
  })

  if (!tournament) {
    throw new Error('Tournament not found')
  }

  if (tournament.organizerClanId !== clanId) {
    throw new Error('Tournament not found for this organizer clan')
  }

  return tournament
}

/** Début et fin enregistrés, vérifiés : la fenêtre doit se terminer après son début. */
function resolveTournamentPeriod(start: Date, end: Date) {
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    throw new TournamentInputError('Les dates de début et de fin sont obligatoires.')
  }
  if (tournamentWindowEnd(end).getTime() <= start.getTime()) {
    throw new TournamentInputError('La fin du tournoi doit être après son début.')
  }
  return { startDate: start, endDate: end }
}

export async function createTournament(clanId: number, input: TournamentCreateInput) {
  // Le titre s'affiche sur la vitrine publique : ni lien ni balise (src/lib/tournament-title.ts).
  const title = normalizeTournamentTitle(input.title)
  const { startDate, endDate } = resolveTournamentPeriod(
    tournamentInstant(input.startDate, input.startTime),
    tournamentInstant(input.endDate, input.endTime)
  )

  const normalizedRules = normalizeTournamentRules(input.rules)

  return prisma.tournament.create({
    data: {
      organizerClanId: clanId,
      title,
      description: input.description?.trim() || null,
      startDate,
      endDate,
      gameMode: normalizeTournamentGameMode(input.gameMode),
      mapName: normalizeTournamentMapName(input.mapName),
      status: input.status ?? 'draft',
      rules: normalizedRules,
      discordWebhookUrl: normalizeDiscordWebhookOverride(input.discordWebhookUrl),
    },
    include: {
      organizerClan: { select: { id: true, name: true, tag: true } },
    },
  })
}

export async function updateTournament(clanId: number, tournamentId: string, input: TournamentUpdateInput) {
  const existing = await prisma.tournament.findUnique({
    where: { id: tournamentId },
    select: { id: true, organizerClanId: true, startDate: true, endDate: true },
  })

  if (!existing) {
    throw new Error('Tournament not found')
  }

  if (existing.organizerClanId !== clanId) {
    throw new Error('Only the organizer can update this tournament')
  }

  const nextRules = input.rules ? normalizeTournamentRules(input.rules) : undefined
  const nextTitle = input.title !== undefined ? normalizeTournamentTitle(input.title) : undefined
  // Une seule date modifiée se vérifie contre l'autre, telle qu'enregistrée.
  const period =
    input.startDate || input.endDate
      ? resolveTournamentPeriod(
          input.startDate ? tournamentInstant(input.startDate, input.startTime) : existing.startDate,
          input.endDate ? tournamentInstant(input.endDate, input.endTime) : existing.endDate
        )
      : null

  const tournament = await prisma.tournament.update({
    where: { id: tournamentId },
    data: {
      ...(nextTitle !== undefined ? { title: nextTitle } : {}),
      ...(input.description !== undefined ? { description: input.description?.trim() || null } : {}),
      ...(period ? { startDate: period.startDate, endDate: period.endDate } : {}),
      ...(input.gameMode !== undefined ? { gameMode: normalizeTournamentGameMode(input.gameMode) } : {}),
      ...(input.mapName !== undefined ? { mapName: normalizeTournamentMapName(input.mapName) } : {}),
      ...(input.status ? { status: input.status } : {}),
      ...(nextRules ? { rules: nextRules } : {}),
      ...(input.discordWebhookUrl !== undefined
        ? { discordWebhookUrl: normalizeDiscordWebhookOverride(input.discordWebhookUrl) }
        : {}),
    },
    include: {
      organizerClan: { select: { id: true, name: true, tag: true } },
    },
  })

  return tournament
}
