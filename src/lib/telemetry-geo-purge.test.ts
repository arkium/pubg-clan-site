import { Prisma } from '@prisma/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// Prisma neutralisé : seules les requêtes brutes de la purge et `AppConfig` (interrupteur, état, bail) sont simulés.
const mocks = vi.hoisted(() => ({
  queryRaw: vi.fn(),
  executeRaw: vi.fn(),
  configFindUnique: vi.fn(),
  configUpsert: vi.fn(),
  configCreate: vi.fn(),
  configDeleteMany: vi.fn(),
}))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    $queryRaw: mocks.queryRaw,
    $executeRaw: mocks.executeRaw,
    appConfig: {
      findUnique: mocks.configFindUnique,
      upsert: mocks.configUpsert,
      create: mocks.configCreate,
      deleteMany: mocks.configDeleteMany,
    },
  },
}))

import { GEO_PROTECTED_RETENTION_DAYS, GEO_RETENTION_DAYS } from '@/lib/geo-retention'
import {
  GEO_COUNT_LEASE_KEY,
  GEO_COUNT_LEASE_STALE_MS,
  GEO_PURGE_BATCH_SIZE,
  GEO_PURGE_COUNTS_KEY,
  GEO_PURGE_NOTICE_TTL_MS,
  GEO_PURGE_RUN_KEY,
  GEO_PURGE_RUN_STALE_MS,
  GEO_RETENTION_ENABLED_KEY,
  applyGeoRetention,
  isCountLeaseStale,
  isGeoCountRunning,
  isNoticeExpired,
  isRunStale,
  parseSelection,
  purgeExpiredGeolocation,
  refreshGeoPurgeCounts,
  resolveCutoff,
  resolveRetentionCutoffs,
  retentionTargetOf,
  startGeoPurgeRun,
  writeGeoRetentionEnabled,
  type GeoPurgeCounts,
  type GeoPurgeRunState,
} from '@/lib/telemetry-geo-purge'

beforeEach(() => {
  mocks.queryRaw.mockReset()
  mocks.executeRaw.mockReset()
  mocks.configFindUnique.mockReset()
  mocks.configUpsert.mockReset()
  mocks.configCreate.mockReset()
  mocks.configDeleteMany.mockReset()
})

/** `AppConfig` en mémoire : clé unique (P2002 au doublon, comme MariaDB), `deleteMany` conditionné à la valeur. */
function useConfigStore(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial))
  mocks.configFindUnique.mockImplementation(async ({ where }: { where: { key: string } }) =>
    store.has(where.key) ? { key: where.key, value: store.get(where.key) } : null
  )
  mocks.configUpsert.mockImplementation(async ({ where, update }: { where: { key: string }; update: { value: string } }) => {
    store.set(where.key, update.value)
    return {}
  })
  mocks.configCreate.mockImplementation(async ({ data }: { data: { key: string; value: string } }) => {
    if (store.has(data.key)) {
      throw new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: 'test' })
    }
    store.set(data.key, data.value)
    return data
  })
  mocks.configDeleteMany.mockImplementation(async ({ where }: { where: { key: string; value?: string } }) => {
    if (!store.has(where.key) || (where.value !== undefined && store.get(where.key) !== where.value)) return { count: 0 }
    store.delete(where.key)
    return { count: 1 }
  })
  return store
}

/** Texte d'une requête brute (`prisma.$queryRaw\`…\``), valeurs interpolées remplacées par `?`. */
const sqlOf = (call: unknown[]) => (call[0] as TemplateStringsArray).join('?')
const isSelection = (call: unknown[]) => sqlOf(call).includes('STRAIGHT_JOIN')

/** Réponses des deux requêtes du comptage ; toute autre requête fait échouer le test. */
function countResponse(strings: TemplateStringsArray) {
  const sql = strings.join('?')
  if (sql.includes('AS withGeo')) return [{ withGeo: BigInt(10), protectedAll: BigInt(2) }]
  if (sql.includes('AS total')) return [{ total: BigInt(20) }]
  throw new Error(`requête inattendue : ${sql}`)
}

