import { describe, expect, it } from 'vitest'

import {
  DEFAULT_LEAGUE_SETTINGS,
  PROPOSED_BOT_RULE,
  PROPOSED_TEAM_RULE,
  botGamePercent,
  botRuleActive,
  clanPowerScore,
  clanRawScore,
  feedBetween,
  leagueCriteria,
  leagueFeed,
  leagueMatchTypeValues,
  leagueTableBetween,
  leagueTitles,
  leagueZones,
  parseLeagueMatchType,
  percentileOf,
  placementPoints,
  rankByCriterion,
  scoreShares,
  standingsBetween,
  targetAhead,
  teamCapacity,
  teamFactor,
  type LeagueClan,
  type LeagueMatchRow,
  type LeagueSettings,
  type LeagueStanding,
} from './clan-league'

const PLACEMENT_WEIGHT = DEFAULT_LEAGUE_SETTINGS.placementWeight
const LEAGUE_PRIOR_MATCHES = DEFAULT_LEAGUE_SETTINGS.priorMatches
const LEAGUE_MIN_MATCHES = DEFAULT_LEAGUE_SETTINGS.minMatches.official
const withSettings = (changes: Partial<LeagueSettings>): LeagueSettings => ({ ...DEFAULT_LEAGUE_SETTINGS, ...changes })

const clans: LeagueClan[] = ['Alpha', 'Bravo', 'Charlie', 'Delta'].map((name, index) => ({ clanId: index + 1, name, tag: name.slice(0, 3).toUpperCase(), imageUrl: null }))

let seq = 0
const row = (clanId: number, createdAt: string, placement: number, damage: number, kills = 0, knocks = 0): LeagueMatchRow => {
  seq += 1
  return { clanId, matchId: `m${seq}`, createdAt: new Date(createdAt), placement, damage, kills, knocks }
}
/** `count` parties identiques d'un clan, une par heure à partir de `start`. */
const many = (clanId: number, count: number, placement: number, damage: number, kills = 0, knocks = 0, start = '2026-09-21T18:00:00Z') =>
  Array.from({ length: count }, (_, index) => row(clanId, new Date(new Date(start).getTime() + index * 3_600_000).toISOString(), placement, damage, kills, knocks))

// Soirées de Paris (journée à 06:00) : le 21/09 à 21:00 Paris = 19:00 UTC.
const ROWS = [
  row(1, '2026-09-21T19:00:00Z', 1, 600, 5, 4), // Alpha gagne le lundi
  row(2, '2026-09-21T19:30:00Z', 8, 300, 2, 1),
  row(3, '2026-09-21T20:00:00Z', 12, 200, 1, 1),
  row(2, '2026-09-22T19:00:00Z', 1, 900, 8, 6), // Bravo gagne le mardi
  row(2, '2026-09-22T20:00:00Z', 1, 800, 7, 5),
  row(3, '2026-09-22T21:00:00Z', 2, 500, 4, 3),
  row(1, '2026-09-22T21:30:00Z', 15, 100, 0, 0), // Alpha perd le mardi : Bravo passe devant
]

