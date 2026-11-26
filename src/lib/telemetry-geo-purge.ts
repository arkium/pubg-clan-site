import { Prisma } from '@prisma/client'
import { GEO_PROTECTED_RETENTION_DAYS, GEO_RETENTION_DAYS } from '@/lib/geo-retention'
import { prisma } from '@/lib/prisma'

/**
 * Purge de l'historique de géolocalisation (`SquadMatchTelemetry.positionSamples` et
 * `.trajectorySegments`) — logique partagée par la page SuperUser, la route API et le cron.
 *
 * Trois contraintes ont façonné ce module, toutes mesurées en production le 2026-09-23
 * (détail dans `docs/TODO/todo.md`, Administration, Lot 2) :
 *
 * 1. **Compter coûte 247 s.** `positionSamples IS NOT NULL` place la colonne dans le read set :
 *    InnoDB va chercher les pages externes du blob et lit les ~22 Go de la table. Aucun index ne
 *    peut aider. Le comptage est donc fait UNE fois par nuit, pour TOUS les seuils à la fois
 *    (une seule passe suffit), et le résultat est servi depuis `AppConfig`.
 * 2. **La borne est figée à minuit.** Comptage et purge partageaient chacun leur propre `NOW()`,
 *    d'où un écart constaté entre le nombre annoncé et le nombre réellement purgé. La borne est
 *    désormais « minuit moins N jours » : stable toute la journée, la journée en cours n'entre
 *    jamais dans la cible, et la purge applique exactement la borne annoncée.
 * 3. **La purge s'exécute côté serveur.** Elle était pilotée par le navigateur (une requête par
 *    lot) : quitter la page l'interrompait. L'état vit maintenant en base, la page ne fait que
 *    le lire — on peut fermer l'onglet sans rien casser.
 *
 * Et deux règles ajoutées le 2026-11-26 (docs/ops/database-performance.md §4.4), le comptage étant remonté à 144 s :
 *
 * 4. **Un lot reprend où le précédent s'est arrêté.** Les sélections avancent par curseur sur la clé primaire
 *    (`t.id > dernier id`, `ORDER BY t.id`, `STRAIGHT_JOIN` pour figer le plan) : une purge lit chaque ligne une fois.
 *    Sans curseur, chaque lot reparcourait la table depuis le début et relisait les blobs des matchs récents ou
 *    protégés déjà écartés.
 * 5. **Jamais deux parcours à la fois.** Le comptage tient un bail en base (`GEO_COUNT_LEASE_KEY`) : le cron (process
 *    cron), le bouton « Recompter » et la fin d'une purge (process web) ne comptent jamais ensemble. Comptage et purge
 *    de conservation s'effacent devant une purge manuelle en cours, qui recompte à sa fin.
 */

/** Seuils proposés par l'interface, en jours. `'all'` purge sans condition d'ancienneté. */
export const GEO_PURGE_THRESHOLDS = [7, 14, 30, 60, 90] as const
export type GeoPurgeThreshold = (typeof GEO_PURGE_THRESHOLDS)[number]
export type GeoPurgeSelection = GeoPurgeThreshold | 'all'

export const GEO_PURGE_COUNTS_KEY = 'telemetry_geo_purge_counts'
export const GEO_PURGE_RUN_KEY = 'telemetry_geo_purge_run'
/** Bail du comptage en cours : sa présence (non périmée) interdit d'en lancer un second, quel que soit le process. */
export const GEO_COUNT_LEASE_KEY = 'telemetry_geo_count_lease'

/**
 * Au-delà, un bail est celui d'un process tué en plein comptage, et un nouveau comptage le reprend. Le comptage dure
 * 144 s (mesuré le 2026-11-26) : la marge couvre largement sa croissance.
 */
export const GEO_COUNT_LEASE_STALE_MS = 20 * 60 * 1000

/** Taille d'un lot : ~7 s de sélection et ~11 s d'écriture, mesurées. */
export const GEO_PURGE_BATCH_SIZE = 250

/**
 * Un run dont le battement de cœur date de plus de 10 min a perdu son processus (déploiement,
 * redémarrage). Le plus long lot observé — celui qui parcourt la table sans trouver de candidat —
 * tient en ~3 min : la marge est large.
 */
export const GEO_PURGE_RUN_STALE_MS = 10 * 60 * 1000