const lease = (holder: string, startedAt: Date) => JSON.stringify({ holder, startedAt: startedAt.toISOString() })
const runningPurge = (updatedAt: Date): string =>
  JSON.stringify({
    status: 'running',
    olderThanDays: 60,
    cutoff: '2026-09-26T00:00:00.000Z',
    target: 854,
    purged: 250,
    startedAt: updatedAt.toISOString(),
    updatedAt: updatedAt.toISOString(),
  } satisfies GeoPurgeRunState)

describe('resolveCutoff', () => {
  it('cale la borne sur minuit : la journée en cours n’est jamais purgée', () => {
    // 23/09 à 18h33 : la borne « 14 jours » tombe au 09/09 à 00h00, pas au 09/09 à 18h33.
    const now = new Date(2026, 8, 23, 18, 33, 12)
    const cutoff = resolveCutoff(14, now)!

    expect(cutoff.getFullYear()).toBe(2026)
    expect(cutoff.getMonth()).toBe(8)
    expect(cutoff.getDate()).toBe(9)
    expect(cutoff.getHours()).toBe(0)
    expect(cutoff.getMinutes()).toBe(0)
    expect(cutoff.getSeconds()).toBe(0)
  })

  it('ne bouge pas au fil de la journée : le nombre annoncé reste celui qui sera purgé', () => {
    const matin = resolveCutoff(14, new Date(2026, 8, 23, 7, 0, 0))!
    const soir = resolveCutoff(14, new Date(2026, 8, 23, 23, 59, 59))!

    expect(matin.getTime()).toBe(soir.getTime())
  })

  it('franchit correctement un changement de mois', () => {
    const cutoff = resolveCutoff(14, new Date(2026, 8, 5, 12, 0, 0))!
    expect(cutoff.getMonth()).toBe(7)
    expect(cutoff.getDate()).toBe(22)
  })

  it('ne pose aucune borne pour « tous les matchs »', () => {
    expect(resolveCutoff('all', new Date())).toBeNull()
  })
})

describe('parseSelection', () => {
  it('accepte les seuils proposés par l’interface', () => {
    expect(parseSelection('7')).toBe(7)
    expect(parseSelection('30')).toBe(30)
    expect(parseSelection(90)).toBe(90)
    expect(parseSelection('all')).toBe('all')
    expect(parseSelection('0')).toBe('all')
  })

  it('retombe sur 14 jours devant une valeur inconnue plutôt que de tout purger', () => {
    expect(parseSelection('999')).toBe(14)
    expect(parseSelection('abc')).toBe(14)
    expect(parseSelection(null)).toBe(14)
    expect(parseSelection(undefined)).toBe(14)
  })
})

describe('isNoticeExpired', () => {
  const termine = (finishedAt: string): GeoPurgeRunState => ({
    status: 'done',
    olderThanDays: 14,
    cutoff: null,
    target: 2679,
    purged: 2723,
    startedAt: '2026-09-23T20:50:00.000Z',
    updatedAt: finishedAt,
    finishedAt,
  })

  it('laisse le compte rendu visible juste apres la purge', () => {
    const fin = '2026-09-23T20:55:00.000Z'
    expect(isNoticeExpired(termine(fin), new Date('2026-09-23T22:00:00.000Z'))).toBe(false)
  })

  it('cesse de l’afficher passe le delai : ce n’est plus une nouvelle', () => {
    // Le compte rendu restait affiche indefiniment et laissait croire a une action en attente.
    const fin = '2026-09-23T20:55:00.000Z'
    const apres = new Date(new Date(fin).getTime() + GEO_PURGE_NOTICE_TTL_MS + 1000)
    expect(isNoticeExpired(termine(fin), apres)).toBe(true)
  })

  it('n’expire jamais un run encore en cours', () => {
    const encours = { ...termine('2026-09-23T20:55:00.000Z'), status: 'running' as const }
    expect(isNoticeExpired(encours, new Date('2027-01-01T00:00:00.000Z'))).toBe(false)
  })
})

