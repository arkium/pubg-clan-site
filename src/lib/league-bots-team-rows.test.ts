import type { Prisma } from '@prisma/client'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { createSquadLobbyDb } from './test-stubs/sqlite-lobby'

/**
 * Bots et esprit d'équipe de la Ligue (docs/features/ligue-clans.md §1 ter) : la vraie requête de `loadLeagueRows` tourne
 * sur une base SQLite en mémoire, et l'import écrit le nombre de bots. Aucun accès à la base réelle.
 */

const lobby = createSquadLobbyDb({
  members: [
    { id: 11, clanId: 1 },
    { id: 12, clanId: 1 },
    { id: 13, clanId: 1, isActive: false },
    { id: 21, clanId: 2 },
  ],
  matches: [
    { id: 'm1', placement: 1, createdAt: '2026-11-10T20:00:00.000Z', gameMode: 'squad-fpp', botCount: 45 },
    { id: 'm2', placement: 4, createdAt: '2026-11-10T21:00:00.000Z', gameMode: 'duo' },
  ],
  squadMembers: [
    { squadMatchId: 'm1', memberId: 11, placement: 1, kills: 3, assists: 2, revives: 1, knocksTaken: 2 },
    // Télémétrie pas encore analysée pour ce joueur : ses réanimations ne comptent pas non plus.
    { squadMatchId: 'm1', memberId: 12, placement: 1, kills: 1, assists: 1, revives: 5, knocksTaken: null },
    // Membre parti : hors de la ligne de son ancien clan.
    { squadMatchId: 'm1', memberId: 13, placement: 1, kills: 9, assists: 9, revives: 9, knocksTaken: 9 },
    { squadMatchId: 'm1', memberId: 21, placement: 7, kills: 2, assists: 0, revives: 0, knocksTaken: 0 },
    { squadMatchId: 'm2', memberId: 11, placement: 4 },
    { squadMatchId: 'm2', memberId: 12, placement: 4 },
  ],
})
afterAll(() => lobby.close())

const mocks = vi.hoisted(() => ({
  queryRaw: vi.fn(),
  clanFindUnique: vi.fn(),
  findUnique: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    $queryRaw: mocks.queryRaw,
    clan: { findUnique: mocks.clanFindUnique },
    squadMatch: { findUnique: mocks.findUnique, create: mocks.create, update: mocks.update },
  },
}))
vi.mock('@/lib/notification-service', () => ({ notifySquadDetected: vi.fn() }))
vi.mock('@/lib/discord/discord-service', () => ({ notifyTop1IfEligible: vi.fn() }))

import { loadLeagueRows } from './clan-league-service'
import type { ResolvedPubgMatch } from './pubg'
import { analyzeMatchForSquads } from './squad-detector'

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset()
  mocks.queryRaw.mockImplementation((query: Prisma.Sql) => lobby.queryRaw(query))
})

describe('loadLeagueRows — bots et équipe, requête réelle', () => {
  it('une ligne par clan et par partie : bots du lobby, membres actifs présents, réanimations des joueurs analysés', async () => {
    const rows = new Map((await loadLeagueRows(null)).map((row) => [`${row.matchId}:${row.clanId}`, row]))
    expect(rows.get('m1:1')).toMatchObject({ bots: 45, gameMode: 'squad-fpp', members: 2, kills: 4, assists: 3, revives: 1, knocksTaken: 2 })
    expect(rows.get('m1:2')).toMatchObject({ bots: 45, members: 1, revives: 0, knocksTaken: 0 })
  })

  it('bots inconnus et partie pas analysée : `null`', async () => {
    const row = (await loadLeagueRows(null)).find((entry) => entry.matchId === 'm2')
    expect(row).toMatchObject({ bots: null, gameMode: 'duo', members: 2, revives: null, knocksTaken: null })
  })
})

describe('import d’une partie — nombre de bots', () => {
  const participant = (playerId: string, playerName: string) => ({ playerId, playerName, kills: 0, damageDealt: 0, assists: 0, revives: 0, position: 3 })
  const details = {
    id: 'pubg-1',
    gameMode: 'squad',
    matchType: 'official',
    mapName: 'Baltic_Main',
    createdAt: '2026-11-10T20:00:00Z',
    rosters: [
      { participants: [participant('account.1', 'Menez69'), participant('account.2', 'NovakTV')] },
      { participants: [participant('ai.1', 'Bot1'), participant('ai.2', 'Bot2'), participant('account.9', 'Adverse')] },
      { participants: [participant('ai.2', 'Bot2'), participant('ai.3', 'Bot3')] },
    ],
  } as unknown as ResolvedPubgMatch

  it('écrit le nombre de bots distincts du lobby à la création de la partie', async () => {
    mocks.clanFindUnique.mockResolvedValue({ id: 1, members: [
      { id: 11, displayName: 'Menez69', pubgPlayerName: 'Menez69', pubgAccountId: 'account.1' },
      { id: 12, displayName: 'NovakTV', pubgPlayerName: 'NovakTV', pubgAccountId: 'account.2' },
    ] })
    mocks.findUnique.mockResolvedValue(null)
    mocks.create.mockResolvedValue({ id: 'sm1' })
    await analyzeMatchForSquads(1, details)
    expect(mocks.create).toHaveBeenCalledTimes(1)
    expect(mocks.create.mock.calls[0][0].data).toMatchObject({ pubgMatchId: 'pubg-1', botCount: 3 })
  })
})
