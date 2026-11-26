import { beforeEach, describe, expect, it, vi } from 'vitest'

// Vitest ne collecte que `src/lib/**` (voir vitest.config.ts) : comme les autres
// `*-route-contracts.test.ts`, ce fichier vit dans src/lib et importe le handler depuis src/app.
//
// Contrats verrouillés ici :
//  - la route ne compte JAMAIS pendant la requête (le scan coûte ~247 s et dépassait le
//    proxy_read_timeout de Nginx, ce qui faisait afficher « Aucun match ne correspond au filtre »
//    alors que des milliers de matchs attendaient) ;
//  - sans comptage publié, démarrer une purge est refusé plutôt que lancé à l'aveugle ;
//  - la purge démarre côté serveur et la réponse ne l'attend pas ;
//  - l'interrupteur de la conservation automatique (fermé par défaut) ne s'ouvre que sur un booléen, et sa bascule
//    entre au journal des actions d'administration ;
//  - jamais deux parcours à la fois (2026-11-26) : le bouton « Recompter » s'efface devant le bail d'un comptage en
//    cours (cron, fin de purge) et devant une purge manuelle, et la page affiche aussi le comptage du cron.
// Voir docs/TODO/todo.md, Administration, Lot 2, et docs/ops/database-performance.md §4.4.

const mocks = vi.hoisted(() => ({
  getSessionFromRequest: vi.fn(),
  queryRaw: vi.fn(),
  adminActionLogCreate: vi.fn(),
  isGeoCountRunning: vi.fn(),
  isGeoPurgeRunning: vi.fn(),
  readGeoPurgeCounts: vi.fn(),
  readGeoPurgeRunForDisplay: vi.fn(),
  readGeoRetentionEnabled: vi.fn(),
  refreshGeoPurgeCounts: vi.fn(),
  requestGeoPurgeCancel: vi.fn(),
  startGeoPurgeRun: vi.fn(),
  writeGeoRetentionEnabled: vi.fn(),
}))

vi.mock('@/lib/auth-session', () => ({
  getSessionFromRequest: mocks.getSessionFromRequest,
}))

vi.mock('@/lib/prisma', () => ({
  prisma: { $queryRaw: mocks.queryRaw, adminActionLog: { create: mocks.adminActionLogCreate } },
}))

vi.mock('@/lib/telemetry-geo-purge', async () => {
  const actual = await vi.importActual<typeof import('@/lib/telemetry-geo-purge')>(
    '@/lib/telemetry-geo-purge'
  )
  return {
    parseSelection: actual.parseSelection,
    retentionTargetOf: actual.retentionTargetOf,
    isGeoCountRunning: mocks.isGeoCountRunning,
    isGeoPurgeRunning: mocks.isGeoPurgeRunning,
    readGeoPurgeCounts: mocks.readGeoPurgeCounts,
    readGeoPurgeRunForDisplay: mocks.readGeoPurgeRunForDisplay,
    readGeoRetentionEnabled: mocks.readGeoRetentionEnabled,
    refreshGeoPurgeCounts: mocks.refreshGeoPurgeCounts,
    requestGeoPurgeCancel: mocks.requestGeoPurgeCancel,
    startGeoPurgeRun: mocks.startGeoPurgeRun,
    writeGeoRetentionEnabled: mocks.writeGeoRetentionEnabled,
  }
})

type Route = typeof import('@/app/api/superuser/database/purge-telemetry/route')

/** Le drapeau « recomptage en cours » vit au niveau du module : chaque test repart d'un module neuf. */
async function freshRoute(): Promise<Route> {
  vi.resetModules()
  return import('@/app/api/superuser/database/purge-telemetry/route')
}

const getRequest = () => new Request('http://localhost:3000/api/superuser/database/purge-telemetry')