describe('isRunStale', () => {
  const run = (overrides: Partial<GeoPurgeRunState> = {}): GeoPurgeRunState => ({
    status: 'running',
    olderThanDays: 14,
    cutoff: null,
    target: 100,
    purged: 10,
    startedAt: '2026-09-23T10:00:00.000Z',
    updatedAt: '2026-09-23T10:00:00.000Z',
    ...overrides,
  })

  it('considère orphelin un run dont le battement de cœur a cessé', () => {
    const now = new Date(new Date('2026-09-23T10:00:00.000Z').getTime() + GEO_PURGE_RUN_STALE_MS + 1000)
    expect(isRunStale(run(), now)).toBe(true)
  })

  it('laisse vivre un run qui bat encore', () => {
    const now = new Date(new Date('2026-09-23T10:00:00.000Z').getTime() + 60_000)
    expect(isRunStale(run(), now)).toBe(false)
  })

  it('ne requalifie jamais un run déjà terminé', () => {
    const now = new Date('2027-01-01T00:00:00.000Z')
    expect(isRunStale(run({ status: 'done' }), now)).toBe(false)
    expect(isRunStale(run({ status: 'cancelled' }), now)).toBe(false)
  })
})

describe('conservation de la géolocalisation', () => {
  // Valeurs interpolées d'une requête brute (`prisma.$queryRaw\`…\``) : les dates bornes y sont passées telles quelles.
  const datesOf = (call: unknown[]) => call.slice(1).filter((value): value is Date => value instanceof Date)
  const ids = (count: number, from = 0) => Array.from({ length: count }, (_, index) => ({ id: `t${from + index}` }))

  it('60 jours, 90 pour un Top 1 ou un custom (décision du 2026-10-27, 60 jours au lieu de 30 depuis le 2026-11-26, affichée sur les pages publiques)', () => {
    expect(GEO_RETENTION_DAYS).toBe(60)
    expect(GEO_PROTECTED_RETENTION_DAYS).toBe(90)
  })

  it('bornes calées sur minuit, comme la purge manuelle', () => {
    const now = new Date(2026, 9, 27, 1, 15, 0)
    const { standardCutoff, protectedCutoff } = resolveRetentionCutoffs(now)

    expect(standardCutoff.getTime()).toBe(new Date(2026, 7, 28).getTime())
    expect(protectedCutoff.getTime()).toBe(new Date(2026, 6, 29).getTime())
  })

  it('vide les lots jusqu’à épuisement et compte les matchs vidés', async () => {
    mocks.queryRaw
      .mockResolvedValueOnce(ids(GEO_PURGE_BATCH_SIZE))
      .mockResolvedValueOnce(ids(12, GEO_PURGE_BATCH_SIZE))
    mocks.executeRaw.mockImplementation(async () => 0)

    const now = new Date(2026, 9, 27, 1, 15, 0)
    expect(await purgeExpiredGeolocation(now, { pauseMs: 0 })).toBe(GEO_PURGE_BATCH_SIZE + 12)

    expect(mocks.queryRaw).toHaveBeenCalledTimes(2)
    expect(mocks.executeRaw).toHaveBeenCalledTimes(2)
    // Chaque sélection porte les deux bornes : 60 jours pour tous, 90 pour les matchs protégés.
    const { standardCutoff, protectedCutoff } = resolveRetentionCutoffs(now)
    expect(datesOf(mocks.queryRaw.mock.calls[0])).toEqual([standardCutoff, protectedCutoff])
    const sql = (mocks.queryRaw.mock.calls[0][0] as TemplateStringsArray).join('?')
    expect(sql).toMatch(/AND \(NOT \? OR \? < \?\)/)
  })

  it('n’écrit rien quand aucun match n’a dépassé sa durée', async () => {
    mocks.queryRaw.mockResolvedValueOnce([])

    expect(await purgeExpiredGeolocation(new Date(), { pauseMs: 0 })).toBe(0)
    expect(mocks.executeRaw).not.toHaveBeenCalled()
  })
})