/**
 * Durée pendant laquelle le compte rendu d'une purge terminée reste affiché. Au-delà, il n'apprend
 * plus rien et laisse croire qu'une action est en attente.
 */
export const GEO_PURGE_NOTICE_TTL_MS = 24 * 60 * 60 * 1000

/**
 * Matchs gardés plus longtemps par la purge de conservation (`GEO_PROTECTED_RETENTION_DAYS`, `src/lib/geo-retention.ts`)
 * et jamais touchés par la purge manuelle, à la demande de l'exploitant :
 *  - **Top 1** (un joueur suivi classé 1er, `SquadMember.placement = 1`) : les victoires sont les replays qu'on
 *    rejoue. Jamais `SquadMatch.placement`, place du seul clan qui a créé la ligne : la victoire d'un autre clan du
 *    lobby serait purgée (docs/TODO/place-partie-partagee.md). Plus large que la place d'un clan : toute équipe suivie.
 *  - **Matchs personnalisés** (`matchType = 'custom'`) : support des tournois. On protège tous les
 *    customs, pas seulement ceux d'un tournoi existant, parce qu'un tournoi se déclare *après* les
 *    parties : il sélectionne les customs d'une fenêtre de dates (`getTournamentMatches`). Purger
 *    un custom parce qu'aucun tournoi ne le réclame encore interdirait de créer ce tournoi ensuite.
 */
const PROTECTED = Prisma.sql`(m.matchType = 'custom' OR EXISTS (SELECT 1 FROM SquadMember w WHERE w.squadMatchId = m.id AND w.placement = 1))`
/** Les deux formats de stockage coexistent le temps du rattrapage : les quatre colonnes comptent. */
const HAS_GEO = Prisma.sql`(t.positionSamples IS NOT NULL OR t.trajectorySegments IS NOT NULL
  OR t.positionSamplesGz IS NOT NULL OR t.trajectorySegmentsGz IS NOT NULL)`
/** Date de référence d'une ligne : la génération du fichier PUBG, à 31 min près de la date de match. */
const ROW_DATE = Prisma.sql`COALESCE(t.sourceGeneratedAt, t.parsedAt, t.createdAt)`

export type GeoPurgeThresholdCount = {
  /** Borne appliquée (ISO), `null` pour « tous les matchs ». */
  cutoff: string | null
  /** Matchs porteurs de géoloc plus anciens que la borne, protections comprises. */
  targeted: number
  /** Parmi eux, ceux que les protections mettent hors d'atteinte. */
  protectedMatches: number
  /** Ce que la purge retirerait réellement. */
  purgeable: number
}

export type GeoPurgeCounts = {
  computedAt: string
  durationMs: number
  /** Lignes de `SquadMatchTelemetry`, toutes confondues. */
  totalRows: number
  /** Lignes portant encore une géolocalisation. */
  totalWithGeo: number
  /** Protégées sur l'ensemble de la base, indépendamment du seuil. */
  protectedMatches: number
  byThreshold: Record<string, GeoPurgeThresholdCount>
}

export type GeoPurgeRunState = {
  status: 'running' | 'done' | 'cancelled' | 'failed'
  olderThanDays: GeoPurgeSelection
  cutoff: string | null
  target: number
  purged: number
  startedAt: string
  /** Battement de cœur : réécrit à chaque lot, sert à détecter un run orphelin. */
  updatedAt: string
  finishedAt?: string
  error?: string
  cancelRequested?: boolean
}

/**
 * Borne d'ancienneté figée au dernier minuit : le résultat ne bouge pas de la journée et la
 * journée en cours n'est jamais purgée.
 *
 * Minuit du fuseau du processus (UTC en production, heure locale en développement). La borne est
 * donc plus conservatrice que l'ancien « maintenant moins N jours » — de quelques heures, jamais
 * l'inverse : aucun match n'est purgé plus tôt qu'avant.
 */
export function resolveCutoff(selection: GeoPurgeSelection, now: Date = new Date()): Date | null {
  if (selection === 'all') return null
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  midnight.setDate(midnight.getDate() - selection)
  return midnight
}

export function parseSelection(raw: string | number | null | undefined): GeoPurgeSelection {
  if (raw === 'all' || raw === '0' || raw === 0) return 'all'
  const parsed = Number(raw)
  const match = GEO_PURGE_THRESHOLDS.find((d) => d === parsed)
  return match ?? 14
}

// --------------------------------------------------------------------------------------------
// Comptage — une seule passe pour tous les seuils
// --------------------------------------------------------------------------------------------

