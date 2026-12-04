/**
 * Ligue des clans — rattrapage des bots et des mises à terre pour les parties d'avant le 2026-12-03
 * (docs/TODO/score-bots-equipe.md §6). À lancer une fois, après le déploiement et la migration
 * `20261203180000_add_league_bots_and_knocks_taken`, AVANT d'ouvrir les règles sur /settings/league.
 *
 *   npx tsx scripts/backfill-league-bots-team.ts                    # simulation : compte, n'écrit rien
 *   npx tsx scripts/backfill-league-bots-team.ts --limit 1000       # simulation sur 1 000 parties
 *   npx tsx scripts/backfill-league-bots-team.ts --apply            # ÉCRIT dans la base
 *   npx tsx scripts/backfill-league-bots-team.ts --apply --after ID # reprend après cette partie
 *
 * Ne remplit que les valeurs vides : relançable sans risque.
 */
import { backfillLeagueData } from '../src/lib/league-data-backfill'
import { prisma } from '../src/lib/prisma'

const args = process.argv.slice(2)
const valueOf = (flag: string) => {
  const index = args.indexOf(flag)
  return index === -1 ? undefined : args[index + 1]
}
const integer = new Intl.NumberFormat('fr-FR')

async function main() {
  const write = args.includes('--apply')
  const limit = valueOf('--limit') ? Number(valueOf('--limit')) : undefined
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) throw new Error('--limit attend un nombre entier de parties')
  const started = Date.now()
  console.log(write ? 'ÉCRITURE dans la base' : 'Simulation : rien n’est écrit')
  let lastLog = 0
  const total = await backfillLeagueData({
    write,
    limit,
    after: valueOf('--after'),
    pauseMs: 150,
    onPage: (progress) => {
      if (Date.now() - lastLog < 5_000) return
      lastLog = Date.now()
      console.log(
        `  ${integer.format(progress.matches)} parties lues · bots ${integer.format(progress.botCounts)} · mises à terre ${integer.format(progress.knocksTaken)} · reprise : --after ${progress.lastSquadMatchId}`
      )
    },
  })
  console.log(`\nParties lues : ${integer.format(total.matches)} en ${Math.round((Date.now() - started) / 1000)} s`)
  console.log(`Nombre de bots ${write ? 'écrit' : 'à écrire'} : ${integer.format(total.botCounts)} parties (${integer.format(total.botCountsUnknown)} restent inconnues, comptées en entier)`)
  console.log(`Mises à terre ${write ? 'écrites' : 'à écrire'} : ${integer.format(total.knocksTaken)} joueurs × parties`)
  if (!write) console.log('\nRelance avec --apply pour écrire.')
}

main()
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