describe('curseur des lots (2026-11-26) : une purge lit chaque ligne une fois', () => {
  const ids = (count: number, from = 0) => Array.from({ length: count }, (_, index) => ({ id: `t${from + index}` }))

  it('la conservation reprend chaque lot après le dernier id du précédent, dans l’ordre de la clé primaire', async () => {
    mocks.queryRaw.mockResolvedValueOnce(ids(GEO_PURGE_BATCH_SIZE)).mockResolvedValueOnce(ids(3, GEO_PURGE_BATCH_SIZE))
    mocks.executeRaw.mockResolvedValue(0)

    expect(await purgeExpiredGeolocation(new Date(2026, 10, 26, 1, 15), { pauseMs: 0 })).toBe(GEO_PURGE_BATCH_SIZE + 3)

    const [first, second] = mocks.queryRaw.mock.calls
    // Plan figé (EXPLAIN du 2026-11-26) : SquadMatchTelemetry par sa clé primaire depuis le curseur, sans tri.
    expect(sqlOf(first)).toMatch(/SELECT STRAIGHT_JOIN t\.id[\s\S]*WHERE t\.id > \? AND[\s\S]*ORDER BY t\.id\s+LIMIT \?/)
    expect(first.slice(1)).toContain('')
    expect(second.slice(1)).toContain(`t${GEO_PURGE_BATCH_SIZE - 1}`)
  })

  it('la purge manuelle avance aussi par curseur, puis recompte une seule fois à sa fin', async () => {
    const store = useConfigStore()
    const batches = [ids(GEO_PURGE_BATCH_SIZE), ids(4, GEO_PURGE_BATCH_SIZE)]
    mocks.queryRaw.mockImplementation(async (strings: TemplateStringsArray) =>
      strings.join('?').includes('STRAIGHT_JOIN') ? batches.shift() ?? [] : countResponse(strings)
    )
    mocks.executeRaw.mockResolvedValue(0)

    const started = await startGeoPurgeRun(60, GEO_PURGE_BATCH_SIZE + 4)
    expect(started.started).toBe(true)

    await vi.waitFor(
      () => {
        expect(store.has(GEO_PURGE_COUNTS_KEY)).toBe(true)
        expect(store.has(GEO_COUNT_LEASE_KEY)).toBe(false)
      },
      { timeout: 3000 }
    )

    const selections = mocks.queryRaw.mock.calls.filter(isSelection)
    expect(selections).toHaveLength(2)
    expect(selections[0].slice(1)).toContain('')
    expect(selections[1].slice(1)).toContain(`t${GEO_PURGE_BATCH_SIZE - 1}`)
    expect(mocks.executeRaw).toHaveBeenCalledTimes(2)
    expect(JSON.parse(store.get(GEO_PURGE_RUN_KEY)!)).toMatchObject({ status: 'done', purged: GEO_PURGE_BATCH_SIZE + 4 })
    // Le recomptage de fin de purge : un seul parcours de comptage (deux requêtes : géoloc, puis total).
    expect(mocks.queryRaw.mock.calls.filter((call) => !isSelection(call))).toHaveLength(2)
  })
})