describe('Power score', () => {
  it('barème de placement : 10, 6, 5, 4, 3, 2, 1, 1, puis 0', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 30, 0].map((place) => placementPoints(place))).toEqual([10, 6, 5, 4, 3, 2, 1, 1, 0, 0, 0])
  })

  it('score brut : placement × 250 + dégâts + kills × 10 + knocks × 5', () => {
    expect(clanRawScore({ avgPlacementPoints: 2, avgDamage: 400, avgKills: 3, avgKnocks: 2 })).toBe(2 * PLACEMENT_WEIGHT + 400 + 30 + 10)
  })

  it('pondération : M parties fictives au niveau de la ligue', () => {
    expect(clanPowerScore({ matches: 20, rawScore: 1500, leagueScore: 1000 })).toBe((20 * 1500 + LEAGUE_PRIOR_MATCHES * 1000) / (20 + LEAGUE_PRIOR_MATCHES))
    expect(clanPowerScore({ matches: 0, rawScore: 5000, leagueScore: 1000 })).toBe(1000)
  })

  it('un clan à 1 partie gagnée n’est pas classé : « En qualification », 1 / 5', () => {
    const rows = [...many(1, 1, 1, 900, 9, 8), ...many(2, 6, 10, 300, 2, 2)]
    const { standings, qualifying } = leagueTableBetween(rows, clans, null, null, LEAGUE_MIN_MATCHES.week)
    expect(standings.map((s) => [s.name, s.rank])).toEqual([['Bravo', 1]])
    expect(qualifying).toEqual([{ ...clans[0], matches: 1, required: 5 }])
  })

  it('à performance égale, le clan qui a le plus de parties est le moins tiré vers la moyenne', () => {
    // Alpha et Bravo jouent pareil (2e place, 600 dégâts), au-dessus de Charlie qui tire la moyenne vers le bas.
    const rows = [...many(1, 5, 2, 600, 4, 3), ...many(2, 30, 2, 600, 4, 3), ...many(3, 30, 20, 150, 1, 1)]
    const { standings } = leagueTableBetween(rows, clans, null, null, 5)
    const alpha = standings.find((s) => s.name === 'Alpha')!
    const bravo = standings.find((s) => s.name === 'Bravo')!
    expect(alpha.rawScore).toBe(bravo.rawScore)
    expect(bravo.powerScore).toBeGreaterThan(alpha.powerScore)
    expect(bravo.rawScore - bravo.powerScore).toBeLessThan(alpha.rawScore - alpha.powerScore)
    expect(standings.map((s) => s.name)).toEqual(['Bravo', 'Alpha', 'Charlie'])
  })

  it('une 2e place rapporte des points (6), alors qu’elle ne comptait pas dans l’ancien win rate', () => {
    const rows = [...many(1, 5, 2, 400), ...many(2, 5, 15, 400)]
    const { standings } = leagueTableBetween(rows, clans, null, null, 5)
    const alpha = standings.find((s) => s.name === 'Alpha')!
    expect(alpha).toMatchObject({ winRate: 0, avgPlacementPoints: 6 })
    expect(alpha.rawScore).toBe(6 * PLACEMENT_WEIGHT + 400)
    expect(standings[0].name).toBe('Alpha')
  })

  it('score moyen de la ligue : totaux mis en commun, clans en qualification compris — pas la moyenne des clans', () => {
    // Delta : 1 partie gagnée à 2 000 dégâts (en qualification) ; Bravo : 9 parties, 15e, 200 dégâts.
    const rows = [...many(4, 1, 1, 2000), ...many(2, 9, 15, 200)]
    const { league, qualifying } = leagueTableBetween(rows, clans, null, null, 5)
    expect(qualifying.map((q) => q.name)).toEqual(['Delta'])
    expect(league.matches).toBe(10)
    expect(league.avgPlacementPoints).toBe(1)
    expect(league.avgDamage).toBe(380)
    expect(league.rawScore).toBe(1 * PLACEMENT_WEIGHT + 380)
  })

  it('seuils par défaut : 5 la semaine, 15 le mois, 30 pour « Tous », pour chaque type de partie', () => {
    for (const thresholds of Object.values(DEFAULT_LEAGUE_SETTINGS.minMatches)) expect(thresholds).toEqual({ week: 5, month: 15, all: 30 })
  })

  it('parts de chaque terme dans un score brut (cible ≈ 40 % pour le placement)', () => {
    const shares = scoreShares({ avgPlacementPoints: 2, avgDamage: 400, avgKills: 3, avgKnocks: 2 })
    expect(shares.placement).toBeCloseTo(500 / 940)
    expect(shares.placement + shares.damage + shares.kills + shares.knocks).toBeCloseTo(1)
  })
})

