import type { PrismaClient } from '@prisma/client'
import { describe, expect, it, vi } from 'vitest'

import {
  buildPositionMetricCellRows,
  knocksTakenByMember,
  parseStoredPositionSnapshot,
  persistPositionMetricCellsForMatch,
} from '@/lib/position-metric-cells'
import type { ParsedTelemetrySnapshot } from '@/lib/pubg-telemetry/parser'

function emptySnapshot(): ParsedTelemetrySnapshot {
  return {
    summary: {
      totalEvents: 0,
      killEvents: 0,
      reviveEvents: 0,
      damageEvents: 0,
      knockoutEvents: 0,
      itemUseEvents: 0,
      vehicleEvents: 0,
      positionEvents: 0,
      phaseChangeEvents: 0,
      blueZoneEvents: 0,
      distinctEventTypes: 0,
    },
    weaponStats: [],
    memberStats: [],
    positionSamples: [],
    trajectorySegments: [],
    deathSamples: [],
    landingSamples: [],
    phaseSnapshots: [],
    killSamples: [],
    shotSamples: [],
    damageSamples: [],
    knockoutSamples: [],
    reviveSamples: [],
    vehicleSamples: [],
  }
}

const match = {
  id: 'match-1',
  mapName: 'Baltic_Main',
  createdAt: new Date('2026-08-01T12:00:00.000Z'),
  members: [{
    memberId: 42,
    member: { clanId: 1, pubgAccountId: 'account-42', pubgPlayerName: 'Kraken' },
  }],
}