type CountRow = Record<string, bigint | number | null>

/**
 * Compte, en UN seul parcours, ce que chaque seuil purgerait. Coûte 144 s (2026-11-26, 56 053 lignes dont 36 937 avec
 * géoloc) : réservé au cron et au recomptage explicite, jamais au rendu d'une page. Passer par `refreshGeoPurgeCounts`,
 * qui garantit qu'un seul comptage tourne à la fois.
 */
export async function computeGeoPurgeCounts(now: Date = new Date()): Promise<GeoPurgeCounts> {
  const startedAt = Date.now()
  const cutoffs = GEO_PURGE_THRESHOLDS.map((days) => ({ days, cutoff: resolveCutoff(days, now)! }))

  const perThreshold = cutoffs.flatMap(({ days, cutoff }) => [
    Prisma.sql`SUM(${ROW_DATE} < ${cutoff}) AS t${Prisma.raw(String(days))}`,
    Prisma.sql`SUM(${ROW_DATE} < ${cutoff} AND ${PROTECTED}) AS p${Prisma.raw(String(days))}`,
  ])

  const [row] = await prisma.$queryRaw<CountRow[]>`
    SELECT COUNT(*) AS withGeo,
           SUM(${PROTECTED}) AS protectedAll,
           ${Prisma.join(perThreshold, ', ')}
    FROM SquadMatchTelemetry t
    JOIN SquadMatch m ON m.id = t.squadMatchId
    WHERE ${HAS_GEO}
  `

  const totalRowsRes = await prisma.$queryRaw<Array<{ total: bigint }>>`
    SELECT COUNT(*) AS total FROM SquadMatchTelemetry
  `

  const num = (value: unknown) => Number(value ?? 0)
  const totalWithGeo = num(row?.withGeo)
  const protectedAll = num(row?.protectedAll)

  const byThreshold: Record<string, GeoPurgeThresholdCount> = {}
  for (const { days, cutoff } of cutoffs) {
    const targeted = num(row?.[`t${days}`])
    const protectedMatches = num(row?.[`p${days}`])
    byThreshold[String(days)] = {
      cutoff: cutoff.toISOString(),
      targeted,
      protectedMatches,
      purgeable: Math.max(0, targeted - protectedMatches),
    }
  }
  byThreshold.all = {
    cutoff: null,
    targeted: totalWithGeo,
    protectedMatches: protectedAll,
    purgeable: Math.max(0, totalWithGeo - protectedAll),
  }

  return {
    computedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt,
    totalRows: Number(totalRowsRes[0]?.total ?? 0),
    totalWithGeo,
    protectedMatches: protectedAll,
    byThreshold,
  }
}

export async function readGeoPurgeCounts(): Promise<GeoPurgeCounts | null> {
  const row = await prisma.appConfig.findUnique({ where: { key: GEO_PURGE_COUNTS_KEY } })
  if (!row?.value) return null
  try {
    return JSON.parse(row.value) as GeoPurgeCounts
  } catch {
    // Une valeur illisible ne doit pas casser la page : on la traite comme « jamais calculé ».
    console.error('[geo-purge] snapshot de comptage illisible dans AppConfig')
    return null
  }
}

export async function writeGeoPurgeCounts(counts: GeoPurgeCounts): Promise<void> {
  const value = JSON.stringify(counts)
  await prisma.appConfig.upsert({
    where: { key: GEO_PURGE_COUNTS_KEY },
    update: { value },
    create: { key: GEO_PURGE_COUNTS_KEY, value },
  })
}

/** Qui lance le comptage : le cron de 06:00, le bouton « Recompter maintenant », ou la fin d'une purge manuelle. */
export type GeoCountHolder = 'cron' | 'manual' | 'after_purge'

export type GeoPurgeCountsRefresh =
  | { status: 'done'; counts: GeoPurgeCounts }
  /**
   * `purge_running` : une purge manuelle tourne, ses chiffres seraient faux dans deux minutes et elle recompte à sa fin.
   * `count_running` : un autre comptage tient le bail, dans ce process ou un autre.
   */
  | { status: 'skipped'; reason: 'purge_running' | 'count_running' }

type CountLease = { holder: GeoCountHolder; startedAt: string }

