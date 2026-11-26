import type { ApiMock } from './api'

/**
 * Base de données (/settings/database, SuperUser) — réponses figées. Le comptage de purge reprend celui de la production
 * du 2026-11-26 : conservation à 60 jours, première nuit = 572 matchs ordinaires au-delà de 60 jours + 14 protégés
 * au-delà de 90 (la purge manuelle du 25/11 à 60 jours avait vidé le reste). La conservation automatique est fermée par
 * défaut ; les envois de la page sont rendus pour être vérifiés.
 */
const PURGE_COUNTS = {
  computedAt: '2026-11-26T05:02:24.977Z',
  durationMs: 144_488,
  totalRows: 56_053,
  totalWithGeo: 36_937,
  protectedMatches: 4_026,
  byThreshold: {
    '7': { cutoff: '2026-11-19T00:00:00.000Z', targeted: 33_425, protectedMatches: 3_670, purgeable: 29_755 },
    '14': { cutoff: '2026-11-12T00:00:00.000Z', targeted: 29_406, protectedMatches: 3_340, purgeable: 26_066 },
    '30': { cutoff: '2026-10-27T00:00:00.000Z', targeted: 19_467, protectedMatches: 2_557, purgeable: 16_910 },
    '60': { cutoff: '2026-09-27T00:00:00.000Z', targeted: 1_492, protectedMatches: 920, purgeable: 572 },
    '90': { cutoff: '2026-08-28T00:00:00.000Z', targeted: 14, protectedMatches: 14, purgeable: 0 },
    all: { cutoff: null, targeted: 36_937, protectedMatches: 4_026, purgeable: 32_911 },
  },
}

const TELEMETRY_TABLE = {
  tableName: 'SquadMatchTelemetry',
  rowCount: 37_743,
  dataSizeMb: 7_100,
  indexSizeMb: 12,
  totalSizeMb: 7_112,
  dataFreeMb: 4_500,
}

export function mockDatabaseSettings(api: ApiMock, options: { retentionEnabled?: boolean } = {}) {
  const posts: unknown[] = []
  let retentionEnabled = options.retentionEnabled ?? false
  api
    .on('GET', '/api/superuser/database', {
      body: {
        globalStats: { totalDataMb: 7_400, totalIndexMb: 900, totalSizeMb: 8_300, totalFreeMb: 4_600 },
        tables: [TELEMETRY_TABLE, { tableName: 'SquadMatch', rowCount: 52_000, dataSizeMb: 300, indexSizeMb: 120, totalSizeMb: 420, dataFreeMb: 4 }],
      },
    })
    .on('GET', '/api/superuser/database/optimize', {
      body: {
        assessment: {
          table: 'SquadMatchTelemetry',
          sizes: TELEMETRY_TABLE,
          disk: { measured: false, path: null, freeMb: null, totalMb: null, reason: 'mesure du disque indisponible' },
          requiredMb: 7_200,
          verdict: 'blocked_unknown_disk',
          reason: 'Espace disque inconnu : le compactage reste bloqué.',
        },
        run: null,
      },
    })
    .on('GET', '/api/superuser/database/purge-telemetry', () => ({
      body: {
        counts: PURGE_COUNTS,
        run: null,
        recounting: false,
        totalRows: PURGE_COUNTS.totalRows,
        retention: { enabled: retentionEnabled, nextTarget: 586 },
      },
    }))
    .on('POST', '/api/superuser/database/purge-telemetry', (_url, request) => {
      const body = request.postDataJSON() as { action?: string; enabled?: boolean }
      posts.push(body)
      if (body.action === 'retention') retentionEnabled = body.enabled === true
      return { body: { ok: true, retentionEnabled } }
    })
  return posts
}
