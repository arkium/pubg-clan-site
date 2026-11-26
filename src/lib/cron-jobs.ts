import 'server-only'
import cron from 'node-cron'

import { precomputeClanAwards } from '@/lib/awards-service'
import { precomputeClanMatchesStats } from '@/lib/matches-cache-service'
import { computeClanComparatorStats } from '@/lib/clan-comparator-service'
import { updateClanQuickStats } from '@/lib/clan-stats-cache'
import { getUngroupedAutoArchive } from '@/lib/clan-lifecycle/config'
import { dailyDigestAlert, lifecycleFailedAlert } from '@/lib/admin-alerts/messages'
import { sendAdminAlert } from '@/lib/admin-alerts/send'
import { actionableInboxItems } from '@/lib/admin-inbox/build'
import { getAdminInbox } from '@/lib/admin-inbox/service'
import { notifyLifecyclePass } from '@/lib/clan-lifecycle/discord-notifier'
import { archiveMembers, listArchiveCandidates } from '@/lib/clan-lifecycle/ungrouped-archive'
import { closeStaleLifecycleRuns, runMembershipSyncPass } from '@/lib/clan-lifecycle/membership-sync'
import { syncClanLifetimeStats, syncTrackedClanStats } from '@/lib/clan-service'
import { finishCronExecution, startCronExecution } from '@/lib/cron-observability'
import {
  CRON_SCHEDULE_REFRESH_MS,
  createCronScheduleRunner,
  resolveCronSchedule,
  type CronScheduleRunner,
  type CronScheduleSpec,
} from '@/lib/cron-schedule-runner'
import {
  ENCOUNTERED_PLAYER_MAX_RESOLVE_ATTEMPTS,
  ENCOUNTERED_PLAYER_MIN_ENCOUNTERS_BEFORE_RESOLUTION,
} from '@/lib/encountered-player-resolution-constants'
import {
  resolveOneEncounteredPlayerCandidate,
  selectPrioritizedEncounteredPlayerIdentities,
} from '@/lib/encountered-player-resolution'
import {
  getEncounteredPlayerResolutionBatchSize,
  isEncounteredPlayerResolutionEnabled,
} from '@/lib/encountered-player-resolution-config-service'
import { resolveKillFeedAccount, selectUnnamedKillFeedAccounts, type KillFeedCandidate } from '@/lib/kill-feed-name-resolution'
import { getInternalApiBaseUrl, getInternalCronAuthHeaders } from '@/lib/internal-api'
import { prisma } from '@/lib/prisma'
import { finalizeOrphanedRuns } from '@/lib/db-maintenance'
import { purgeExpiredAdminActions } from '@/lib/admin-action-log'
import { notifyCoachModelNoticeIfNeeded } from '@/lib/coach/coach-alerts'
import { purgeExpiredCoachHistory } from '@/lib/coach/coach-retention'
import { GEO_PROTECTED_RETENTION_DAYS, GEO_RETENTION_DAYS } from '@/lib/geo-retention'
import { applyGeoRetention, refreshGeoPurgeCounts } from '@/lib/telemetry-geo-purge'
import { computeResourceVehicleSpots, formatResourceVehicleMapSummary } from '@/lib/resources/resource-vehicle-spots'
import { getLatestPubgRateLimitSnapshot } from '@/lib/pubg-api-call-log-service'
import {
  fetchCurrentSeason,
  fetchPlayerRankedStats,
  fetchPlayerSeasonStats,
  fetchWeaponMastery,
  searchPlayerByName,
} from '@/lib/pubg'
import { listSquadMatchesNeedingTelemetry } from '@/lib/pubg-telemetry/backlog'
import { upsertFailedTelemetrySnapshot } from '@/lib/pubg-telemetry/index'
import { enqueueTelemetryLiveSyncJobs } from '@/lib/pubg-telemetry/live-sync-queue'
import { recalculateStatsForClan } from '@/lib/stats-calculator'
import { recordMatchSyncSkip, startMatchSyncPass } from '@/lib/match-sync-health-service'
import { syncClanMatches, type PendingMatchTracker } from '@/lib/matches-sync-service'

const DAILY_SYNC_TIMEZONE = process.env.CLAN_MATCH_SYNC_TIMEZONE ?? 'UTC'
const MAX_SYNC_ATTEMPTS = 3

type TelemetryCronSyncSummary = {
  status: 'success' | 'partial' | 'failed' | 'skipped'
  reason: string
  scanned: number
  queuedCount: number
  alreadyQueuedCount: number
  skippedNoAccount: number
}

type NotificationService = {
  notifyInviteReminder: (memberId: number) => Promise<void>
}

type ChallengeService = {
  endChallenge: (challengeId: string) => Promise<void>
  refreshChallengeProgressForClan: (clanId: number) => Promise<void>
}

const globalForCron = globalThis as typeof globalThis & {
  /** Tâches planifiées de ce processus (le service cron seul, `initCronJobs`). */
  cronScheduleRunner?: CronScheduleRunner<CronScheduleKey>
  cronScheduleRefreshTimer?: ReturnType<typeof setInterval>
  clanSyncCronInitialized?: boolean
  clanSyncFailures?: Map<number, number>
  clanSyncInProgress?: boolean
  statsRecalcInProgress?: boolean
  lifetimeStatsSyncInProgress?: boolean
  seasonStatsSyncInProgress?: boolean
  challengeProcessingInProgress?: boolean
  encounteredPlayerResolutionInProgress?: boolean
  // Pas de booleen d'execution pour le cycle de vie : son verrou est en base
  // (ClanLifecycleRun), pour tenir entre plusieurs process.
  resourceVehicleSpotsInProgress?: boolean
  dbMaintenanceInProgress?: boolean
  /** Garde de ce process ; entre process, le bail du comptage (`GEO_COUNT_LEASE_KEY`) prend le relais. */
  geoPurgeCountInProgress?: boolean
  homeShowcaseWarmSecretWarned?: boolean
  /** Dernier échec journalisé du préchauffage (`null` : en ordre). */
  homeShowcaseWarmFailure?: string | null
}

function isCronWorkerEnabled() {
  if (process.env.ENABLE_CRON_JOBS === 'true') {
    return true
  }

  if (process.env.ENABLE_CRON_JOBS === 'false') {
    return false
  }

  return process.env.NODE_ENV !== 'production'
}

function isTelemetrySyncEnabled() {
  return process.env.TELEMETRY_SYNC_ENABLED === 'true'
}

function getTelemetryMaxMatchesPerRun() {
  const value = Number(process.env.TELEMETRY_MAX_MATCHES_PER_RUN ?? '50')
  if (!Number.isFinite(value) || value <= 0) {
    return 50
  }

  return Math.min(Math.floor(value), 200)
}

function getTelemetryRetryMax() {
  const value = Number(process.env.TELEMETRY_RETRY_MAX ?? '2')
  if (!Number.isFinite(value) || value < 0) {
    return 2
  }

  return Math.min(Math.floor(value), 5)
}

function getFailureTracker() {
  if (!globalForCron.clanSyncFailures) {
    globalForCron.clanSyncFailures = new Map<number, number>()
  }

  return globalForCron.clanSyncFailures
}