/** Vrai pour un bail illisible ou plus vieux que `GEO_COUNT_LEASE_STALE_MS` : il ne protège plus rien. */
export function isCountLeaseStale(value: string | null | undefined, now: Date = new Date()): boolean {
  try {
    const lease = JSON.parse(value ?? '') as Partial<CountLease> | null
    const startedAt = new Date(lease?.startedAt ?? '').getTime()
    if (!Number.isFinite(startedAt)) return true
    return now.getTime() - startedAt > GEO_COUNT_LEASE_STALE_MS
  } catch {
    return true
  }
}

function isUniqueViolation(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002'
}

/** Pose le bail ; `false` s'il existe déjà. L'unicité de la clé `AppConfig` tranche une course entre deux process. */
async function tryCreateCountLease(value: string): Promise<boolean> {
  try {
    await prisma.appConfig.create({ data: { key: GEO_COUNT_LEASE_KEY, value } })
    return true
  } catch (error) {
    if (isUniqueViolation(error)) return false
    throw error
  }
}

/** Rend la valeur du bail obtenu (à rendre telle quelle à `releaseCountLease`), `null` si un comptage le tient. */
async function acquireCountLease(holder: GeoCountHolder, now: Date): Promise<string | null> {
  const value = JSON.stringify({ holder, startedAt: now.toISOString() } satisfies CountLease)
  if (await tryCreateCountLease(value)) return value

  const current = await prisma.appConfig.findUnique({ where: { key: GEO_COUNT_LEASE_KEY } })
  if (current && !isCountLeaseStale(current.value, now)) return null
  // Bail d'un process tué en plein comptage : on retire celui-là seulement (un autre a pu le reprendre entre-temps),
  // puis on retente une fois.
  if (current) await prisma.appConfig.deleteMany({ where: { key: GEO_COUNT_LEASE_KEY, value: current.value } })
  return (await tryCreateCountLease(value)) ? value : null
}

/** Ne retire que son propre bail : un bail repris par un autre comptage reste en place. */
async function releaseCountLease(value: string): Promise<void> {
  await prisma.appConfig.deleteMany({ where: { key: GEO_COUNT_LEASE_KEY, value } })
}

/** Un comptage tourne-t-il, dans ce process ou un autre ? Lu par la page pour afficher « Comptage en cours… ». */
export async function isGeoCountRunning(now: Date = new Date()): Promise<boolean> {
  const row = await prisma.appConfig.findUnique({ where: { key: GEO_COUNT_LEASE_KEY } })
  return Boolean(row) && !isCountLeaseStale(row?.value, now)
}

/** Une purge manuelle tourne-t-elle encore ? Un run orphelin (battement de cœur arrêté) ne compte pas. */
export async function isGeoPurgeRunning(now: Date = new Date()): Promise<boolean> {
  const run = await readGeoPurgeRun()
  return run !== null && run.status === 'running' && !isRunStale(run, now)
}

/**
 * Recompte tout et publie le résultat — seul point d'entrée du comptage (cron, bouton, fin de purge). Ne lance rien si
 * une purge manuelle tourne ou si un autre comptage tient le bail : deux parcours simultanés se disputeraient les mêmes
 * pages de blob sur un buffer pool de 128 Mo.
 */
export async function refreshGeoPurgeCounts(
  holder: GeoCountHolder,
  now: Date = new Date()
): Promise<GeoPurgeCountsRefresh> {
  if (await isGeoPurgeRunning(now)) return { status: 'skipped', reason: 'purge_running' }

  const lease = await acquireCountLease(holder, now)
  if (!lease) return { status: 'skipped', reason: 'count_running' }

  try {
    const counts = await computeGeoPurgeCounts(now)
    await writeGeoPurgeCounts(counts)
    return { status: 'done', counts }
  } finally {
    await releaseCountLease(lease).catch((error) => {
      console.error('[geo-purge] bail de comptage non rendu (repris après 20 min)', error)
    })
  }
}

// --------------------------------------------------------------------------------------------
// Purge — exécution côté serveur, état en base
// --------------------------------------------------------------------------------------------

/**
 * Prochain lot de la purge manuelle, après `afterId` (curseur : `''` pour le premier lot, puis le dernier id du lot
 * précédent). Ids rendus dans l'ordre de la clé primaire : le dernier est le curseur suivant.
 *
 * `STRAIGHT_JOIN` fige le plan vérifié par EXPLAIN le 2026-11-26 : parcours de `SquadMatchTelemetry` par sa clé
 * primaire depuis le curseur, `SquadMatch` par la sienne, sans tri. Sans curseur, MariaDB partait de `SquadMatch`
 * (57 904 lignes) et reprenait du début à chaque lot.
 */