describe('un seul parcours de la table à la fois (2026-11-26)', () => {
  const now = new Date('2026-11-26T05:00:00.000Z')
  const minutesBefore = (minutes: number) => new Date(now.getTime() - minutes * 60_000)

  it('le comptage s’efface devant une purge manuelle en cours, qui recompte à sa fin', async () => {
    useConfigStore({ [GEO_PURGE_RUN_KEY]: runningPurge(minutesBefore(1)) })

    expect(await refreshGeoPurgeCounts('cron', now)).toEqual({ status: 'skipped', reason: 'purge_running' })
    expect(mocks.queryRaw).not.toHaveBeenCalled()
    expect(mocks.configCreate).not.toHaveBeenCalled()
  })

  it('une purge orpheline (battement de cœur arrêté) ne bloque pas le comptage', async () => {
    const store = useConfigStore({ [GEO_PURGE_RUN_KEY]: runningPurge(new Date(now.getTime() - GEO_PURGE_RUN_STALE_MS - 1000)) })
    mocks.queryRaw.mockImplementation(async (strings: TemplateStringsArray) => countResponse(strings))

    const result = await refreshGeoPurgeCounts('cron', now)
    expect(result.status).toBe('done')
    expect(store.has(GEO_PURGE_COUNTS_KEY)).toBe(true)
  })

  it('un second comptage s’efface devant le bail d’un autre process, sans y toucher', async () => {
    const held = lease('cron', minutesBefore(2))
    const store = useConfigStore({ [GEO_COUNT_LEASE_KEY]: held })

    expect(await refreshGeoPurgeCounts('manual', now)).toEqual({ status: 'skipped', reason: 'count_running' })
    expect(mocks.queryRaw).not.toHaveBeenCalled()
    expect(store.get(GEO_COUNT_LEASE_KEY)).toBe(held)
  })

  it('tient le bail pendant le comptage, publie, puis le rend', async () => {
    const store = useConfigStore()
    const holders: unknown[] = []
    mocks.queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
      holders.push(JSON.parse(store.get(GEO_COUNT_LEASE_KEY) ?? 'null')?.holder)
      return countResponse(strings)
    })

    const result = await refreshGeoPurgeCounts('cron', now)

    expect(result.status).toBe('done')
    expect(holders).toEqual(['cron', 'cron'])
    expect(JSON.parse(store.get(GEO_PURGE_COUNTS_KEY)!)).toMatchObject({ totalWithGeo: 10, totalRows: 20 })
    expect(store.has(GEO_COUNT_LEASE_KEY)).toBe(false)
  })

  it('reprend le bail d’un process tué en plein comptage', async () => {
    const store = useConfigStore({ [GEO_COUNT_LEASE_KEY]: lease('after_purge', new Date(now.getTime() - GEO_COUNT_LEASE_STALE_MS - 1000)) })
    mocks.queryRaw.mockImplementation(async (strings: TemplateStringsArray) => countResponse(strings))

    expect((await refreshGeoPurgeCounts('cron', now)).status).toBe('done')
    expect(store.has(GEO_COUNT_LEASE_KEY)).toBe(false)
  })

  it('rend le bail même quand le comptage échoue', async () => {
    const store = useConfigStore()
    mocks.queryRaw.mockRejectedValue(new Error('Lost connection to MySQL server'))

    await expect(refreshGeoPurgeCounts('manual', now)).rejects.toThrow('Lost connection')
    expect(store.has(GEO_COUNT_LEASE_KEY)).toBe(false)
    expect(store.has(GEO_PURGE_COUNTS_KEY)).toBe(false)
  })

  it('un bail illisible ou trop vieux ne protège plus rien', () => {
    expect(isCountLeaseStale(lease('cron', minutesBefore(2)), now)).toBe(false)
    expect(isCountLeaseStale(lease('cron', new Date(now.getTime() - GEO_COUNT_LEASE_STALE_MS - 1)), now)).toBe(true)
    expect(isCountLeaseStale('pas du JSON', now)).toBe(true)
    expect(isCountLeaseStale('{}', now)).toBe(true)
    expect(isCountLeaseStale(null, now)).toBe(true)
  })

  it('isGeoCountRunning suit le bail : la page affiche aussi le comptage du cron', async () => {
    useConfigStore({ [GEO_COUNT_LEASE_KEY]: lease('cron', minutesBefore(1)) })
    expect(await isGeoCountRunning(now)).toBe(true)

    useConfigStore()
    expect(await isGeoCountRunning(now)).toBe(false)
  })

  it('la conservation attend la nuit suivante quand une purge manuelle tourne', async () => {
    useConfigStore({ [GEO_RETENTION_ENABLED_KEY]: 'true', [GEO_PURGE_RUN_KEY]: runningPurge(minutesBefore(1)) })

    expect(await applyGeoRetention(now, { pauseMs: 0 })).toEqual({ enabled: true, skipped: 'manual_purge_running' })
    expect(mocks.queryRaw).not.toHaveBeenCalled()
    expect(mocks.executeRaw).not.toHaveBeenCalled()
  })
})