const postRequest = (body: unknown) =>
  new Request('http://localhost:3000/api/superuser/database/purge-telemetry', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

const counts = (purgeable: number, protectedMatches = 211) => ({
  computedAt: '2026-09-23T06:00:00.000Z',
  durationMs: 247_000,
  totalRows: 18030,
  totalWithGeo: 8786,
  protectedMatches,
  byThreshold: {
    '14': { cutoff: '2026-09-09T00:00:00.000Z', targeted: purgeable + protectedMatches, protectedMatches, purgeable },
    '30': { cutoff: '2026-09-27T00:00:00.000Z', targeted: 900, protectedMatches: 120, purgeable: 780 },
    '60': { cutoff: '2026-08-28T00:00:00.000Z', targeted: 300, protectedMatches: 40, purgeable: 260 },
    '90': { cutoff: '2026-07-29T00:00:00.000Z', targeted: 9, protectedMatches: 9, purgeable: 0 },
  },
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getSessionFromRequest.mockResolvedValue({ userId: 7, activeMemberId: null, isSuperUser: true })
  mocks.queryRaw.mockResolvedValue([{ total: BigInt(18030) }])
  mocks.adminActionLogCreate.mockResolvedValue({})
  mocks.isGeoCountRunning.mockResolvedValue(false)
  mocks.isGeoPurgeRunning.mockResolvedValue(false)
  mocks.readGeoPurgeCounts.mockResolvedValue(null)
  mocks.readGeoPurgeRunForDisplay.mockResolvedValue(null)
  mocks.readGeoRetentionEnabled.mockResolvedValue(false)
  mocks.refreshGeoPurgeCounts.mockResolvedValue({ status: 'done', counts: counts(2932) })
  mocks.requestGeoPurgeCancel.mockResolvedValue(true)
  mocks.writeGeoRetentionEnabled.mockResolvedValue(undefined)
})

describe('GET /api/superuser/database/purge-telemetry', () => {
  it('sert le comptage publié sans jamais recompter pendant la requête', async () => {
    mocks.readGeoPurgeCounts.mockResolvedValue(counts(2932))

    const { GET } = await freshRoute()
    const body = await (await GET(getRequest() as never)).json()

    expect(body.counts.byThreshold['14'].purgeable).toBe(2932)
    expect(body.counts.byThreshold['14'].protectedMatches).toBe(211)
    expect(mocks.refreshGeoPurgeCounts).not.toHaveBeenCalled()
  })

  it('rend counts à null quand aucun comptage n’a encore été publié — et surtout pas 0', async () => {
    const { GET } = await freshRoute()
    const body = await (await GET(getRequest() as never)).json()

    expect(body.counts).toBeNull()
    expect(body.run).toBeNull()
  })

  it('expose la purge en cours pour que la page puisse la suivre après un retour', async () => {
    mocks.readGeoPurgeRunForDisplay.mockResolvedValue({
      status: 'running',
      olderThanDays: 14,
      cutoff: '2026-09-09T00:00:00.000Z',
      target: 2932,
      purged: 750,
      startedAt: '2026-09-23T10:00:00.000Z',
      updatedAt: '2026-09-23T10:02:00.000Z',
    })

    const { GET } = await freshRoute()
    const body = await (await GET(getRequest() as never)).json()

    expect(body.run).toMatchObject({ status: 'running', purged: 750, target: 2932 })
  })

  it('refuse un appelant qui n’est pas SuperUser', async () => {
    mocks.getSessionFromRequest.mockResolvedValue({ isSuperUser: false })
    const { GET } = await freshRoute()
    expect((await GET(getRequest() as never)).status).toBe(403)
  })

  it('expose l’interrupteur de conservation et le volume de sa prochaine nuit (60 jours + protégés au-delà de 90)', async () => {
    mocks.readGeoPurgeCounts.mockResolvedValue(counts(2932))

    const { GET } = await freshRoute()
    const body = await (await GET(getRequest() as never)).json()

    // Le seuil de 60 jours (260), pas celui de 30 (780) : la durée en vigueur depuis le 2026-11-26.
    expect(body.retention).toEqual({ enabled: false, nextTarget: 260 + 9 })
  })

  it('affiche « comptage en cours » aussi quand c’est le cron (ou une fin de purge) qui compte', async () => {
    const { GET } = await freshRoute()
    expect((await (await GET(getRequest() as never)).json()).recounting).toBe(false)

    mocks.isGeoCountRunning.mockResolvedValue(true)
    expect((await (await GET(getRequest() as never)).json()).recounting).toBe(true)
  })

  it('volume de la prochaine nuit inconnu sans comptage publié, jamais 0', async () => {
    mocks.readGeoRetentionEnabled.mockResolvedValue(true)

    const { GET } = await freshRoute()
    const body = await (await GET(getRequest() as never)).json()

    expect(body.retention).toEqual({ enabled: true, nextTarget: null })
  })
})

describe('POST /api/superuser/database/purge-telemetry', () => {
  it('démarre la purge côté serveur avec le volume publié comme cible', async () => {
    mocks.readGeoPurgeCounts.mockResolvedValue(counts(2932))
    mocks.startGeoPurgeRun.mockResolvedValue({ started: true, state: { status: 'running', purged: 0 } })

    const { POST } = await freshRoute()
    const res = await POST(postRequest({ action: 'start', olderThanDays: '14' }) as never)
    const body = await res.json()

    expect(body).toMatchObject({ ok: true, started: true })
    expect(mocks.startGeoPurgeRun).toHaveBeenCalledWith(14, 2932)
  })

  it('refuse de purger tant qu’aucun comptage n’est disponible', async () => {
    const { POST } = await freshRoute()
    const res = await POST(postRequest({ action: 'start', olderThanDays: '14' }) as never)

    expect(res.status).toBe(409)
    expect(mocks.startGeoPurgeRun).not.toHaveBeenCalled()
  })

  it('ne démarre rien quand le seuil ne cible aucun match', async () => {
    mocks.readGeoPurgeCounts.mockResolvedValue(counts(0))

    const { POST } = await freshRoute()
    const body = await (await POST(postRequest({ action: 'start', olderThanDays: '14' }) as never)).json()

    expect(body).toMatchObject({ started: false, reason: 'nothing_to_purge' })
    expect(mocks.startGeoPurgeRun).not.toHaveBeenCalled()
  })

  it('refuse une seconde purge concurrente', async () => {
    mocks.readGeoPurgeCounts.mockResolvedValue(counts(2932))
    mocks.startGeoPurgeRun.mockResolvedValue({
      started: false,
      reason: 'already_running',
      state: { status: 'running', purged: 10 },
    })

    const { POST } = await freshRoute()
    const res = await POST(postRequest({ action: 'start', olderThanDays: '14' }) as never)

    expect(res.status).toBe(409)
  })

  it('transmet la demande d’interruption', async () => {
    const { POST } = await freshRoute()
    const body = await (await POST(postRequest({ action: 'cancel' }) as never)).json()

    expect(body).toMatchObject({ ok: true, cancelled: true })
    expect(mocks.requestGeoPurgeCancel).toHaveBeenCalled()
  })

  it('lance le recomptage sans attendre ses ~247 s', async () => {
    let resolveCount: (value: unknown) => void = () => {}
    mocks.refreshGeoPurgeCounts.mockReturnValue(new Promise((resolve) => {
      resolveCount = resolve
    }))

    const { POST } = await freshRoute()
    const body = await (await POST(postRequest({ action: 'recount' }) as never)).json()

    expect(body).toMatchObject({ ok: true, started: true })
    expect(mocks.refreshGeoPurgeCounts).toHaveBeenCalledWith('manual')
    resolveCount({ status: 'done', counts: counts(2932) })
  })

  it('ne relance pas de comptage quand un autre tient le bail (cron de 06:00, fin de purge)', async () => {
    mocks.isGeoCountRunning.mockResolvedValue(true)

    const { POST } = await freshRoute()
    const body = await (await POST(postRequest({ action: 'recount' }) as never)).json()

    expect(body).toEqual({ ok: true, alreadyRunning: true })
    expect(mocks.refreshGeoPurgeCounts).not.toHaveBeenCalled()
  })

  it('refuse un recomptage pendant une purge manuelle : elle recompte à sa fin', async () => {
    mocks.isGeoPurgeRunning.mockResolvedValue(true)

    const { POST } = await freshRoute()
    const res = await POST(postRequest({ action: 'recount' }) as never)

    expect(res.status).toBe(409)
    expect((await res.json()).error).toMatch(/purge est en cours/)
    expect(mocks.refreshGeoPurgeCounts).not.toHaveBeenCalled()
  })

  it('ouvre et ferme la conservation automatique sans rien effacer sur le moment', async () => {
    const { POST } = await freshRoute()

    expect(await (await POST(postRequest({ action: 'retention', enabled: true }) as never)).json()).toEqual({
      ok: true,
      retentionEnabled: true,
    })
    expect(await (await POST(postRequest({ action: 'retention', enabled: false }) as never)).json()).toEqual({
      ok: true,
      retentionEnabled: false,
    })

    expect(mocks.writeGeoRetentionEnabled.mock.calls).toEqual([[true], [false]])
    expect(mocks.startGeoPurgeRun).not.toHaveBeenCalled()
  })

  it('refuse une valeur qui n’est pas un booléen : « "true" » n’ouvre rien', async () => {
    const { POST } = await freshRoute()

    for (const enabled of ['true', 1, null, undefined]) {
      const res = await POST(postRequest({ action: 'retention', enabled }) as never)
      expect(res.status).toBe(400)
    }
    expect(mocks.writeGeoRetentionEnabled).not.toHaveBeenCalled()
  })

  it('inscrit la bascule au journal des actions d’administration, avec son acteur et son état', async () => {
    const { POST } = await freshRoute()
    await POST(postRequest({ action: 'retention', enabled: true }) as never)

    expect(mocks.adminActionLogCreate).toHaveBeenCalledTimes(1)
    expect(mocks.adminActionLogCreate.mock.calls[0][0].data).toMatchObject({
      userId: 7,
      action: 'superuser/database/purge-telemetry',
      method: 'POST',
      status: 200,
      summary: { result: { ok: true, retentionEnabled: true } },
    })
  })
})