export async function selectPurgeBatch(cutoff: Date | null, batchSize: number, afterId = ''): Promise<string[]> {
  const ageCondition = cutoff ? Prisma.sql`AND ${ROW_DATE} < ${cutoff}` : Prisma.empty
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT STRAIGHT_JOIN t.id FROM SquadMatchTelemetry t
    JOIN SquadMatch m ON m.id = t.squadMatchId
    WHERE t.id > ${afterId} AND ${HAS_GEO} AND NOT ${PROTECTED} ${ageCondition}
    ORDER BY t.id
    LIMIT ${batchSize}
  `
  return rows.map((row) => row.id)
}

export async function purgeBatch(ids: string[]): Promise<number> {
  if (ids.length === 0) return 0
  return prisma.$executeRaw`
    UPDATE SquadMatchTelemetry
    SET positionSamples = NULL, trajectorySegments = NULL,
        positionSamplesGz = NULL, trajectorySegmentsGz = NULL
    WHERE id IN (${Prisma.join(ids)})
  `
}

export async function readGeoPurgeRun(): Promise<GeoPurgeRunState | null> {
  const row = await prisma.appConfig.findUnique({ where: { key: GEO_PURGE_RUN_KEY } })
  if (!row?.value) return null
  try {
    return JSON.parse(row.value) as GeoPurgeRunState
  } catch {
    console.error('[geo-purge] état de purge illisible dans AppConfig')
    return null
  }
}

async function writeGeoPurgeRun(state: GeoPurgeRunState): Promise<void> {
  const value = JSON.stringify(state)
  await prisma.appConfig.upsert({
    where: { key: GEO_PURGE_RUN_KEY },
    update: { value },
    create: { key: GEO_PURGE_RUN_KEY, value },
  })
}

/** Un run « running » dont le battement de cœur est trop vieux a perdu son processus. */
export function isRunStale(state: GeoPurgeRunState, now: Date = new Date()): boolean {
  if (state.status !== 'running') return false
  return now.getTime() - new Date(state.updatedAt).getTime() > GEO_PURGE_RUN_STALE_MS
}

/**
 * État tel qu'il doit être présenté : un run orphelin est requalifié en échec plutôt que
 * d'afficher une progression figée indéfiniment.
 */
export async function readGeoPurgeRunForDisplay(now: Date = new Date()): Promise<GeoPurgeRunState | null> {
  const state = await readGeoPurgeRun()
  if (!state) return null

  if (isRunStale(state, now)) {
    return {
      ...state,
      status: 'failed',
      error:
        'Purge interrompue : le processus qui l’exécutait s’est arrêté. Relance-la, elle reprendra où elle en est.',
      finishedAt: state.updatedAt,
    }
  }

  // Un compte rendu de purge terminée est une nouvelle, pas un état permanent : passé un jour, il
  // n'apprend plus rien et donne l'impression d'une action encore en attente. L'enregistrement
  // reste en base, seul l'affichage s'arrête.
  if (state.status !== 'running' && isNoticeExpired(state, now)) return null

  return state
}

/** Vrai quand le compte rendu d'un run terminé a fait son temps. */
export function isNoticeExpired(state: GeoPurgeRunState, now: Date = new Date()): boolean {
  if (state.status === 'running') return false
  const finishedAt = state.finishedAt ?? state.updatedAt
  return now.getTime() - new Date(finishedAt).getTime() > GEO_PURGE_NOTICE_TTL_MS
}

/** Efface le compte rendu affiché (bouton « Masquer »). N'annule rien, ne supprime aucune donnée. */
export async function clearGeoPurgeRun(): Promise<void> {
  await prisma.appConfig.deleteMany({ where: { key: GEO_PURGE_RUN_KEY } })
}

export async function requestGeoPurgeCancel(): Promise<boolean> {
  const state = await readGeoPurgeRun()
  if (!state || state.status !== 'running') return false
  await writeGeoPurgeRun({ ...state, cancelRequested: true, updatedAt: new Date().toISOString() })
  return true
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Boucle de purge. Tourne détachée de la requête HTTP qui l'a lancée : elle ne renvoie rien, elle
 * publie son avancement dans `AppConfig` à chaque lot.
 */
async function runPurgeLoop(selection: GeoPurgeSelection, cutoff: Date | null, target: number, startedAt: string) {
  let purged = 0
  // Curseur en mémoire : un run repris après un arrêt du process repart du début, ce qui ne coûte qu'un parcours.
  let cursor = ''
  try {
    for (;;) {
      const current = await readGeoPurgeRun()
      if (current?.cancelRequested) {
        await writeGeoPurgeRun({
          status: 'cancelled',
          olderThanDays: selection,
          cutoff: cutoff?.toISOString() ?? null,
          target,
          purged,
          startedAt,
          updatedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
        })
        return
      }

      const ids = await selectPurgeBatch(cutoff, GEO_PURGE_BATCH_SIZE, cursor)
      if (ids.length > 0) {
        await purgeBatch(ids)
        purged += ids.length
        cursor = ids[ids.length - 1]
      }

      const done = ids.length < GEO_PURGE_BATCH_SIZE
      await writeGeoPurgeRun({
        status: done ? 'done' : 'running',
        olderThanDays: selection,
        cutoff: cutoff?.toISOString() ?? null,
        target,
        purged,
        startedAt,
        updatedAt: new Date().toISOString(),
        ...(done ? { finishedAt: new Date().toISOString() } : {}),
      })

      if (done) {
        console.info(`[geo-purge] purge terminée : ${purged} matchs nettoyés (seuil ${selection})`)
        return
      }
      await sleep(250)
    }
  } catch (error) {
    console.error('[geo-purge] purge interrompue par une erreur', error)
    await writeGeoPurgeRun({
      status: 'failed',
      olderThanDays: selection,
      cutoff: cutoff?.toISOString() ?? null,
      target,
      purged,
      startedAt,
      updatedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      error: error instanceof Error ? error.message : 'Erreur inconnue',
    }).catch(() => {})
  } finally {
    // Le comptage publié ne vaut plus rien après une purge : on le recalcule en arrière-plan (sauf si un comptage
    // tourne déjà, auquel cas le bail le dit et celui-ci s'efface).
    refreshGeoPurgeCounts('after_purge')
      .then((result) => {
        if (result.status === 'skipped') console.info(`[geo-purge] recomptage après purge ignoré : ${result.reason}`)
      })
      .catch((error) => {
        console.error('[geo-purge] recomptage après purge impossible', error)
      })
  }
}

export type StartPurgeResult =
  | { started: true; state: GeoPurgeRunState }
  | { started: false; reason: 'already_running'; state: GeoPurgeRunState }

/**
 * Démarre une purge et rend la main immédiatement : la boucle survit à la réponse HTTP, donc à la
 * fermeture de l'onglet.
 */
export async function startGeoPurgeRun(
  selection: GeoPurgeSelection,
  target: number,
  now: Date = new Date()
): Promise<StartPurgeResult> {
  const existing = await readGeoPurgeRun()
  if (existing && existing.status === 'running' && !isRunStale(existing, now)) {
    return { started: false, reason: 'already_running', state: existing }
  }

  const cutoff = resolveCutoff(selection, now)
  const startedAt = now.toISOString()
  const state: GeoPurgeRunState = {
    status: 'running',
    olderThanDays: selection,
    cutoff: cutoff?.toISOString() ?? null,
    target,
    purged: 0,
    startedAt,
    updatedAt: startedAt,
  }
  await writeGeoPurgeRun(state)

  void runPurgeLoop(selection, cutoff, target, startedAt)

  return { started: true, state }
}

// --------------------------------------------------------------------------------------------
// Conservation — purge automatique de la maintenance nocturne
// --------------------------------------------------------------------------------------------

/**
 * Interrupteur de la conservation automatique, dans `AppConfig` : fermé par défaut (décision du 2026-10-27), ouvert
 * par le SuperUser depuis /settings/database une fois vérifié le volume de la première nuit. Seule la valeur `'true'`
 * l'ouvre : une clé absente ou illisible laisse la purge à l'arrêt.
 */
export const GEO_RETENTION_ENABLED_KEY = 'telemetry_geo_retention_enabled'

export async function readGeoRetentionEnabled(): Promise<boolean> {
  const row = await prisma.appConfig.findUnique({ where: { key: GEO_RETENTION_ENABLED_KEY } })
  return row?.value === 'true'
}

export async function writeGeoRetentionEnabled(enabled: boolean): Promise<void> {
  const value = enabled ? 'true' : 'false'
  await prisma.appConfig.upsert({
    where: { key: GEO_RETENTION_ENABLED_KEY },
    update: { value },
    create: { key: GEO_RETENTION_ENABLED_KEY, value },
  })
}

/**
 * Ce que la prochaine purge de conservation viderait, d'après le comptage publié : les matchs ordinaires au-delà de
 * `GEO_RETENTION_DAYS` (60 jours) et les protégés au-delà de 90 ; `null` sans comptage. Ordre de grandeur seulement : le comptage date de
 * 06:00 et la purge de 01:15 avance sa borne d'une journée.
 */
export function retentionTargetOf(counts: GeoPurgeCounts | null): number | null {
  const standard = counts?.byThreshold?.[String(GEO_RETENTION_DAYS)]
  const protectedPast = counts?.byThreshold?.[String(GEO_PROTECTED_RETENTION_DAYS)]
  if (!standard || !protectedPast) return null
  return standard.purgeable + protectedPast.protectedMatches
}

export type GeoRetentionCutoffs = { standardCutoff: Date; protectedCutoff: Date }

/**
 * Bornes de conservation (`src/lib/geo-retention.ts`), figées au dernier minuit comme celles de la purge manuelle. Les
 * deux durées doivent rester des seuils de `GEO_PURGE_THRESHOLDS` : la page SuperUser compte ce qui reste au-delà.
 */
export function resolveRetentionCutoffs(now: Date = new Date()): GeoRetentionCutoffs {
  return {
    standardCutoff: resolveCutoff(GEO_RETENTION_DAYS, now)!,
    protectedCutoff: resolveCutoff(GEO_PROTECTED_RETENTION_DAYS, now)!,
  }
}

/** Prochain lot de la conservation après `afterId` — même curseur et même plan figé que `selectPurgeBatch`. */
export async function selectRetentionBatch(
  cutoffs: GeoRetentionCutoffs,
  batchSize: number,
  afterId = ''
): Promise<string[]> {
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT STRAIGHT_JOIN t.id FROM SquadMatchTelemetry t
    JOIN SquadMatch m ON m.id = t.squadMatchId
    WHERE t.id > ${afterId} AND ${HAS_GEO} AND ${ROW_DATE} < ${cutoffs.standardCutoff}
      AND (NOT ${PROTECTED} OR ${ROW_DATE} < ${cutoffs.protectedCutoff})
    ORDER BY t.id
    LIMIT ${batchSize}
  `
  return rows.map((row) => row.id)
}