describe('interrupteur de la conservation automatique', () => {
  it('fermé par défaut : clé absente, la maintenance ne lit ni n’écrit aucun match', async () => {
    mocks.configFindUnique.mockResolvedValue(null)

    expect(await applyGeoRetention(new Date(), { pauseMs: 0 })).toEqual({ enabled: false })
    expect(mocks.configFindUnique).toHaveBeenCalledWith({ where: { key: GEO_RETENTION_ENABLED_KEY } })
    expect(mocks.queryRaw).not.toHaveBeenCalled()
    expect(mocks.executeRaw).not.toHaveBeenCalled()
  })

  it('reste fermé pour toute valeur autre que « true »', async () => {
    for (const value of ['false', '1', 'TRUE', '']) {
      mocks.configFindUnique.mockResolvedValueOnce({ key: GEO_RETENTION_ENABLED_KEY, value })
      expect(await applyGeoRetention(new Date(), { pauseMs: 0 })).toEqual({ enabled: false })
    }
    expect(mocks.queryRaw).not.toHaveBeenCalled()
  })

  it('ouvert : applique la purge et rend le nombre de matchs vidés', async () => {
    mocks.configFindUnique.mockResolvedValue({ key: GEO_RETENTION_ENABLED_KEY, value: 'true' })
    mocks.queryRaw.mockResolvedValueOnce([{ id: 't1' }, { id: 't2' }])

    expect(await applyGeoRetention(new Date(), { pauseMs: 0 })).toEqual({ enabled: true, purged: 2 })
    expect(mocks.executeRaw).toHaveBeenCalledTimes(1)
  })

  it('s’ouvre et se ferme par la même clé', async () => {
    await writeGeoRetentionEnabled(true)
    await writeGeoRetentionEnabled(false)

    expect(mocks.configUpsert.mock.calls.map(([args]) => args.update.value)).toEqual(['true', 'false'])
    expect(mocks.configUpsert.mock.calls[0][0].where).toEqual({ key: GEO_RETENTION_ENABLED_KEY })
  })
})

describe('retentionTargetOf', () => {
  const threshold = (purgeable: number, protectedMatches: number) => ({
    cutoff: '2026-09-27T00:00:00.000Z',
    targeted: purgeable + protectedMatches,
    protectedMatches,
    purgeable,
  })
  const counts = (byThreshold: GeoPurgeCounts['byThreshold']): GeoPurgeCounts => ({
    computedAt: '2026-10-27T05:01:46.854Z',
    durationMs: 106_347,
    totalRows: 37_743,
    totalWithGeo: 25_627,
    protectedMatches: 2_399,
    byThreshold,
  })

  it('matchs ordinaires au-delà de 60 jours + protégés au-delà de 90 (comptage du 2026-11-26 : 572 + 14)', () => {
    expect(retentionTargetOf(counts({ '60': threshold(572, 920), '90': threshold(0, 14) }))).toBe(586)
    expect(retentionTargetOf(counts({ '60': threshold(100, 40), '90': threshold(0, 12) }))).toBe(112)
  })

  it('lit le seuil de la durée en vigueur : le seuil de 30 jours ne la remplace pas', () => {
    expect(retentionTargetOf(counts({ '30': threshold(16_910, 2_557), '90': threshold(0, 14) }))).toBeNull()
  })

  it('null sans comptage publié : un volume inconnu n’est pas zéro', () => {
    expect(retentionTargetOf(null)).toBeNull()
    expect(retentionTargetOf(counts({ '60': threshold(10, 0) }))).toBeNull()
  })
})