describe('réglages du SuperUser', () => {
  it('barème et coefficients réglés : une 9e place rapporte, le placement compte moins', () => {
    const settings = withSettings({ placementPoints: [12, 8, 6, 5, 4, 3, 2, 2, 1], placementWeight: 170 })
    expect(placementPoints(9, settings.placementPoints)).toBe(1)
    expect(clanRawScore({ avgPlacementPoints: 2, avgDamage: 400, avgKills: 3, avgKnocks: 2 }, settings)).toBe(2 * 170 + 400 + 30 + 10)
    const rows = many(1, 5, 9, 400)
    expect(leagueTableBetween(rows, clans, null, null, 5, settings).standings[0].avgPlacementPoints).toBe(1)
    expect(leagueTableBetween(rows, clans, null, null, 5).standings[0].avgPlacementPoints).toBe(0)
  })

  it('M = 0 : plus de pondération, le Power score égale le score brut', () => {
    const rows = [...many(1, 5, 2, 600), ...many(2, 30, 20, 150)]
    const { standings } = leagueTableBetween(rows, clans, null, null, 5, withSettings({ priorMatches: 0 }))
    for (const standing of standings) expect(standing.powerScore).toBe(standing.rawScore)
  })

  it('zone et titres réglés : zone jusqu’au 5e, titres dès 1 partie', () => {
    const ranked = Array.from({ length: 11 }, (_, index) => ({ position: index + 1 }))
    expect(leagueZones(ranked, 5).zone.length).toBe(2)
    expect(leagueZones(ranked, 5).blue[0].position).toBe(6)
    const week = standingsBetween(ROWS.slice(0, 3), clans, null, null, 1)
    expect(leagueTitles(week, null).damage).toBeNull()
    expect(leagueTitles(week, null, 1).damage?.name).toBe('Alpha')
  })
})

describe('types de partie', () => {
  it('Normal, Ranked, Casual (lobbies de bots compris), Tournois / Custom ; Normal par défaut', () => {
    expect(leagueMatchTypeValues('official')).toEqual(['official'])
    expect(leagueMatchTypeValues('competitive')).toEqual(['competitive'])
    expect(leagueMatchTypeValues('casual')).toEqual(['casual', 'airoyale'])
    expect(leagueMatchTypeValues('custom')).toEqual(['custom'])
    expect(parseLeagueMatchType('competitive')).toBe('competitive')
    expect(parseLeagueMatchType('all')).toBe('official')
    expect(parseLeagueMatchType(null)).toBe('official')
  })
})

describe('classement', () => {
  it('seuls les clans qui ont joué assez sont classés, bornes [from, to[', () => {
    const monday = standingsBetween(ROWS, clans, new Date('2026-09-21T00:00:00Z'), new Date('2026-09-22T06:00:00Z'), 1)
    expect(monday.map((s) => [s.name, s.rank, s.matches])).toEqual([
      ['Alpha', 1, 1],
      ['Bravo', 2, 1],
      ['Charlie', 3, 1],
    ])
    const week = standingsBetween(ROWS, clans, null, null, 1)
    expect(week.map((s) => s.name)).toEqual(['Bravo', 'Alpha', 'Charlie'])
    expect(week[0]).toMatchObject({ matches: 3, wins: 2, avgDamage: 2000 / 3, avgPlacementPoints: (1 + 10 + 10) / 3 })
    expect(week.some((s) => s.name === 'Delta')).toBe(false)
    expect(standingsBetween(ROWS, clans, null, null, 3).map((s) => s.name)).toEqual(['Bravo'])
  })

  it('tri par critère (points de placement compris), cible du clan juste devant', () => {
    const week = standingsBetween(ROWS, clans, null, null, 1)
    const byKnocks = rankByCriterion(week, 'knocks')
    // Knocks moyens : Bravo 4, Alpha 2, Charlie 2 (égalité départagée par le Power score).
    expect(byKnocks.map((s) => [s.name, s.position])).toEqual([
      ['Bravo', 1],
      ['Alpha', 2],
      ['Charlie', 3],
    ])
    expect(targetAhead(byKnocks, 1, 'knocks')).toEqual({ name: 'Bravo', gap: '2,0' })
    expect(targetAhead(byKnocks, 2, 'knocks')).toBeNull()
    // Points de placement moyens : Bravo 7, Alpha 5 (10 + 0), Charlie 3 (0 + 6).
    expect(rankByCriterion(week, 'placement').map((s) => s.name)).toEqual(['Bravo', 'Alpha', 'Charlie'])
  })

  it('zones : podium 1–3, dans la zone 4–8, blue zone ensuite', () => {
    const ranked = Array.from({ length: 11 }, (_, index) => ({ position: index + 1 }))
    const { podium, zone, blue } = leagueZones(ranked)
    expect([podium.length, zone.length, blue.length]).toEqual([3, 5, 3])
    expect(blue[0].position).toBe(9)
  })
})