/**
 * Vide, par lots, la géolocalisation des matchs au-delà de leur durée de conservation. Une nuit ordinaire ne trouve que
 * les matchs d'une journée (~600, trois lots) ; la première après l'ouverture de l'interrupteur, tout le stock au-delà
 * des bornes (à 60 jours, ~590 matchs au comptage du 2026-11-26 : la purge manuelle du 25/11 avait déjà vidé le reste).
 */
export async function purgeExpiredGeolocation(
  now: Date = new Date(),
  options: { pauseMs?: number } = {}
): Promise<number> {
  const cutoffs = resolveRetentionCutoffs(now)
  const pauseMs = options.pauseMs ?? 250
  let purged = 0
  let cursor = ''
  for (;;) {
    const ids = await selectRetentionBatch(cutoffs, GEO_PURGE_BATCH_SIZE, cursor)
    if (ids.length > 0) {
      await purgeBatch(ids)
      purged += ids.length
      cursor = ids[ids.length - 1]
    }
    if (ids.length < GEO_PURGE_BATCH_SIZE) return purged
    await sleep(pauseMs)
  }
}

export type GeoRetentionResult =
  | { enabled: false }
  | { enabled: true; purged: number }
  /** Une purge manuelle tourne : elle parcourt déjà la table, la conservation attend la nuit suivante. */
  | { enabled: true; skipped: 'manual_purge_running' }

/** Point d'entrée de la maintenance de 01:15 (`runDbMaintenance`) : ne touche à rien tant que l'interrupteur est fermé. */
export async function applyGeoRetention(
  now: Date = new Date(),
  options: { pauseMs?: number } = {}
): Promise<GeoRetentionResult> {
  if (!(await readGeoRetentionEnabled())) return { enabled: false }
  if (await isGeoPurgeRunning(now)) return { enabled: true, skipped: 'manual_purge_running' }
  return { enabled: true, purged: await purgeExpiredGeolocation(now, options) }
}
