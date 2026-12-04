import type { Prisma, PrismaClient } from '@prisma/client'
import { describe, expect, it, vi } from 'vitest'

import { backfillLeagueData, leagueBackfillPage } from './league-data-backfill'

/** Rattrapage de la Ligue (bots, mises à terre). Client Prisma simulé : aucun accès à la base. */

describe('leagueBackfillPage', () => {
  it('bots : seulement les parties vides dont une ligne `Match` donne le nombre, zéro compris', () => {
    const page = leagueBackfillPage(
      [
        { id: 'a', pubgMatchId: 'pa', botCount: null },
        { id: 'b', pubgMatchId: 'pb', botCount: 7 },
        { id: 'c', pubgMatchId: 'pc', botCount: null },
        { id: 'd', pubgMatchId: 'pd', botCount: null },
      ],
      [],
      new Map([['pa', 0], ['pb', 99], ['pd', 0]]),
      []
    )
    expect([...page.botCounts]).toEqual([[0, ['a', 'd']]])
  })

  it('mises à terre : zéro pour un joueur vu jamais tombé, rien pour un joueur absent ou une partie sans donnée', () => {
    const member = (id: string, squadMatchId: string, memberId: number) => ({ id, squadMatchId, memberId })
    const page = leagueBackfillPage(
      [],
      [member('s1', 'a', 1), member('s2', 'a', 2), member('s3', 'a', 3), member('s4', 'old', 1)],
      new Map(),
      [
        { squadMatchId: 'a', memberId: 1, taken: 2n, knockCells: 2n },
        { squadMatchId: 'a', memberId: 2, taken: 0n, knockCells: 0n },
        { squadMatchId: 'old', memberId: 1, taken: 0n, knockCells: 0n },
      ]
    )
    expect([...page.knocksTaken]).toEqual([[2, ['s1']], [0, ['s2']]])
  })
})

describe('backfillLeagueData', () => {
  function fakeClient() {
    const pages = [
      [{ id: 'a', pubgMatchId: 'pa', botCount: null }, { id: 'b', pubgMatchId: 'pb', botCount: null }],
      [{ id: 'c', pubgMatchId: 'pc', botCount: 3 }],
      [],
    ]
    const queries: string[] = []
    const queryRaw = vi.fn(async (query: Prisma.Sql) => {
      queries.push(query.sql)
      if (query.sql.includes('FROM SquadMatch')) return pages.shift() ?? []
      if (query.sql.includes('FROM `Match`')) return [{ pubgMatchId: 'pa', bots: 42n }]
      if (query.sql.includes('FROM SquadMember')) return query.values.includes('a') ? [{ id: 's1', squadMatchId: 'a', memberId: 1 }] : []
      return [{ squadMatchId: 'a', memberId: 1, taken: 1n, knockCells: 1n }]
    })
    const squadMatch = { updateMany: vi.fn().mockResolvedValue({ count: 1 }) }
    const squadMember = { updateMany: vi.fn().mockResolvedValue({ count: 1 }) }
    return { client: { $queryRaw: queryRaw, squadMatch, squadMember } as unknown as PrismaClient, squadMatch, squadMember, queries }
  }

  it('simulation par défaut : compte tout, n’écrit rien', async () => {
    const { client, squadMatch, squadMember } = fakeClient()
    expect(await backfillLeagueData({ client })).toEqual({ matches: 3, botCounts: 1, botCountsUnknown: 1, knocksTaken: 1, lastSquadMatchId: 'c' })
    expect(squadMatch.updateMany).not.toHaveBeenCalled()
    expect(squadMember.updateMany).not.toHaveBeenCalled()
  })

  it('écriture : seulement les valeurs encore vides', async () => {
    const { client, squadMatch, squadMember } = fakeClient()
    await backfillLeagueData({ client, write: true })
    expect(squadMatch.updateMany.mock.calls).toEqual([[{ where: { id: { in: ['a'] }, botCount: null }, data: { botCount: 42 } }]])
    expect(squadMember.updateMany.mock.calls).toEqual([[{ where: { id: { in: ['s1'] }, knocksTaken: null }, data: { knocksTaken: 1 } }]])
  })

  it('ne relit ni `Match` ni les cellules pour une page déjà remplie', async () => {
    const { client, queries } = fakeClient()
    await backfillLeagueData({ client })
    expect(queries.filter((sql) => sql.includes('FROM `Match`'))).toHaveLength(1)
    expect(queries.filter((sql) => sql.includes('PositionMetricCell'))).toHaveLength(1)
  })
})