describe('fil de la ligue', () => {
  const standing = (clanId: number, rank: number): LeagueStanding => ({
    ...clans[clanId - 1],
    rank,
    matches: 1,
    wins: 0,
    winRate: 0,
    avgPlacementPoints: 0,
    avgDamage: 0,
    avgKills: 0,
    avgKnocks: 0,
    rawScore: 0,
    powerScore: 0,
  })

  it('prise de la 1re place, remontée, dépassement ; rien au premier jour de la période', () => {
    const before = [standing(1, 1), standing(2, 2), standing(3, 3), standing(4, 4)]
    const after = [standing(2, 1), standing(1, 2), standing(4, 3), standing(3, 4)]
    expect(feedBetween(before, after, '2026-09-22').map((event) => `${event.clan} ${event.text}`)).toEqual([
      'Bravo a sorti Alpha de la 1re place',
      'Delta passe devant Charlie',
    ])
    expect(feedBetween([], after, '2026-09-22')).toEqual([])
  })

  it('entrée dans la zone et chute en blue zone', () => {
    const ordered = (order: number[]) => order.map((clanId, index) => ({ ...standing(1, index + 1), clanId, name: `Clan ${clanId}` }))
    const before = ordered([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    const after = ordered([1, 2, 3, 4, 5, 6, 7, 10, 8, 9])
    const events = feedBetween(before, after, '2026-09-22').map((event) => `${event.clan} ${event.text}`)
    expect(events).toEqual(['Clan 10 entre dans la zone (8e)', 'Clan 8 tombe en blue zone'])
  })

  it('soirée par soirée, les plus récents d’abord', () => {
    const feed = leagueFeed(ROWS, clans, null, ['2026-09-20', '2026-09-21', '2026-09-22'], 1)
    expect(feed.map((event) => `${event.date} ${event.clan} ${event.text}`)).toEqual(['2026-09-22 Bravo a sorti Alpha de la 1re place'])
  })

  it('franchir le seuil n’est pas un événement : Delta entre directement 1er sans événement', () => {
    // Lundi : Alpha et Bravo classés (2 parties chacun, seuil 2). Mardi : Delta atteint le seuil avec 2 victoires.
    const rows = [
      ...many(1, 2, 3, 500, 3, 2, '2026-09-21T18:00:00Z'),
      ...many(2, 2, 6, 400, 2, 2, '2026-09-21T18:30:00Z'),
      ...many(4, 1, 1, 900, 8, 6, '2026-09-21T20:00:00Z'),
      ...many(4, 1, 1, 900, 8, 6, '2026-09-22T19:00:00Z'),
    ]
    const tuesday = standingsBetween(rows, clans, null, null, 2)
    expect(tuesday[0].name).toBe('Delta')
    const feed = leagueFeed(rows, clans, null, ['2026-09-21', '2026-09-22'], 2)
    expect(feed.some((event) => event.clan === 'Delta')).toBe(false)
  })
})

describe('titres', () => {
  it('clans classés seulement ; meilleure remontée par rapport à la période précédente', () => {
    const week = standingsBetween(ROWS, clans, null, null, 1)
    const titles = leagueTitles(week, new Map([[1, 1], [2, 3], [3, 2]]))
    expect(titles.damage?.name).toBe('Bravo')
    expect(titles.knocks?.name).toBe('Bravo')
    expect(titles.climb).toEqual({ clanId: 2, name: 'Bravo', places: 2 })
    expect(leagueTitles(week, null).climb).toBeNull()
    expect(leagueTitles(standingsBetween(ROWS.slice(0, 3), clans, null, null, 1), null).damage).toBeNull()
  })
})

describe('bots et équipe : neutres tant que le SuperUser ne les ouvre pas', () => {
  /** Les mêmes parties, avec et sans les nouvelles données : rien ne doit changer avec les réglages par défaut. */
  const enriched = ROWS.map((entry, index) => ({ ...entry, bots: 55, gameMode: 'squad-fpp', members: (index % 4) + 1, assists: index, revives: index, knocksTaken: index + 1 }))

  it('scores, rangs et moyennes identiques au calcul d’avant, parties pleines de bots comprises', () => {
    const before = leagueTableBetween(ROWS, clans, null, null, 1)
    const after = leagueTableBetween(enriched, clans, null, null, 1)
    expect(after).toEqual(before)
    expect(after.league.scored).toEqual({
      avgPlacementPoints: after.league.avgPlacementPoints,
      avgDamage: after.league.avgDamage,
      avgKills: after.league.avgKills,
      avgKnocks: after.league.avgKnocks,
    })
    for (const standing of after.standings) {
      expect(standing).toMatchObject({ team: null, easyShare: null })
      expect(standing.powerScore).toBe(
        (standing.matches * standing.rawScore + LEAGUE_PRIOR_MATCHES * after.league.rawScore) / (standing.matches + LEAGUE_PRIOR_MATCHES)
      )
    }
  })

  it('valeurs par défaut : 100 % partout, catégorie fermée, facteur 1', () => {
    expect(botRuleActive(DEFAULT_LEAGUE_SETTINGS)).toBe(false)
    expect([0, 19, 20, 40, 99, null].map((bots) => botGamePercent(bots))).toEqual([100, 100, 100, 100, 100, 100])
    expect(teamFactor(100)).toBe(1)
    expect(leagueCriteria(DEFAULT_LEAGUE_SETTINGS).map((entry) => entry.key)).toEqual(['power', 'placement', 'winRate', 'damage', 'kills', 'knocks'])
    expect(leagueCriteria(undefined).some((entry) => entry.key === 'team')).toBe(false)
  })
})

describe('parties pleines de bots', () => {
  const settings = withSettings(PROPOSED_BOT_RULE)
  const withBots = (rows: LeagueMatchRow[], bots: number | null) => rows.map((entry) => ({ ...entry, bots }))

  it('paliers : moins de 20 bots ou inconnu 100 %, 20 à 39 60 %, 40 et plus 50 %', () => {
    expect([null, undefined, 0, 19, 20, 39, 40, 90].map((bots) => botGamePercent(bots, settings))).toEqual([100, 100, 100, 100, 60, 60, 50, 50])
    expect(botRuleActive(settings)).toBe(true)
  })

  it('une partie à 40 bots rapporte la moitié du score ; les moyennes affichées et les victoires restent entières', () => {
    const rows = [...withBots(many(1, 6, 1, 800, 6, 4), 45), ...withBots(many(2, 6, 1, 800, 6, 4), 5)]
    const { standings } = leagueTableBetween(rows, clans, null, null, 5, settings)
    const [bravo, alpha] = standings
    expect([bravo.name, alpha.name]).toEqual(['Bravo', 'Alpha'])
    expect(alpha.rawScore).toBeCloseTo(bravo.rawScore / 2)
    for (const key of ['wins', 'winRate', 'avgPlacementPoints', 'avgDamage', 'avgKills', 'avgKnocks'] as const) expect(alpha[key]).toBe(bravo[key])
    expect([alpha.easyShare, bravo.easyShare]).toEqual([1, 0])
  })

  it('bots inconnus : partie comptée en entier, et pas de part de parties faciles', () => {
    const { standings } = leagueTableBetween(withBots(many(1, 6, 1, 800), null), clans, null, null, 5, settings)
    expect(standings[0].rawScore).toBe(10 * PLACEMENT_WEIGHT + 800)
    expect(standings[0].easyShare).toBeNull()
  })

  it('part des parties faciles : seulement parmi celles dont les bots sont connus', () => {
    const rows = [...withBots(many(1, 3, 1, 800), 30), ...withBots(many(1, 1, 1, 800), 3), ...withBots(many(1, 4, 1, 800), null)]
    expect(leagueTableBetween(rows, clans, null, null, 5, settings).standings[0].easyShare).toBe(0.75)
  })

  it('le score moyen de la ligue est réduit de la même façon', () => {
    const rows = [...withBots(many(1, 5, 1, 1000), 45), ...withBots(many(2, 5, 1, 1000), 0)]
    const { league } = leagueTableBetween(rows, clans, null, null, 5, settings)
    expect(league.avgDamage).toBe(1000)
    expect(league.scored.avgDamage).toBe(750)
    expect(league.rawScore).toBeCloseTo(0.75 * (10 * PLACEMENT_WEIGHT + 1000))
  })
})

describe('esprit d’équipe', () => {
  const settings = withSettings(PROPOSED_TEAM_RULE)
  type Extra = { gameMode?: string; members?: number; assists?: number; revives?: number | null; knocksTaken?: number | null }
  const team = (rows: LeagueMatchRow[], extra: Extra): LeagueMatchRow[] => rows.map((entry) => ({ ...entry, gameMode: 'squad-fpp', ...extra }))

  it('places d’une équipe : duo 2, squad 4, rien en solo, TDM ou mode inconnu', () => {
    expect(['duo', 'duo-fpp', 'squad', 'squad-fpp', 'esports-squad-fpp', 'solo', 'tdm', null, undefined].map(teamCapacity)).toEqual([2, 2, 4, 4, 4, null, null, null, null])
  })

  it('note de 0 à 100 : 0 le plus bas, 100 le plus haut, à égalité la même, 50 sans comparaison possible', () => {
    expect([1, 2, 3].map((value) => percentileOf(value, [1, 2, 3]))).toEqual([0, 50, 100])
    expect(percentileOf(2, [2, 2, 5])).toBe(25)
    expect(percentileOf(3, [3, null])).toBe(50)
    expect(percentileOf(null, [1, 2])).toBe(50)
  })

  it('un duo de deux membres vaut un squad au complet', () => {
    const rows = [...team(many(1, 40, 5, 400), { gameMode: 'duo-fpp', members: 2 }), ...team(many(2, 40, 5, 400), { members: 4 }), ...team(many(3, 40, 5, 400), { members: 2 })]
    const { standings } = leagueTableBetween(rows, clans, null, null, 5, settings)
    const of = (name: string) => standings.find((entry) => entry.name === name)!.team!
    expect([of('Alpha').seats, of('Bravo').seats, of('Charlie').seats]).toEqual([1, 1, 0.5])
    expect(of('Alpha').index).toBe(of('Bravo').index)
    expect(of('Charlie').index).toBeLessThan(of('Alpha').index)
  })

  it('deux équipes du clan dans la même partie : jamais plus qu’une équipe complète', () => {
    const { standings } = leagueTableBetween(team(many(1, 5, 5, 400), { members: 7 }), clans, null, null, 5, settings)
    expect(standings[0].team!.seats).toBe(1)
  })

  it('réanimations : seules les parties analysées comptent, sans chute ni kill la mesure reste neutre', () => {
    const rows = [
      ...team(many(1, 5, 5, 400, 2), { members: 4, revives: 3, knocksTaken: 4, assists: 1 }),
      ...team(many(1, 5, 5, 400, 2), { members: 4, revives: null, knocksTaken: null, assists: 1 }),
      ...team(many(2, 10, 5, 400, 0), { members: 4, revives: 0, knocksTaken: 0, assists: 0 }),
    ]
    const { standings } = leagueTableBetween(rows, clans, null, null, 5, settings)
    expect(standings.find((entry) => entry.name === 'Alpha')!.team).toMatchObject({ reviveRate: 0.75, assistsPerKill: 0.5 })
    expect(standings.find((entry) => entry.name === 'Bravo')!.team).toMatchObject({ reviveRate: null, assistsPerKill: null, index: 50 })
  })

  it('peu de parties : l’indice reste près de 50 ; beaucoup : il s’en éloigne', () => {
    const at = (count: number) => {
      const rows = [...team(many(1, count, 5, 400, 2), { members: 4, assists: 2 }), ...team(many(2, count, 5, 400, 2), { members: 1, assists: 0 })]
      return leagueTableBetween(rows, clans, null, null, 5, settings).standings.find((entry) => entry.name === 'Alpha')!.team!.index
    }
    expect(at(5)).toBeGreaterThan(50)
    expect(at(5)).toBeLessThan(60)
    expect(at(100)).toBeGreaterThan(75)
  })

  it('facteur : 0,90 à l’indice 0, 1 à 50, 1,10 à 100 ; 1 si l’effet est à zéro', () => {
    expect([0, 50, 100].map((index) => teamFactor(index, settings))).toEqual([0.9, 1, 1.1])
    expect(teamFactor(100, { teamEnabled: true, teamAmplitude: 0 })).toBe(1)
    expect(teamFactor(100, { teamEnabled: false, teamAmplitude: 10 })).toBe(1)
    expect(teamFactor(null, settings)).toBe(1)
  })

  it('à niveau égal, le clan qui joue ensemble passe devant ; le score brut ne change pas', () => {
    const rows = [...team(many(1, 30, 5, 400, 2), { members: 1 }), ...team(many(2, 30, 5, 400, 2), { members: 4 })]
    const { standings, league } = leagueTableBetween(rows, clans, null, null, 5, settings)
    expect(standings.map((entry) => entry.name)).toEqual(['Bravo', 'Alpha'])
    expect(standings[0].rawScore).toBe(standings[1].rawScore)
    expect(standings[0].powerScore).toBeCloseTo(league.rawScore * teamFactor(standings[0].team!.index, settings))
  })

  it('catégorie ouverte sans effet : l’indice s’affiche, le Power score reste le même', () => {
    const rows = [...team(many(1, 30, 5, 400, 2), { members: 1 }), ...team(many(2, 30, 5, 400, 2), { members: 4 })]
    const open = leagueTableBetween(rows, clans, null, null, 5, withSettings({ teamEnabled: true, teamAmplitude: 0 }))
    const closed = leagueTableBetween(rows, clans, null, null, 5)
    expect(open.standings.map((entry) => entry.powerScore)).toEqual(closed.standings.map((entry) => entry.powerScore))
    expect(open.standings.every((entry) => entry.team !== null)).toBe(true)
  })

  it('catégorie « Équipe » : proposée en dernier quand elle est ouverte, classe par l’indice', () => {
    expect(leagueCriteria(settings).at(-1)).toMatchObject({ key: 'team', label: 'Équipe' })
    const rows = [...team(many(1, 30, 1, 900, 9), { members: 1 }), ...team(many(2, 30, 15, 100, 1), { members: 4, assists: 1 })]
    const { standings } = leagueTableBetween(rows, clans, null, null, 5, settings)
    expect(standings[0].name).toBe('Alpha')
    expect(rankByCriterion(standings, 'team').map((entry) => entry.name)).toEqual(['Bravo', 'Alpha'])
  })

  it('aucun poids d’équipe (réglage abîmé) : indice neutre, jamais une division par zéro', () => {
    const broken = withSettings({ ...PROPOSED_TEAM_RULE, teamSeatsWeight: 0, teamReviveWeight: 0, teamAssistWeight: 0 })
    const { standings } = leagueTableBetween(team(many(1, 5, 5, 400), { members: 4 }), clans, null, null, 5, broken)
    expect(standings[0].team!.index).toBe(50)
  })

  it('bots et équipe ensemble : les deux s’appliquent, l’un après l’autre', () => {
    const both = withSettings({ ...PROPOSED_BOT_RULE, ...PROPOSED_TEAM_RULE })
    const rows = [...team(many(1, 30, 1, 800), { members: 4 }).map((entry) => ({ ...entry, bots: 60 })), ...team(many(2, 30, 1, 800), { members: 1 }).map((entry) => ({ ...entry, bots: 0 }))]
    const { standings, league } = leagueTableBetween(rows, clans, null, null, 5, both)
    const alpha = standings.find((entry) => entry.name === 'Alpha')!
    expect(alpha.rawScore).toBeCloseTo(0.5 * (10 * PLACEMENT_WEIGHT + 800))
    const weighted = (30 * alpha.rawScore + both.priorMatches * league.rawScore) / (30 + both.priorMatches)
    expect(alpha.powerScore).toBeCloseTo(weighted * teamFactor(alpha.team!.index, both))
  })
})