async function wait(ms: number) {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

async function loadNotificationService(): Promise<NotificationService> {
  const load = new Function(
    'return import("./notification-service")'
  ) as () => Promise<NotificationService>
  return load()
}

async function loadChallengeService(): Promise<ChallengeService> {
  const load = new Function(
    'return import("./challenge-service")'
  ) as () => Promise<ChallengeService>
  return load()
}

async function triggerClanSync(clanId: number, pending?: PendingMatchTracker) {
  return await syncClanMatches(clanId, { pending })
}

async function syncClanWithRetry(clanId: number, clanName: string, pending?: PendingMatchTracker) {
  let lastError: unknown

  for (let attempt = 1; attempt <= MAX_SYNC_ATTEMPTS; attempt += 1) {
    try {
      console.info(
        `[Cron] Syncing clan "${clanName}" (${clanId}) - attempt ${attempt}/${MAX_SYNC_ATTEMPTS}`
      )
      const result = await triggerClanSync(clanId, pending)

      if (result.importedCount > 0) {
        try {
          await updateClanQuickStats(clanId)
        } catch (quickStatsError) {
          console.warn(
            `[Cron] Failed to update quickStats after match sync for clan "${clanName}" (${clanId}):`,
            quickStatsError
          )
        }
      }

      return result
    } catch (error) {
      lastError = error
      console.error(
        `[Cron] Clan sync attempt ${attempt}/${MAX_SYNC_ATTEMPTS} failed for "${clanName}" (${clanId})`,
        error
      )

      if (attempt < MAX_SYNC_ATTEMPTS) {
        await wait(attempt * 1000)
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Clan sync failed')
}

async function runTelemetryBatchForClan(clanId: number): Promise<TelemetryCronSyncSummary> {
  if (!isTelemetrySyncEnabled()) {
    return {
      status: 'skipped',
      reason: 'telemetry_sync_disabled',
      scanned: 0,
      queuedCount: 0,
      alreadyQueuedCount: 0,
      skippedNoAccount: 0,
    }
  }

  try {
    const parserVersion = process.env.TELEMETRY_PARSER_VERSION?.trim() || 'v1'
    const backlog = await listSquadMatchesNeedingTelemetry(getTelemetryMaxMatchesPerRun(), {
      clanId,
      parserVersion,
      retryMax: getTelemetryRetryMax(),
    })

    const matchesToQueue: {
      squadMatchId: string
      pubgMatchId: string
      anyPlayerId: string
      shard: string
    }[] = []
    let skippedNoAccount = 0

    for (const match of backlog) {
      const candidateMember = match.members.find((entry) => !!entry.member.pubgAccountId)

      if (!candidateMember?.member.pubgAccountId) {
        await upsertFailedTelemetrySnapshot({
          squadMatchId: match.id,
          parserVersion,
          errorCode: 'PUBG_ACCOUNT_ID_MISSING',
          errorMessage: 'No clan member with PUBG account id found for this squad match',
        })
        skippedNoAccount += 1
        continue
      }

      matchesToQueue.push({
        squadMatchId: match.id,
        pubgMatchId: match.pubgMatchId,
        anyPlayerId: candidateMember.member.pubgAccountId,
        shard: candidateMember.member.platformShard,
      })
    }

    const enqueueResult = await enqueueTelemetryLiveSyncJobs({
      clanId,
      matches: matchesToQueue,
    })

    return {
      status: 'success',
      reason: backlog.length > 0 ? 'batch_queued' : 'no_match_to_process',
      scanned: backlog.length,
      queuedCount: enqueueResult.queuedCount,
      alreadyQueuedCount: enqueueResult.alreadyQueuedCount,
      skippedNoAccount,
    }
  } catch (error) {
    return {
      status: 'failed',
      reason: error instanceof Error ? error.message : 'telemetry_batch_failed',
      scanned: 0,
      queuedCount: 0,
      alreadyQueuedCount: 0,
      skippedNoAccount: 0,
    }
  }
}

async function recalculateStatsDaily() {
  if (globalForCron.statsRecalcInProgress) {
    console.warn('[Cron] Stats recalculation skipped because a previous run is still in progress')
    return
  }

  globalForCron.statsRecalcInProgress = true

  const startedAt = new Date()
  console.info(`[Cron] Daily stats recalculation started at ${startedAt.toISOString()}`)

  try {
    const activeClans = await prisma.clan.findMany({
      where: { isActive: true },
      select: { id: true, name: true },
      orderBy: { id: 'asc' },
    })

    if (activeClans.length === 0) {
      console.info('[Cron] No active clans found for stats recalculation')
      return
    }

    for (const clan of activeClans) {
      const execution = await startCronExecution({
        clanId: clan.id,
        action: 'daily_stats_recalc',
        source: 'scheduler',
      })

      try {
        await recalculateStatsForClan(clan.id)
        console.info(`[Cron] Stats recalculated for clan "${clan.name}" (${clan.id})`)

        try {
          await precomputeClanAwards(clan.id)
        } catch (awardsError) {
          console.warn(
            `[Cron] Failed to precompute awards cache for clan "${clan.name}" (${clan.id})`,
            awardsError
          )
        }

        try {
          await precomputeClanMatchesStats(clan.id)
        } catch (matchesCacheError) {
          console.warn(
            `[Cron] Failed to precompute matches cache for clan "${clan.name}" (${clan.id})`,
            matchesCacheError
          )
        }

        try {
          await computeClanComparatorStats(clan.id)
        } catch (comparatorCacheError) {
          console.warn(
            `[Cron] Failed to precompute comparator cache for clan "${clan.name}" (${clan.id})`,
            comparatorCacheError
          )
        }

        try {
          await updateClanQuickStats(clan.id)
        } catch (quickStatsError) {
          console.warn(
            `[Cron] Failed to precompute quickStats for clan "${clan.name}" (${clan.id})`,
            quickStatsError
          )
        }

        await finishCronExecution({
          id: execution.id,
          startedAt: execution.startedAt,
          status: 'success',
          message: `Stats recalculated for clan "${clan.name}"`,
        })
      } catch (error) {
        console.error(
          `[Cron] Failed to recalculate stats for clan "${clan.name}" (${clan.id})`,
          error
        )

        await finishCronExecution({
          id: execution.id,
          startedAt: execution.startedAt,
          status: 'failed',
          message: error instanceof Error ? error.message : 'Stats recalculation failed',
        }).catch(() => undefined)
      }
    }

    const finishedAt = new Date()
    console.info(
      `[Cron] Daily stats recalculation finished at ${finishedAt.toISOString()} - processed ${activeClans.length} clans`
    )
  } catch (error) {
    console.error('[Cron] Daily stats recalculation failed before processing clans', error)
  } finally {
    globalForCron.statsRecalcInProgress = false
  }
}

async function syncLifetimeStatsDaily() {
  if (globalForCron.lifetimeStatsSyncInProgress) {
    console.warn('[Cron] Lifetime stats sync skipped because a previous run is still in progress')
    return
  }

  globalForCron.lifetimeStatsSyncInProgress = true

  const startedAt = new Date()
  console.info(`[Cron] Daily lifetime stats sync started at ${startedAt.toISOString()}`)

  try {
    const activeClans = await prisma.clan.findMany({
      where: { isActive: true },
      select: { id: true, name: true },
      orderBy: { id: 'asc' },
    })

    if (activeClans.length === 0) {
      console.info('[Cron] No active clans found for lifetime stats sync')
      return
    }

    for (const clan of activeClans) {
      const execution = await startCronExecution({
        clanId: clan.id,
        action: 'daily_lifetime_stats_sync',
        source: 'scheduler',
      })

      try {
        const result = await syncClanLifetimeStats(clan.id)
        const hasErrors = result.errors.length > 0

        console.info(
          `[Cron] Lifetime stats sync for clan "${clan.name}" (${clan.id}): ${result.refreshedCount}/${result.membersTotal} refreshed`
        )

        await finishCronExecution({
          id: execution.id,
          startedAt: execution.startedAt,
          status: hasErrors ? 'partial' : 'success',
          message: hasErrors
            ? `Lifetime sync partial: ${result.refreshedCount}/${result.membersTotal} refreshed, ${result.skippedCount} skipped`
            : `Lifetime sync completed: ${result.refreshedCount}/${result.membersTotal} refreshed`,
          details: {
            refreshedCount: result.refreshedCount,
            skippedCount: result.skippedCount,
            membersTotal: result.membersTotal,
            errorsPreview: result.errors.slice(0, 10),
          },
        })
      } catch (error) {
        console.error(
          `[Cron] Failed to sync lifetime stats for clan "${clan.name}" (${clan.id})`,
          error
        )

        await finishCronExecution({
          id: execution.id,
          startedAt: execution.startedAt,
          status: 'failed',
          message: error instanceof Error ? error.message : 'Lifetime stats sync failed',
        }).catch(() => undefined)
      }
    }

    const finishedAt = new Date()
    console.info(
      `[Cron] Daily lifetime stats sync finished at ${finishedAt.toISOString()} - processed ${activeClans.length} clans`
    )
  } catch (error) {
    console.error('[Cron] Daily lifetime stats sync failed before processing clans', error)
  } finally {
    globalForCron.lifetimeStatsSyncInProgress = false
  }
}

async function syncClanSeasonStats(clanId: number) {
  const members = await prisma.clanMember.findMany({
    where: { clanId, isActive: true, joinStatus: 'active' },
    select: { id: true, pubgPlayerName: true, pubgAccountId: true, platformShard: true },
  })

  const errors: string[] = []
  let refreshedCount = 0

  const shardGroups = new Map<string, typeof members>()
  for (const member of members) {
    const shard = member.platformShard
    if (!shardGroups.has(shard)) shardGroups.set(shard, [])
    shardGroups.get(shard)!.push(member)
  }

  for (const [shard, shardMembers] of shardGroups) {
    const currentSeason = await fetchCurrentSeason(shard)
    if (!currentSeason) {
      errors.push(`No current season found for shard ${shard}`)
      continue
    }

    for (const member of shardMembers) {
      try {
        let playerId = member.pubgAccountId
        if (!playerId) {
          const player = await searchPlayerByName(member.pubgPlayerName, shard, {
            clanId,
            memberId: member.id,
            source: 'player-lookup',
          })
          if (!player?.accountId) {
            errors.push(`Member ${member.id} (${member.pubgPlayerName}): PUBG account not found`)
            continue
          }
          playerId = player.accountId
          await prisma.clanMember.update({ where: { id: member.id }, data: { pubgAccountId: playerId } })
        }

        const [ranked, normal] = await Promise.all([
          fetchPlayerRankedStats(playerId, shard, currentSeason.seasonId, { clanId, memberId: member.id, source: 'season-stats-sync', priority: 'low' }),
          fetchPlayerSeasonStats(playerId, shard, currentSeason.seasonId, { clanId, memberId: member.id, source: 'season-stats-sync', priority: 'low' }),
        ])

        const now = new Date()
        const seasonData = {
          rankedGameMode: ranked?.gameMode ?? null,
          rankedTier: ranked?.tier ?? null,
          rankedSubTier: ranked?.subTier ?? null,
          rankedPoints: ranked?.currentRankPoints ?? 0,
          rankedBestTier: ranked?.bestTier ?? null,
          rankedBestSubTier: ranked?.bestSubTier ?? null,
          rankedBestPoints: ranked?.bestRankPoints ?? 0,
          rankedKills: ranked?.kills ?? 0,
          rankedDamage: ranked?.damageDealt ?? 0,
          rankedWins: ranked?.wins ?? 0,
          rankedMatches: ranked?.roundsPlayed ?? 0,
          rankedAssists: ranked?.assists ?? 0,
          rankedRevives: ranked?.revives ?? 0,
          normalKills: normal.kills,
          normalDamage: normal.damageDealt,
          normalWins: normal.wins,
          normalLosses: normal.losses,
          normalAssists: normal.assists,
          normalRevives: normal.revives,
          normalMatches: normal.wins + normal.losses,
          lastRefreshedAt: now,
        }

        await prisma.memberSeasonStats.upsert({
          where: { memberId_seasonId: { memberId: member.id, seasonId: currentSeason.seasonId } },
          update: seasonData,
          create: { memberId: member.id, seasonId: currentSeason.seasonId, ...seasonData },
        })

        refreshedCount += 1
      } catch (error) {
        errors.push(
          `Member ${member.id} (${member.pubgPlayerName}): ${error instanceof Error ? error.message : 'unknown error'}`
        )
      }
    }
  }

  return { refreshedCount, membersTotal: members.length, errors }
}

async function syncClanWeaponMastery(clanId: number) {
  const members = await prisma.clanMember.findMany({
    where: { clanId, isActive: true, joinStatus: 'active' },
    select: { id: true, pubgPlayerName: true, pubgAccountId: true, platformShard: true },
  })

  const errors: string[] = []
  let refreshedCount = 0

  for (const member of members) {
    try {
      let playerId = member.pubgAccountId
      if (!playerId) {
        const player = await searchPlayerByName(member.pubgPlayerName, member.platformShard, {
          clanId,
          memberId: member.id,
          source: 'player-lookup',
        })
        if (!player?.accountId) {
          errors.push(`Member ${member.id} (${member.pubgPlayerName}): PUBG account not found`)
          continue
        }
        playerId = player.accountId
        await prisma.clanMember.update({ where: { id: member.id }, data: { pubgAccountId: playerId } })
      }

      const entries = await fetchWeaponMastery(playerId, member.platformShard, { clanId, memberId: member.id, source: 'weapon-mastery-sync', priority: 'low' })
      if (entries.length === 0) {
        refreshedCount += 1
        continue
      }

      const now = new Date()
      await prisma.$transaction(
        entries.map((entry) =>
          prisma.memberWeaponMastery.upsert({
            where: { memberId_weaponId: { memberId: member.id, weaponId: entry.weaponId } },
            update: {
              weaponName: entry.weaponName,
              kills: entry.kills,
              headshots: entry.headshots,
              knockouts: entry.knockouts,
              shots: entry.shots,
              hits: entry.hits,
              damage: entry.damage,
              level: entry.level,
              xpTotal: entry.xpTotal,
              tier: entry.tier,
              lastRefreshedAt: now,
            },
            create: {
              memberId: member.id,
              weaponId: entry.weaponId,
              weaponName: entry.weaponName,
              kills: entry.kills,
              headshots: entry.headshots,
              knockouts: entry.knockouts,
              shots: entry.shots,
              hits: entry.hits,
              damage: entry.damage,
              level: entry.level,
              xpTotal: entry.xpTotal,
              tier: entry.tier,
              lastRefreshedAt: now,
            },
          })
        )
      )

      refreshedCount += 1
    } catch (error) {
      errors.push(
        `Member ${member.id} (${member.pubgPlayerName}): ${error instanceof Error ? error.message : 'unknown error'}`
      )
    }
  }

  return { refreshedCount, membersTotal: members.length, errors }
}

async function syncSeasonStatsDaily() {
  if (globalForCron.seasonStatsSyncInProgress) {
    console.warn('[Cron] Season stats sync skipped because a previous run is still in progress')
    return
  }

  globalForCron.seasonStatsSyncInProgress = true
  const startedAt = new Date()
  console.info(`[Cron] Daily season stats sync started at ${startedAt.toISOString()}`)

  try {
    const activeClans = await prisma.clan.findMany({
      where: { isActive: true },
      select: { id: true, name: true },
      orderBy: { id: 'asc' },
    })

    if (activeClans.length === 0) {
      console.info('[Cron] No active clans found for season stats sync')
      return
    }

    for (const clan of activeClans) {
      const execution = await startCronExecution({
        clanId: clan.id,
        action: 'daily_season_stats_sync',
        source: 'scheduler',
      })

      try {
        const [result, masteryResult] = await Promise.all([
          syncClanSeasonStats(clan.id),
          syncClanWeaponMastery(clan.id),
        ])
        const hasErrors = result.errors.length > 0 || masteryResult.errors.length > 0
        const allErrors = [...result.errors, ...masteryResult.errors]

        console.info(
          `[Cron] Season stats sync for clan "${clan.name}" (${clan.id}): ${result.refreshedCount}/${result.membersTotal} refreshed, mastery: ${masteryResult.refreshedCount}/${masteryResult.membersTotal}`
        )

        await finishCronExecution({
          id: execution.id,
          startedAt: execution.startedAt,
          status: hasErrors ? 'partial' : 'success',
          message: hasErrors
            ? `Season/mastery sync partial: season ${result.refreshedCount}/${result.membersTotal}, mastery ${masteryResult.refreshedCount}/${masteryResult.membersTotal}`
            : `Season/mastery sync completed: ${result.refreshedCount}/${result.membersTotal} members`,
          details: {
            seasonRefreshed: result.refreshedCount,
            masteryRefreshed: masteryResult.refreshedCount,
            membersTotal: result.membersTotal,
            errorsPreview: allErrors.slice(0, 10),
          },
        })
      } catch (error) {
        console.error(
          `[Cron] Failed to sync season stats for clan "${clan.name}" (${clan.id})`,
          error
        )

        await finishCronExecution({
          id: execution.id,
          startedAt: execution.startedAt,
          status: 'failed',
          message: error instanceof Error ? error.message : 'Season stats sync failed',
        }).catch(() => undefined)
      }
    }

    const finishedAt = new Date()
    console.info(
      `[Cron] Daily season stats sync finished at ${finishedAt.toISOString()} - processed ${activeClans.length} clans`
    )
  } catch (error) {
    console.error('[Cron] Daily season stats sync failed before processing clans', error)
  } finally {
    globalForCron.seasonStatsSyncInProgress = false
  }
}

/**
 * Passage quotidien de synchronisation d'appartenance (chantier 1 du cycle de vie
 * de clan). Le verrou de concurrence est en base, dans ClanLifecycleRun, et non un
 * booleen en memoire : le web et le worker sont deux process distincts.
 */
async function runClanLifecycleMembershipSync() {
  const summary = await runMembershipSyncPass({ source: 'cron' })

  const detail =
    `mode=${summary.mode} membres=${summary.membersScanned} appels=${summary.apiCalls} ` +
    `ecarts=${summary.discrepanciesFound} en-attente=${summary.awaitingConfirmation} ` +
    `prevus=${summary.movementsPlanned} appliques=${summary.movementsApplied}`

  if (summary.status === 'skipped') {
    console.warn('[Cron] Clan lifecycle membership sync skipped:', summary.message)
    return
  }

  if (summary.status === 'failed') {
    console.error('[Cron] Clan lifecycle membership sync failed:', summary.message)
    // Alerte au salon d'administration (événement `lifecycle_incident`) : un échec silencieux laisserait la ligue
    // sans détection d'appartenance jusqu'à ce que quelqu'un ouvre l'onglet Santé.
    const result = await sendAdminAlert('lifecycle_incident', lifecycleFailedAlert(summary))
    if (!result.sent && result.reason === 'failed') {
      console.warn('[Cron] Clan lifecycle failure alert not sent:', result.error)
    }
    return
  }

  if (summary.circuitBreakerTripped) {
    console.warn(`[Cron] Clan lifecycle membership sync ABORTED — ${detail} | ${summary.message}`)
    // Le message rouge « passage abandonné » de `notifyLifecyclePass` n'était jamais envoyé : le `return` passait avant.
    await notifyLifecyclePassSafely(summary)
    return
  }

  console.info(`[Cron] Clan lifecycle membership sync done — ${detail}`)

  // Purge du parking (chantier 5). Par defaut le cron se contente de MARQUER : la
  // page SuperUser liste les candidats et c'est un humain qui archive. L'archivage
  // sans validation est un choix explicite, derriere son propre interrupteur.
  try {
    const { candidates, thresholdDays } = await listArchiveCandidates()

    if (candidates.length > 0) {
      const autoArchive = await getUngroupedAutoArchive()

      if (autoArchive) {
        const { archived } = await archiveMembers(candidates.map((c) => c.memberId))
        console.info(
          `[Cron] Ungrouped purge — ${archived} membre(s) archive(s) automatiquement (seuil ${thresholdDays} j)`
        )
      } else {
        console.info(
          `[Cron] Ungrouped purge — ${candidates.length} candidat(s) au-dela de ${thresholdDays} j, ` +
            'en attente de validation SuperUser'
        )
      }
    }
  } catch (error) {
    console.warn('[Cron] Ungrouped purge failed:', error)
  }

  await notifyLifecyclePassSafely(summary)
}

/**
 * Hors du chemin critique : la notification ne doit jamais faire echouer un
 * passage dont les mouvements sont deja ecrits.
 */
async function notifyLifecyclePassSafely(summary: Awaited<ReturnType<typeof runMembershipSyncPass>>) {
  try {
    const notified = await notifyLifecyclePass(summary, summary.movements)
    if (!notified.sent && notified.reason === 'failed') {
      console.warn('[Cron] Clan lifecycle Discord notification failed:', notified.error)
    }
  } catch (error) {
    console.warn('[Cron] Clan lifecycle Discord notification threw:', error)
  }
}

async function runDailyClanSync() {
  if (globalForCron.clanSyncInProgress) {
    console.warn('[Cron] Daily clan sync skipped because a previous run is still in progress')
    // Fraîcheur des parties : un tour sauté se voit sur /settings/cron et compte dans les alertes.
    await recordMatchSyncSkip()
    return
  }

  globalForCron.clanSyncInProgress = true

  const startedAt = new Date()
  console.info(`[Cron] Daily clan sync started at ${startedAt.toISOString()}`)

  try {
    const activeClans = await prisma.clan.findMany({
      where: { isActive: true },
      select: {
        id: true,
        name: true,
      },
      orderBy: { id: 'asc' },
    })

    if (activeClans.length === 0) {
      console.info('[Cron] No active clans found for nightly sync')
      return
    }

    const failureTracker = getFailureTracker()
    let importedMatches = 0
    let syncedClans = 0
    // Fraîcheur des parties (docs/TODO/fraicheur-des-parties.md) : délais, parties en attente, une écriture en fin de tour.
    const health = await startMatchSyncPass(startedAt)

    for (const clan of activeClans) {
      const execution = await startCronExecution({
        clanId: clan.id,
        action: 'daily_sync',
        source: 'scheduler',
      })

      let countedForHealth = false
      try {
        const result = await syncClanWithRetry(clan.id, clan.name, health.tracker)
        health.addClan(result ?? null)
        countedForHealth = true
        const clanImportedMatches = result?.importedMatches ?? result?.importedCount ?? 0
        const errorsCount = result?.errorsCount ?? result?.errors?.length ?? 0
        const isPartialSync = result?.status === 'partial' || errorsCount > 0
        const telemetrySync = await runTelemetryBatchForClan(clan.id)
        syncedClans += 1
        importedMatches += clanImportedMatches
        failureTracker.set(clan.id, 0)

        console.info(
          `[Cron] Clan "${clan.name}" (${clan.id}) synced: ${clanImportedMatches} imported matches`
        )

        if (isPartialSync) {
          await finishCronExecution({
            id: execution.id,
            startedAt: execution.startedAt,
            status: 'partial',
            message: `Daily sync partial: ${clanImportedMatches} imported match(es), ${errorsCount} error(s). Stats recalculation skipped.`,
            details: {
              importedMatches: clanImportedMatches,
              errorsCount,
              errorsPreview: result?.errorsPreview ?? result?.errors?.slice(0, 5),
              telemetrySync,
              statsSync: {
                status: 'skipped',
                reason: 'partial_import',
              },
              result,
            },
          })

          continue
        }

        if (clanImportedMatches <= 0) {
          await finishCronExecution({
            id: execution.id,
            startedAt: execution.startedAt,
            status: 'success',
            message: 'Daily sync completed: no new matches, stats recalculation skipped.',
            details: {
              importedMatches: clanImportedMatches,
              telemetrySync,
              statsSync: {
                status: 'skipped',
                reason: 'no_new_matches',
              },
              result,
            },
          })

          continue
        }

        try {
          await syncTrackedClanStats(clan.id)
        } catch (statsError) {
          const statsErrorMessage =
            statsError instanceof Error ? statsError.message : 'Stats recalculation failed'

          await finishCronExecution({
            id: execution.id,
            startedAt: execution.startedAt,
            status: 'partial',
            message: `Daily sync completed: ${clanImportedMatches} imported match(es), but stats recalculation failed.`,
            details: {
              importedMatches: clanImportedMatches,
              telemetrySync,
              statsSync: {
                status: 'failed',
                reason: statsErrorMessage,
              },
              result,
            },
          })

          continue
        }

        try {
          const { refreshChallengeProgressForClan } = await loadChallengeService()
          await refreshChallengeProgressForClan(clan.id)
        } catch (challengeError) {
          console.warn(
            `[Cron] Failed to refresh challenge progress for clan "${clan.name}" (${clan.id})`,
            challengeError
          )
        }

        await finishCronExecution({
          id: execution.id,
          startedAt: execution.startedAt,
          status: 'success',
          message: `Daily sync completed: ${clanImportedMatches} imported match(es). Stats recalculated automatically.`,
          details: {
            importedMatches: clanImportedMatches,
            telemetrySync,
            statsSync: {
              status: 'success',
              reason: 'post_import_recalc',
            },
            result,
          },
        })
      } catch (error) {
        if (!countedForHealth) health.addClan(null)
        const consecutiveFailures = (failureTracker.get(clan.id) ?? 0) + 1
        failureTracker.set(clan.id, consecutiveFailures)

        console.error(
          `[Cron] Clan "${clan.name}" (${clan.id}) failed to sync. Consecutive failures: ${consecutiveFailures}`,
          error
        )

        if (consecutiveFailures >= MAX_SYNC_ATTEMPTS) {
          console.error(
            `[Cron][ALERT] Clan "${clan.name}" (${clan.id}) sync failed ${consecutiveFailures} times in a row`
          )
        }

        await finishCronExecution({
          id: execution.id,
          startedAt: execution.startedAt,
          status: 'failed',
          message: error instanceof Error ? error.message : 'Daily sync failed',
          details: {
            consecutiveFailures,
          },
        }).catch(() => undefined)
      }
    }

    const finishedAt = new Date()
    await health.finish(finishedAt)

    console.info(
      `[Cron] Daily clan sync finished at ${finishedAt.toISOString()} - synced clans: ${syncedClans}/${activeClans.length}, imported matches: ${importedMatches}`
    )
  } catch (error) {
    console.error('[Cron] Daily clan sync failed before processing clans', error)
  } finally {
    globalForCron.clanSyncInProgress = false
  }
}

export async function sendNotificationsReminders(
  reminderType: 'clan_online'
) {
  const { notifyInviteReminder } = await loadNotificationService()

  const activeMembers = await prisma.clanMember.findMany({
    where: { isActive: true, joinStatus: 'active' },
    select: { id: true },
    orderBy: { id: 'asc' },
  })

  if (activeMembers.length === 0) {
    return
  }

  if (reminderType === 'clan_online') {
    await Promise.all(
      activeMembers.map((member) => notifyInviteReminder(member.id))
    )
  }
}

export async function processChallenges() {
  const { endChallenge, refreshChallengeProgressForClan } = await loadChallengeService()

  if (globalForCron.challengeProcessingInProgress) {
    console.warn('[Cron] Challenge processing skipped because a previous run is still in progress')
    return
  }

  globalForCron.challengeProcessingInProgress = true
  const now = new Date()
  console.info(`[Cron] Challenge processing started at ${now.toISOString()}`)

  try {
    const activeClans = await prisma.clan.findMany({
      where: { isActive: true },
      select: { id: true, name: true },
      orderBy: { id: 'asc' },
    })

    if (activeClans.length === 0) {
      console.info('[Cron] No active clans found for challenge processing')
      return
    }

    const clansWithActiveChallenges = await prisma.challenge.findMany({
      where: { status: 'active' },
      select: { clanId: true },
      distinct: ['clanId'],
    })
    const clanIdsWithActiveChallenges = new Set(
      clansWithActiveChallenges.map((entry) => entry.clanId)
    )

    const expiredChallenges = await prisma.challenge.findMany({
      where: {
        status: 'active',
        endDate: { lte: now },
      },
      select: { id: true, clanId: true },
    })
    const expiredByClan = new Map<number, typeof expiredChallenges>()
    for (const challenge of expiredChallenges) {
      const list = expiredByClan.get(challenge.clanId) ?? []
      list.push(challenge)
      expiredByClan.set(challenge.clanId, list)
    }

    const pendingToActivate = await prisma.challenge.findMany({
      where: {
        status: 'pending',
        startDate: { lte: now },
      },
      select: { id: true, clanId: true },
    })
    const pendingByClan = new Map<number, typeof pendingToActivate>()
    for (const challenge of pendingToActivate) {
      const list = pendingByClan.get(challenge.clanId) ?? []
      list.push(challenge)
      pendingByClan.set(challenge.clanId, list)
    }

    let totalEnded = 0
    let totalActivated = 0

    for (const clan of activeClans) {
      const execution = await startCronExecution({
        clanId: clan.id,
        action: 'challenge_processing',
        source: 'scheduler',
      })

      try {
        let refreshed = false
        if (clanIdsWithActiveChallenges.has(clan.id)) {
          await refreshChallengeProgressForClan(clan.id)
          refreshed = true
          console.info(`[Cron] Challenge progress refreshed for clan ${clan.id}`)
        }

        let endedCount = 0
        for (const challenge of expiredByClan.get(clan.id) ?? []) {
          try {
            await endChallenge(challenge.id)
            endedCount += 1
            console.info(`[Cron] Challenge ${challenge.id} (clan ${clan.id}) ended`)
          } catch (error) {
            console.error(`[Cron] Failed to end challenge ${challenge.id}`, error)
          }
        }

        let activatedCount = 0
        for (const challenge of pendingByClan.get(clan.id) ?? []) {
          try {
            await prisma.challenge.update({
              where: { id: challenge.id },
              data: { status: 'active' },
            })
            activatedCount += 1
            console.info(`[Cron] Challenge ${challenge.id} (clan ${clan.id}) activated`)
          } catch (error) {
            console.error(`[Cron] Failed to activate challenge ${challenge.id}`, error)
          }
        }

        totalEnded += endedCount
        totalActivated += activatedCount

        await finishCronExecution({
          id: execution.id,
          startedAt: execution.startedAt,
          status: 'success',
          message: `Challenge processing completed: refreshed=${refreshed}, ended=${endedCount}, activated=${activatedCount}`,
          details: { refreshed, endedCount, activatedCount },
        })
      } catch (error) {
        console.error(`[Cron] Challenge processing failed for clan ${clan.id}`, error)

        await finishCronExecution({
          id: execution.id,
          startedAt: execution.startedAt,
          status: 'failed',
          message: error instanceof Error ? error.message : 'Challenge processing failed',
        }).catch(() => undefined)
      }
    }

    console.info(
      `[Cron] Challenge processing finished — ended: ${totalEnded}, activated: ${totalActivated}`
    )
  } catch (error) {
    console.error('[Cron] Challenge processing failed', error)
  } finally {
    globalForCron.challengeProcessingInProgress = false
  }
}

/**
 * Un passage à la fois : la purge de conservation peut durer (première nuit après l'ouverture de l'interrupteur :
 * 16 910 matchs au comptage du 2026-11-26), et un second passage lancé à la main relirait la même table en parallèle.
 */
async function runDbMaintenance() {
  if (globalForCron.dbMaintenanceInProgress) {
    console.warn('[Cron] DB maintenance ignorée — passage précédent encore en cours')
    return
  }

  globalForCron.dbMaintenanceInProgress = true
  try {
    await runDbMaintenanceSteps()
  } finally {
    globalForCron.dbMaintenanceInProgress = false
  }
}

async function runDbMaintenanceSteps() {
  try {
    const result = await finalizeOrphanedRuns()
    // Les passages du cycle de vie ont leur propre table de run : ils ne sont pas
    // couverts par finalizeOrphanedRuns, et un passage reste bloque empecherait
    // tous les suivants de demarrer (verrou en base).
    const staleLifecycleRuns = await closeStaleLifecycleRuns()
    console.info(
      `[Cron] DB maintenance — orphaned runs finalized: cronExecutions=${result.cronExecutions}, resolutionRuns=${result.resolutionRuns}, lifecycleRuns=${staleLifecycleRuns}`
    )
  } catch (error) {
    console.error('[Cron] DB maintenance failed', error)
  }

  // Suppressions de la maintenance, chacune à part pour qu'un échec n'empêche pas le reste : le journal des actions
  // d'administration au-delà de sa durée de conservation (12 mois, docs/TODO/administration.md Q10)…
  try {
    const purgedAdminActions = await purgeExpiredAdminActions()
    console.info(`[Cron] DB maintenance — admin action log purged: ${purgedAdminActions} row(s) older than 12 months`)
  } catch (error) {
    console.error('[Cron] DB maintenance — admin action log purge failed', error)
  }

  // … l'historique du Coach IA (docs/TODO/chatbot-ia.md §4.3) : fils inactifs depuis 12 mois, messages en cascade,
  // lignes d'usage de plus de 13 mois…
  try {
    const purgedCoach = await purgeExpiredCoachHistory()
    console.info(
      `[Cron] DB maintenance — coach history purged: ${purgedCoach.conversations} conversation(s), ${purgedCoach.usages} usage row(s)`
    )
  } catch (error) {
    console.error('[Cron] DB maintenance — coach history purge failed', error)
  }

  // … et la géolocalisation de la télémétrie (replay, tracés) : 30 jours, 90 pour un Top 1 ou un custom
  // (docs/ops/database-performance.md §4.4, décision du 2026-10-27), seulement si l'interrupteur de /settings/database
  // est ouvert — il est fermé par défaut.
  try {
    const geo = await applyGeoRetention()
    console.info(
      !geo.enabled
        ? '[Cron] DB maintenance — geolocation purge skipped: switch off (/settings/database)'
        : 'skipped' in geo
          ? '[Cron] DB maintenance — geolocation purge skipped: manual purge running (/settings/database)'
          : `[Cron] DB maintenance — geolocation purged: ${geo.purged} match(es) older than ${GEO_RETENTION_DAYS} days (${GEO_PROTECTED_RETENTION_DAYS} for Top 1 / custom)`
    )
  } catch (error) {
    console.error('[Cron] DB maintenance — geolocation purge failed', error)
  }
}

/**
 * Recompte ce que la purge de géolocalisation retirerait, pour tous les seuils à la fois.
 *
 * Un parcours complet de `SquadMatchTelemetry` coûte 144 s (2026-11-26) et lit tous les blobs de géolocalisation (voir
 * `src/lib/telemetry-geo-purge.ts`). Le faire une fois par nuit rend la page SuperUser
 * instantanée : elle ne fait plus que lire le résultat publié dans `AppConfig`. Il s'efface devant une purge manuelle
 * en cours (elle recompte à sa fin) et devant un autre comptage (bail en base, tous process confondus).
 */
async function runGeoPurgeCount() {
  if (globalForCron.geoPurgeCountInProgress) {
    console.warn('[Cron] Comptage purge géoloc ignoré — passage précédent encore en cours')
    return
  }

  globalForCron.geoPurgeCountInProgress = true
  try {
    const result = await refreshGeoPurgeCounts('cron')
    if (result.status === 'skipped') {
      console.info(
        result.reason === 'purge_running'
          ? '[Cron] Comptage purge géoloc ignoré — purge manuelle en cours, elle recomptera à sa fin'
          : '[Cron] Comptage purge géoloc ignoré — un autre comptage est en cours'
      )
      return
    }
    const counts = result.counts
    const cible = counts.byThreshold['14']
    console.info(
      `[Cron] Comptage purge géoloc — ${counts.totalWithGeo} matchs avec tracés, ` +
        `${cible?.purgeable ?? 0} purgeables à 14 j (${cible?.protectedMatches ?? 0} protégés) ` +
        `en ${(counts.durationMs / 1000).toFixed(0)}s`
    )
  } catch (error) {
    console.error('[Cron] Comptage purge géoloc échoué', error)
  } finally {
    globalForCron.geoPurgeCountInProgress = false
  }
}

/**
 * Emplacements des véhicules observés de la Carte des ressources : relit les montées de véhicules des 90 derniers jours
 * (~17 500 parties sur les cinq cartes, par lots de 50) et remplace, carte par carte, `ResourceVehicleSpot` et
 * `ResourceVehicleMapStat`. Tâche globale : pas de ligne `CronExecution` (dont `clanId` est obligatoire), la trace est
 * `ResourceVehicleMapStat.computedAt` et le journal, comme `telemetry_geo_purge_count`.
 */
async function runResourceVehicleSpots() {
  if (globalForCron.resourceVehicleSpotsInProgress) {
    console.warn('[Cron] Véhicules observés (carte des ressources) ignoré — passage précédent encore en cours')
    return
  }

  globalForCron.resourceVehicleSpotsInProgress = true
  try {
    const summary = await computeResourceVehicleSpots({
      now: new Date(),
      onMap: (map) => console.info(`[Cron] Véhicules observés — ${formatResourceVehicleMapSummary(map)}`),
    })
    console.info(
      `[Cron] Véhicules observés (carte des ressources) — ${summary.maps.length} cartes en ` +
        `${(summary.durationMs / 1000).toFixed(0)}s (tas max ${summary.peakHeapMb} Mo)`
    )
  } catch (error) {
    console.error('[Cron] Véhicules observés (carte des ressources) échoué', error)
  } finally {
    globalForCron.resourceVehicleSpotsInProgress = false
  }
}

/**
 * Préchauffage de la vitrine de l'accueil (docs/TODO/geo-seo-propositions.md, 5.2) : son cache vit dans le process web,
 * que le cron appelle par `INTERNAL_APP_URL` (`POST /api/internal/home-showcase/warm`, secret `CRON_BOOTSTRAP_SECRET`).
 * Toutes les 4 minutes, sous la durée du cache (5 min) : aucun visiteur ni robot ne tombe sur une lecture à froid (~2 s),
 * même après un redémarrage du web. Tâche globale : pas de ligne `CronExecution`, trace dans le journal en cas d'échec.
 */
async function runHomeShowcaseWarm() {
  const headers = getInternalCronAuthHeaders()
  if (!headers['x-cron-bootstrap-secret']) {
    if (!globalForCron.homeShowcaseWarmSecretWarned) {
      globalForCron.homeShowcaseWarmSecretWarned = true
      console.warn('[Cron] Préchauffage de la vitrine ignoré — CRON_BOOTSTRAP_SECRET absent')
    }
    return
  }

  let failure: string | null = null
  try {
    const response = await fetch(`${getInternalApiBaseUrl()}/api/internal/home-showcase/warm`, {
      method: 'POST',
      headers,
      cache: 'no-store',
      signal: AbortSignal.timeout(60_000),
    })
    // 403 : le web n'a pas le même CRON_BOOTSTRAP_SECRET que le cron (units systemd, docs/ops/deployment.md).
    if (!response.ok) failure = `HTTP ${response.status}`
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error)
  }

  // Toutes les 4 minutes : une ligne quand l'échec apparaît ou change, une quand il cesse — pas 360 par jour.
  if (failure !== (globalForCron.homeShowcaseWarmFailure ?? null)) {
    if (failure) console.error(`[Cron] Préchauffage de la vitrine échoué — ${failure}`)
    else console.info('[Cron] Préchauffage de la vitrine rétabli')
    globalForCron.homeShowcaseWarmFailure = failure
  }
}

/**
 * Veille du matin du SuperUser : la boîte « À traiter » de l'accueil Plateforme (`src/lib/admin-inbox/`), envoyée au
 * salon Discord d'administration (événement `daily_digest`) **seulement** si une décision ou un incident attend — les
 * lignes « à relire » seules ne réveillent personne. Couvre ce qui n'a pas d'alerte immédiate : tâches en échec,
 * worker arrêté, parties qui expirent, configuration. Tâche globale, sans ligne `CronExecution` ; trace dans le journal.
 */
async function runAdminDailyDigest() {
  // Avis sur le modèle du Coach IA (arrêt ou prix dans les 30 jours) : même heure, message à part, jamais bloquant.
  await notifyCoachModelNoticeIfNeeded()
  try {
    const inbox = await getAdminInbox()
    const actionable = actionableInboxItems(inbox)
    if (actionable.length === 0) {
      console.info(`[Cron] Veille du matin — rien à traiter (${inbox.items.length} ligne(s) à relire)`)
      return
    }

    const result = await sendAdminAlert('daily_digest', dailyDigestAlert(inbox))
    console.info(
      `[Cron] Veille du matin — ${actionable.length} sujet(s) : ${result.sent ? 'envoyée' : `non envoyée (${result.reason})`}`
    )
  } catch (error) {
    console.error('[Cron] Veille du matin échouée', error)
  }
}

async function resolveEncounteredPlayerClans() {
  if (globalForCron.encounteredPlayerResolutionInProgress) {
    console.warn('[Cron] Encountered player clan resolution skipped — previous run still in progress')
    return
  }

  if (!(await isEncounteredPlayerResolutionEnabled())) {
    console.info('[Cron] Encountered player clan resolution disabled via config — skipping')
    return
  }

  globalForCron.encounteredPlayerResolutionInProgress = true
  const startedAt = new Date()
  console.info(`[Cron] Encountered player clan resolution started at ${startedAt.toISOString()}`)

  const batchSize = await getEncounteredPlayerResolutionBatchSize()
  const rateLimitBefore = await getLatestPubgRateLimitSnapshot().catch(() => null)

  const run = await prisma.encounteredPlayerResolutionRun.create({
    data: {
      source: 'cron',
      status: 'running',
      startedAt,
      rateLimitRemainingBefore: rateLimitBefore?.remaining ?? null,
    },
  })

  let candidatesSelected = 0
  let uniqueCandidatesSelected = 0
  let crossClanCandidatesSelected = 0
  let resolvedFromCache = 0
  let resolvedWithClan = 0
  let resolvedWithoutClan = 0
  let failed = 0
  let runStatus: 'success' | 'failed' = 'success'
  let runErrorMessage: string | null = null

  const thresholds = {
    minEncounters: ENCOUNTERED_PLAYER_MIN_ENCOUNTERS_BEFORE_RESOLUTION,
    maxAttempts: ENCOUNTERED_PLAYER_MAX_RESOLVE_ATTEMPTS,
  }

  let killFeedResolved = 0
  let killFeedNotFound = 0
  let killFeedFailed = 0

  try {
    // Priorité 0 (2026-10-03) : les adversaires du kill feed jamais relevés dans un lobby (« Joueur inconnu » de la
    // Némésis). Même lot et même quota : ils passent en tête, les joueurs croisés complètent le lot. Un appel donne
    // leur nom et leur clan (src/lib/kill-feed-name-resolution.ts). Une erreur ici ne bloque pas la suite du lot.
    let killFeedCandidates: KillFeedCandidate[] = []
    try {
      killFeedCandidates = await selectUnnamedKillFeedAccounts(batchSize)
    } catch (error) {
      console.error('[Cron] Kill feed name discovery failed — batch continues with encountered players only', error)
    }
    for (const candidate of killFeedCandidates) {
      const result = await resolveKillFeedAccount(candidate)
      if (result.outcome === 'not_found') killFeedNotFound += 1
      else if (result.outcome === 'failed') {
        killFeedFailed += 1
        console.error(`[Cron] Failed to resolve name for kill feed account ${candidate.pubgAccountId}`, result.error)
      } else killFeedResolved += 1
    }

    // Une identité (pubgAccountId+platformShard) = une ligne `Player`, priorisée par ses compteurs tous clans
    // (fin d'EncounteredPlayer, étape 3 — docs/TODO/inventaire-2026-10-20.md §6).
    const remainingBatch = batchSize - killFeedCandidates.length
    const candidates = remainingBatch > 0 ? await selectPrioritizedEncounteredPlayerIdentities(remainingBatch, thresholds) : []

    uniqueCandidatesSelected = candidates.length
    candidatesSelected = candidates.reduce((sum, candidate) => sum + candidate.distinctClanCount, 0)
    crossClanCandidatesSelected = candidates.filter((candidate) => candidate.distinctClanCount > 1).length

    for (const candidate of candidates) {
      const result = await resolveOneEncounteredPlayerCandidate(candidate, { source: 'cron' })

      if (result.outcome === 'cache_hit') {
        resolvedFromCache += 1
      } else if (result.outcome === 'resolved_with_clan') {
        resolvedWithClan += 1
      } else if (result.outcome === 'resolved_without_clan') {
        resolvedWithoutClan += 1
      } else {
        failed += 1
        console.error(
          `[Cron] Failed to resolve clan for encountered player ${candidate.pubgAccountId}`,
          result.error
        )
      }
    }

    console.info(
      `[Cron] Encountered player clan resolution finished at ${new Date().toISOString()} — run=${run.id}, uniqueCandidates=${uniqueCandidatesSelected}, crossClanCandidates=${crossClanCandidatesSelected}, resolvedWithClan=${resolvedWithClan}, resolvedWithoutClan=${resolvedWithoutClan}, resolvedFromCache=${resolvedFromCache}, failed=${failed}, killFeedNamed=${killFeedResolved}, killFeedNotFound=${killFeedNotFound}, killFeedFailed=${killFeedFailed}`
    )
  } catch (error) {
    runStatus = 'failed'
    runErrorMessage = error instanceof Error ? error.message : String(error)
    console.error('[Cron] Encountered player clan resolution failed before processing batch', error)
  } finally {
    // En identités `Player` depuis l'étape 3 (2026-10-21) ; auparavant en lignes `EncounteredPlayer` (une par clan).
    // Lecture couverte par l'index `idx_player_resolution_priority`.
    const backlogRemaining = await prisma.player
      .count({
        where: {
          clanResolvedAt: null,
          encounterCount: { gte: ENCOUNTERED_PLAYER_MIN_ENCOUNTERS_BEFORE_RESOLUTION },
          resolveAttempts: { lt: ENCOUNTERED_PLAYER_MAX_RESOLVE_ATTEMPTS },
        },
      })
      .catch(() => null)
    const rateLimitAfter = await getLatestPubgRateLimitSnapshot().catch(() => null)
    const finishedAt = new Date()
    // Les comptes du kill feed consomment le même quota : comptés dans les appels PUBG du passage.
    const pubgApiCalls = resolvedWithClan + resolvedWithoutClan + failed + killFeedResolved + killFeedNotFound + killFeedFailed

    await prisma.encounteredPlayerResolutionRun
      .update({
        where: { id: run.id },
        data: {
          status: runStatus,
          finishedAt,
          durationMs: finishedAt.getTime() - startedAt.getTime(),
          candidatesSelected,
          uniqueCandidatesSelected,
          crossClanCandidatesSelected,
          resolvedFromCache,
          pubgApiCalls,
          resolvedWithClan,
          resolvedWithoutClan,
          failed,
          // `encounterRowsUpdated` et `rowsResolvedPerApiCall` comptaient des lignes `EncounteredPlayer` : plus écrits
          // depuis la fin d'EncounteredPlayer, étape 4 (colonnes gardées pour l'historique des passages).
          backlogRemaining,
          rateLimitRemainingAfter: rateLimitAfter?.remaining ?? null,
          errorMessage: runErrorMessage,
        },
      })
      .catch(() => undefined)

    globalForCron.encounteredPlayerResolutionInProgress = false
  }
}

export type CronScheduleKey =
  | 'daily_sync'
  | 'daily_stats_recalc'
  | 'daily_lifetime_stats_sync'
  | 'daily_season_stats_sync'
  | 'clan_online_reminder'
  | 'challenge_processing'
  | 'encountered_player_clan_resolution'
  | 'clan_lifecycle_membership_sync'
  | 'db_maintenance'
  | 'telemetry_geo_purge_count'
  | 'resource_vehicle_spots'
  | 'admin_daily_digest'
  | 'home_showcase_warm'

const CRON_SCHEDULE_DEFINITIONS: CronScheduleSpec<CronScheduleKey>[] = [
  {
    key: 'daily_sync',
    envVar: 'CLAN_MATCH_SYNC_CRON',
    defaultExpression: '*/30 * * * *',
    run: runDailyClanSync,
  },
  {
    key: 'daily_stats_recalc',
    envVar: 'CLAN_STATS_RECALC_CRON',
    defaultExpression: '0 3 * * *',
    run: recalculateStatsDaily,
  },
  {
    key: 'daily_lifetime_stats_sync',
    envVar: 'CLAN_LIFETIME_STATS_SYNC_CRON',
    defaultExpression: '0 */4 * * *',
    run: syncLifetimeStatsDaily,
  },
  {
    key: 'daily_season_stats_sync',
    envVar: 'CLAN_SEASON_STATS_SYNC_CRON',
    defaultExpression: '0 5 * * *',
    run: syncSeasonStatsDaily,
  },
  {
    key: 'clan_online_reminder',
    envVar: 'CLAN_ONLINE_REMINDER_CRON',
    defaultExpression: '0 18 * * *',
    run: () => sendNotificationsReminders('clan_online'),
  },
  {
    key: 'challenge_processing',
    envVar: 'CHALLENGE_PROCESSING_CRON',
    defaultExpression: '0 0 * * *',
    run: processChallenges,
  },
  {
    key: 'encountered_player_clan_resolution',
    envVar: 'ENCOUNTERED_PLAYER_CLAN_RESOLUTION_CRON',
    defaultExpression: '*/30 * * * *',
    run: resolveEncounteredPlayerClans,
  },
  {
    // Synchronisation de l'appartenance de clan des membres suivis. Place a 01h45,
    // juste avant daily_sync (02h00) : les mouvements sont appliques avant que les
    // agregats du matin ne soient recalcules, donc les stats partent du bon clan.
    key: 'clan_lifecycle_membership_sync',
    envVar: 'CLAN_LIFECYCLE_MEMBERSHIP_SYNC_CRON',
    defaultExpression: '45 1 * * *',
    run: runClanLifecycleMembershipSync,
  },
  {
    key: 'db_maintenance',
    envVar: 'DB_MAINTENANCE_CRON',
    // 01:15, avant daily_sync (02:00) : les tableaux de bord du matin sont à jour.
    defaultExpression: '15 1 * * *',
    run: runDbMaintenance,
  },
  {
    // 06:00 : apres daily_season_stats_sync (05:00) et avant l'usage de la journee. Le scan lit
    // tous les blobs de geolocalisation (144 s le 2026-11-26), il ne doit chevaucher aucun autre travail lourd.
    key: 'telemetry_geo_purge_count',
    envVar: 'TELEMETRY_GEO_PURGE_COUNT_CRON',
    defaultExpression: '0 6 * * *',
    run: runGeoPurgeCount,
  },
  {
    // 06:30 : apres le comptage de purge geo (06:00, 144 s le 2026-11-26, 22 s juste apres la compression) et avant
    // l'usage de la journee. Lit les colonnes vehicules de ~17 500 telemetries (lots de 50) ; seule
    // encountered_player_clan_resolution (*/30, quelques secondes de base) tombe a la meme minute.
    key: 'resource_vehicle_spots',
    envVar: 'RESOURCE_VEHICLE_SPOTS_CRON',
    defaultExpression: '30 6 * * *',
    run: runResourceVehicleSpots,
  },
  {
    // 09:00 : après tous les travaux de la nuit (01:15 à 06:30), pour en relever les échecs ; quelques lectures, ~1 s.
    key: 'admin_daily_digest',
    envVar: 'ADMIN_DAILY_DIGEST_CRON',
    defaultExpression: '0 9 * * *',
    run: runAdminDailyDigest,
  },
  {
    // Toutes les 4 minutes, sous la durée du cache de la vitrine (5 min) : un appel HTTP au web, ~2 s de lectures.
    key: 'home_showcase_warm',
    envVar: 'HOME_SHOWCASE_WARM_CRON',
    defaultExpression: '*/4 * * * *',
    run: runHomeShowcaseWarm,
  },
]

async function loadCronScheduleOverrides(): Promise<Map<string, string>> {
  const overrides = await prisma.cronSchedule.findMany({ select: { key: true, expression: true } })
  return new Map(overrides.map((row) => [row.key, row.expression]))
}

function cronScheduleRunner() {
  globalForCron.cronScheduleRunner ??= createCronScheduleRunner({
    specs: CRON_SCHEDULE_DEFINITIONS,
    loadOverrides: loadCronScheduleOverrides,
    schedule: (expression, run) =>
      cron.schedule(
        expression,
        async () => {
          await run()
        },
        { timezone: DAILY_SYNC_TIMEZONE }
      ),
    validate: (expression) => cron.validate(expression),
    timezone: DAILY_SYNC_TIMEZONE,
  })
  return globalForCron.cronScheduleRunner
}

export function isCronScheduleKey(key: string): key is CronScheduleKey {
  return CRON_SCHEDULE_DEFINITIONS.some((definition) => definition.key === key)
}

export async function initCronJobs() {
  if (globalForCron.clanSyncCronInitialized) {
    return
  }

  if (!isCronWorkerEnabled()) {
    console.info(
      '[Cron] Skipping cron initialization because this worker is not designated to run scheduled jobs'
    )
    return
  }

  // Set before the first await: two concurrent calls to initCronJobs() must not
  // both pass this guard and create duplicate ScheduledTasks.
  globalForCron.clanSyncCronInitialized = true

  await cronScheduleRunner().start()

  // Un horaire changé depuis /settings/cron est enregistré en base par le web : ce processus le reprend ici.
  globalForCron.cronScheduleRefreshTimer ??= setInterval(() => {
    void cronScheduleRunner().refresh()
  }, CRON_SCHEDULE_REFRESH_MS)
  globalForCron.cronScheduleRefreshTimer.unref?.()
}

/**
 * Replanifie aussitôt, dans le processus qui porte les tâches, celles dont l'horaire a changé en base. Sans effet
 * ailleurs (le web en production) : le service cron le reprend dans la minute. Ne jamais planifier depuis une route.
 */
export async function refreshCronSchedules(): Promise<CronScheduleKey[]> {
  if (!isCronJobsInitialized()) return []
  return cronScheduleRunner().refresh()
}

export async function getEffectiveCronSchedules() {
  const overrides = await loadCronScheduleOverrides()

  return CRON_SCHEDULE_DEFINITIONS.map((definition) => ({
    key: definition.key,
    ...resolveCronSchedule(definition, overrides.get(definition.key), process.env),
    timezone: DAILY_SYNC_TIMEZONE,
  }))
}

export function isCronJobsInitialized() {
  return globalForCron.clanSyncCronInitialized === true
}