describe('position metric cells', () => {
  it('resolves members, projects coordinates and aggregates identical cells', () => {
    const snapshot = emptySnapshot()
    snapshot.positionSamples = [
      { memberKey: 'ACCOUNT-42', phase: 1, timestampSeconds: 1, x: 1000, y: 1000, inVehicle: false },
      { memberKey: 'kraken', phase: 1, timestampSeconds: 2, x: 1100, y: 1100, inVehicle: false },
      { memberKey: 'outsider', phase: 1, timestampSeconds: 3, x: 1000, y: 1000, inVehicle: false },
    ]

    expect(buildPositionMetricCellRows(match, snapshot)).toEqual([{
      squadMatchId: 'match-1',
      clanId: 1,
      memberId: 42,
      mapName: 'Baltic_Main',
      phase: 1,
      metric: 'position',
      xIndex: 0,
      yIndex: 0,
      eventCount: 2,
      matchDate: match.createdAt,
    }])
  })

  it('uses trajectory midpoints and separates role metrics', () => {
    const snapshot = emptySnapshot()
    snapshot.trajectorySegments = [{
      memberKey: 'kraken',
      phase: 2,
      timestampStart: 1,
      timestampEnd: 2,
      fromX: 0,
      fromY: 0,
      toX: 819200,
      toY: 819200,
    }]
    snapshot.knockoutSamples = [
      { memberKey: 'kraken', role: 'knocker', phase: 2, timestampSeconds: 1, x: 1000, y: 1000 },
      { memberKey: 'kraken', role: 'victim', phase: 2, timestampSeconds: 2, x: 1000, y: 1000 },
    ]
    snapshot.reviveSamples = [
      { memberKey: 'kraken', role: 'reviver', phase: 2, timestampSeconds: 3, x: 1000, y: 1000 },
      { memberKey: 'kraken', role: 'revived', phase: 2, timestampSeconds: 4, x: 1000, y: 1000 },
    ]

    const rows = buildPositionMetricCellRows(match, snapshot)
    expect(rows.find((row) => row.metric === 'rotation')).toMatchObject({ xIndex: 20, yIndex: 20 })
    expect(rows.map((row) => row.metric)).toEqual([
      'knockout_dealt',
      'knockout_taken',
      'revive_given',
      'revive_received',
      'rotation',
    ])
  })

  it('covers every metric and preserves shot and damage weights', () => {
    const snapshot = emptySnapshot()
    const point = { memberKey: 'kraken', phase: 3, x: 1000, y: 1000 }
    snapshot.positionSamples = [{ ...point, timestampSeconds: 1, inVehicle: false }]
    snapshot.trajectorySegments = [{ ...point, timestampStart: 1, timestampEnd: 2, fromX: 900, fromY: 900, toX: 1100, toY: 1100 }]
    snapshot.deathSamples = [{ ...point, timestampSeconds: 2, inVehicle: false }]
    snapshot.killSamples = [{ ...point, timestampSeconds: 3 }]
    snapshot.shotSamples = [{ ...point, weaponName: 'M416', count: 7 }]
    snapshot.damageSamples = [
      { ...point, role: 'attacker', weaponName: 'M416', count: 13 },
      { ...point, role: 'victim', weaponName: 'AKM', count: 5 },
    ]
    snapshot.knockoutSamples = [{ ...point, role: 'knocker', timestampSeconds: 4 }]
    snapshot.knockoutSamples.push({ ...point, role: 'victim', timestampSeconds: 5 })
    snapshot.reviveSamples = [
      { ...point, role: 'reviver', timestampSeconds: 6 },
      { ...point, role: 'revived', timestampSeconds: 7 },
    ]
    snapshot.vehicleSamples = [{ ...point, action: 'ride', vehicleType: 'Dacia', timestampSeconds: 8 }]

    const rows = buildPositionMetricCellRows(match, snapshot)
    expect(new Set(rows.map((row) => row.metric))).toEqual(new Set([
      'position', 'rotation', 'death', 'kill', 'shot', 'damage_dealt', 'damage_taken',
      'knockout_dealt', 'knockout_taken', 'revive_given', 'revive_received', 'vehicle_ride',
    ]))
    expect(rows.find((row) => row.metric === 'shot')?.eventCount).toBe(7)
    expect(rows.find((row) => row.metric === 'damage_dealt')?.eventCount).toBe(13)
    expect(rows.find((row) => row.metric === 'damage_taken')?.eventCount).toBe(5)
  })

  it('keeps ground and water vehicles but drops the plane, gliders, the pickup balloon and mortars', () => {
    const snapshot = emptySnapshot()
    const point = { memberKey: 'kraken', phase: 0, timestampSeconds: 1, x: 1000, y: 1000 }
    snapshot.vehicleSamples = [
      { ...point, action: 'ride', vehicleType: 'TransportAircraft' },
      { ...point, action: 'leave', vehicleType: 'TransportAircraft' },
      { ...point, action: 'ride', vehicleType: 'FlyingVehicle' },
      { ...point, action: 'ride', vehicleType: 'EmergencyPickup' },
      { ...point, action: 'ride', vehicleType: 'Mortar' },
      { ...point, action: 'ride', vehicleType: 'WheeledVehicle' },
      { ...point, action: 'leave', vehicleType: 'WheeledVehicle' },
      { ...point, action: 'ride', vehicleType: 'FloatingVehicle' },
      { ...point, action: 'leave', vehicleType: 'FloatingVehicle' },
    ]

    const rows = buildPositionMetricCellRows(match, snapshot)
    expect(rows.map((row) => [row.metric, row.eventCount])).toEqual([['vehicle_leave', 2], ['vehicle_ride', 2]])
  })

  it('counts vehicles, not passengers', () => {
    const squad = {
      ...match,
      members: [
        ...match.members,
        { memberId: 43, member: { clanId: 1, pubgAccountId: 'account-43', pubgPlayerName: 'Moussaillon' } },
      ],
    }
    const snapshot = emptySnapshot()
    const point = { phase: 2, timestampSeconds: 1, y: 1000, vehicleType: 'WheeledVehicle' }
    snapshot.vehicleSamples = [
      { ...point, memberKey: 'kraken', action: 'ride', x: 1000, teammateAboard: false },
      { ...point, memberKey: 'account-43', action: 'ride', x: 1000, teammateAboard: true },
      { ...point, memberKey: 'account-43', action: 'leave', x: 1000, teammateAboard: true },
      { ...point, memberKey: 'kraken', action: 'leave', x: 1000, teammateAboard: false },
    ]

    expect(buildPositionMetricCellRows(squad, snapshot).map((row) => [row.memberId, row.metric, row.eventCount])).toEqual([
      [42, 'vehicle_leave', 1],
      [42, 'vehicle_ride', 1],
    ])
  })

  it('accepts stored JSON arrays and serialized historical values', () => {
    const snapshot = parseStoredPositionSnapshot({
      positionSamples: JSON.stringify([
        { memberKey: 'kraken', phase: 1, timestampSeconds: 1, x: 1000, y: 1000, inVehicle: false },
      ]),
      trajectorySegments: [],
      deathSamples: null,
      killSamples: [],
      shotSamples: 'invalid-json',
      damageSamples: [],
      knockoutSamples: [],
      reviveSamples: [],
      vehicleSamples: [],
    })

    expect(snapshot.positionSamples).toHaveLength(1)
    expect(snapshot.deathSamples).toEqual([])
    expect(snapshot.shotSamples).toEqual([])
  })
})

