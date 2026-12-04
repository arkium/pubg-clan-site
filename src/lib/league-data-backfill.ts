import { Prisma, type PrismaClient } from '@prisma/client'

import { prisma } from '@/lib/prisma'

/**
 * Rattrapage des deux données de la Ligue pour les parties d'avant le 2026-12-03 (docs/TODO/score-bots-equipe.md §6),
 * lancé par `scripts/backfill-league-bots-team.ts` :
 *  - `SquadMatch.botCount`, repris de `Match.botCount` (même partie PUBG) ;
 *  - `SquadMember.knocksTaken`, compté dans `PositionMetricCell` (`knockout_taken`).
 *
 * **Simulation par défaut.** Ne remplit que ce qui est vide : relançable, et sans effet sur ce que l'import ou le worker
 * ont écrit entre-temps (l'écriture revérifie que la valeur est toujours vide).
 */

type MatchRow = { id: string; pubgMatchId: string; botCount: number | null }
type MemberRow = { id: string; squadMatchId: string; memberId: number }
type CellRow = { squadMatchId: string; memberId: number; taken: number | bigint; knockCells: number | bigint }

/** Valeur → identifiants de lignes à mettre à jour : une écriture par valeur. */
type Updates = Map<number, string[]>

export type LeagueBackfillPage = {
  matches: number
  botCounts: Updates
  knocksTaken: Updates
}

export type LeagueBackfillTotal = {
  matches: number
  botCounts: number
  /** Parties sans nombre de bots et sans ligne `Match` qui le donne : elles restent inconnues (comptées 100 %). */
  botCountsUnknown: number
  knocksTaken: number
  lastSquadMatchId: string | null
}

function push(updates: Updates, value: number, id: string) {
  const ids = updates.get(value)
  if (ids) ids.push(id)
  else updates.set(value, [id])
}

/**
 * Ce qu'une page doit écrire. Mises à terre : un membre sans aucune cellule n'a pas été vu par la télémétrie, il reste
 * inconnu ; une partie sans aucune cellule de mise à terre aussi — soit elles n'étaient pas gardées, soit personne n'est
 * tombé, et dans les deux cas elle n'apporterait rien à la mesure.
 */
export function leagueBackfillPage(matches: readonly MatchRow[], members: readonly MemberRow[], bots: ReadonlyMap<string, number>, cells: readonly CellRow[]): LeagueBackfillPage {
  const botCounts: Updates = new Map()
  for (const match of matches) {
    const count = match.botCount === null ? bots.get(match.pubgMatchId) : undefined
    if (count !== undefined) push(botCounts, count, match.id)
  }
  const knocksKept = new Set(cells.filter((cell) => Number(cell.knockCells) > 0).map((cell) => cell.squadMatchId))
  const taken = new Map(cells.map((cell) => [`${cell.squadMatchId}:${cell.memberId}`, Number(cell.taken)]))
  const knocksTaken: Updates = new Map()
  for (const member of members) {
    const value = knocksKept.has(member.squadMatchId) ? taken.get(`${member.squadMatchId}:${member.memberId}`) : undefined
    if (value !== undefined) push(knocksTaken, value, member.id)
  }
  return { matches: matches.length, botCounts, knocksTaken }
}

const countOf = (updates: Updates) => [...updates.values()].reduce((sum, ids) => sum + ids.length, 0)

export async function backfillLeagueData(
  input: {
    write?: boolean
    limit?: number
    pageSize?: number
    after?: string
    /** Pause entre deux pages écrites : le site et les workers partagent le même serveur. */
    pauseMs?: number
    client?: PrismaClient
    onPage?: (total: LeagueBackfillTotal) => void
  } = {}
): Promise<LeagueBackfillTotal> {
  const client = input.client ?? prisma
  const pageSize = Math.max(1, Math.min(input.pageSize ?? 300, 1_000))
  const limit = Math.max(1, input.limit ?? Number.MAX_SAFE_INTEGER)
  const total: LeagueBackfillTotal = { matches: 0, botCounts: 0, botCountsUnknown: 0, knocksTaken: 0, lastSquadMatchId: input.after ?? null }

  while (total.matches < limit) {
    const after = total.lastSquadMatchId ?? ''
    const matches = await client.$queryRaw<MatchRow[]>(Prisma.sql`
      SELECT id, pubgMatchId, botCount FROM SquadMatch WHERE id > ${after} ORDER BY id LIMIT ${Math.min(pageSize, limit - total.matches)}
    `)
    if (matches.length === 0) break
    const ids = matches.map((match) => match.id)
    const withoutBots = matches.filter((match) => match.botCount === null).map((match) => match.pubgMatchId)

    // Index `idx_match_pubg_match_id` : les seules parties de la page, jamais la table `Match` entière.
    const botRows =
      withoutBots.length > 0
        ? await client.$queryRaw<Array<{ pubgMatchId: string; bots: number | bigint | null }>>(Prisma.sql`
            SELECT pubgMatchId, MAX(botCount) AS bots FROM \`Match\`
            WHERE pubgMatchId IN (${Prisma.join(withoutBots)}) AND botCount IS NOT NULL
            GROUP BY pubgMatchId
          `)
        : []
    const members = await client.$queryRaw<MemberRow[]>(Prisma.sql`
      SELECT id, squadMatchId, memberId FROM SquadMember WHERE squadMatchId IN (${Prisma.join(ids)}) AND knocksTaken IS NULL
    `)
    const missing = [...new Set(members.map((member) => member.squadMatchId))]
    const cells =
      missing.length > 0
        ? await client.$queryRaw<CellRow[]>(Prisma.sql`
            SELECT squadMatchId, memberId,
                   SUM(CASE WHEN metric = 'knockout_taken' THEN eventCount ELSE 0 END) AS taken,
                   SUM(CASE WHEN metric IN ('knockout_taken', 'knockout_dealt') THEN 1 ELSE 0 END) AS knockCells
            FROM PositionMetricCell
            WHERE squadMatchId IN (${Prisma.join(missing)})
            GROUP BY squadMatchId, memberId
          `)
        : []

    const page = leagueBackfillPage(matches, members, new Map(botRows.flatMap((row) => (row.bots === null ? [] : [[row.pubgMatchId, Number(row.bots)] as const]))), cells)
    if (input.write) {
      for (const [botCount, matchIds] of page.botCounts) await client.squadMatch.updateMany({ where: { id: { in: matchIds }, botCount: null }, data: { botCount } })
      for (const [knocksTaken, memberIds] of page.knocksTaken) await client.squadMember.updateMany({ where: { id: { in: memberIds }, knocksTaken: null }, data: { knocksTaken } })
    }

    total.matches += page.matches
    total.botCounts += countOf(page.botCounts)
    total.botCountsUnknown += withoutBots.length - countOf(page.botCounts)
    total.knocksTaken += countOf(page.knocksTaken)
    total.lastSquadMatchId = ids[ids.length - 1]
    input.onPage?.({ ...total })
    if (input.write && input.pauseMs) await new Promise((resolve) => setTimeout(resolve, input.pauseMs))
  }
  return total
}
