import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Les files des workers (resync, live-sync, agrégats) vivent dans `CronExecution` et cherchent leur prochaine tâche par
 * `action` + `status = 'queued'`, triée par `startedAt`, sans `clanId`. Sans l'index `(action, status, startedAt)`,
 * chaque interrogation relit toute la table et la trie : 2,1 s pour une file vide, toutes les 2 à 3 s, mesuré en
 * production le 2026-11-26 (docs/ops/database-performance.md §3.5). Ce contrôle empêche l'index de disparaître sans
 * bruit, et la requête de prise de tâche de s'en écarter.
 */
const ROOT = path.resolve(__dirname, '..', '..', '..')
const INDEX_NAME = 'CronExecution_action_status_startedAt_idx'

function modelBlock(schema: string, model: string): string {
  const match = schema.match(new RegExp(`^model ${model} \\{[\\s\\S]*?^\\}`, 'm'))
  if (!match) throw new Error(`modèle ${model} introuvable dans schema.prisma`)
  return match[0]
}

describe('index des files de CronExecution', () => {
  it('le schéma déclare l’index (action, status, startedAt)', () => {
    const schema = readFileSync(path.join(ROOT, 'prisma', 'schema.prisma'), 'utf8')
    expect(modelBlock(schema, 'CronExecution')).toMatch(/@@index\(\[action, status, startedAt\]\)/)
  })

  it('une migration le crée en ligne, sans reconstruire la table, avec une attente de verrou bornée', () => {
    const migrationsDir = path.join(ROOT, 'prisma', 'migrations')
    const creating = readdirSync(migrationsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => readFileSync(path.join(migrationsDir, entry.name, 'migration.sql'), 'utf8'))
      .filter((sql) => sql.includes(INDEX_NAME))

    expect(creating).toHaveLength(1)
    const sql = creating[0]
    expect(sql).toMatch(/ADD INDEX `CronExecution_action_status_startedAt_idx`\(`action`, `status`, `startedAt`\)/)
    expect(sql).toMatch(/ALGORITHM=INPLACE, LOCK=NONE/)
    expect(sql).toMatch(/SET SESSION lock_wait_timeout = \d+;/)
  })

  it.each([
    'src/lib/pubg-telemetry/resync-queue.ts',
    'src/lib/pubg-telemetry/live-sync-queue.ts',
    'src/lib/pubg-telemetry/aggregate-recalc-queue.ts',
  ])('%s prend sa prochaine tâche par action + status, triée par startedAt', (file) => {
    const source = readFileSync(path.join(ROOT, file), 'utf8')
    const claim = source.match(/const nextJob = await prisma\.cronExecution\.findFirst\(\{[\s\S]*?\n {2}\}\)/)
    expect(claim, 'requête de prise de tâche introuvable').not.toBeNull()
    expect(claim![0]).toMatch(/where:\s*\{\s*action:\s*\w+,\s*status:\s*'queued',?\s*\}/)
    expect(claim![0]).toMatch(/orderBy:\s*\{\s*startedAt:\s*'asc',?\s*\}/)
  })
})