describe('mises à terre subies (indice Équipe de la Ligue)', () => {
  const squad = {
    ...match,
    members: [
      { memberId: 42, member: { clanId: 1, pubgAccountId: 'account-42', pubgPlayerName: 'Kraken' } },
      { memberId: 43, member: { clanId: 1, pubgAccountId: 'account-43', pubgPlayerName: 'Menez' } },
      { memberId: 44, member: { clanId: 1, pubgAccountId: 'account-44', pubgPlayerName: 'Absent' } },
    ],
  }
  const played = () => {
    const snapshot = emptySnapshot()
    const at = (memberKey: string) => ({ memberKey, phase: 1, timestampSeconds: 1, x: 1000, y: 1000, inVehicle: false })
    snapshot.positionSamples = [at('account-42'), at('account-43')]
    const knock = (memberKey: string, role: 'knocker' | 'victim') => ({ memberKey, phase: 2, timestampSeconds: 60, x: 2000, y: 2000, role })
    snapshot.knockoutSamples = [knock('account-42', 'victim'), knock('account-42', 'victim'), knock('account-43', 'knocker')] as ParsedTelemetrySnapshot['knockoutSamples']
    return snapshot
  }
  /** Client Prisma simulé : la lecture de la partie et les écritures de la transaction, gardées pour vérification. */
  const client = () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 })
    const transaction = { positionMetricCell: { deleteMany: vi.fn(), createMany: vi.fn() }, squadMember: { updateMany } }
    const mock = { squadMatch: { findUnique: vi.fn().mockResolvedValue(squad) }, $transaction: (run: (tx: unknown) => Promise<unknown>) => run(transaction) }
    return { mock: mock as unknown as PrismaClient, updateMany }
  }

  it('compte les chutes de chaque joueur vu ; zéro s’il n’est jamais tombé, rien s’il est absent de la télémétrie', () => {
    expect([...knocksTakenByMember(buildPositionMetricCellRows(squad, played()))]).toEqual([[42, 2], [43, 0]])
  })

  it('écrit une fois par valeur, jamais pour un joueur absent', async () => {
    const { mock, updateMany } = client()
    await persistPositionMetricCellsForMatch('match-1', played(), mock)
    expect(updateMany.mock.calls.map(([call]) => call)).toEqual([
      { where: { squadMatchId: 'match-1', memberId: { in: [42] } }, data: { knocksTaken: 2 } },
      { where: { squadMatchId: 'match-1', memberId: { in: [43] } }, data: { knocksTaken: 0 } },
    ])
  })

  it('vieil instantané sans mises à terre gardées, ou partie vide : n’écrit rien', async () => {
    const old = client()
    await persistPositionMetricCellsForMatch('match-1', played(), old.mock, false)
    expect(old.updateMany).not.toHaveBeenCalled()
    const empty = client()
    await persistPositionMetricCellsForMatch('match-1', emptySnapshot(), empty.mock)
    expect(empty.updateMany).not.toHaveBeenCalled()
  })
})
