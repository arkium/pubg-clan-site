import { botRuleActive, leagueMatchTypeOption, teamFactor, type LeagueMatchType, type LeagueSettings } from '@/lib/clan-league'
import type { ClanLeaguePayload } from '@/lib/clan-league-service'
import { PERIOD_WHEN_LABELS } from '@/lib/period'

/**
 * Ligue des clans — bloc « En bref » rendu côté serveur (docs/TODO/geo-seo-propositions.md, lot 2) : le podium, le
 * nombre de clans classés et la formule du Power score en phrases, avec les réglages en vigueur. C'est le texte que
 * lisent les robots qui n'exécutent pas le JavaScript ; le classement interactif reste chargé par l'API. Pur.
 */

export type LeaguePodiumLine = { rank: number; clanId: number; label: string; powerScore: string; matches: number }

/** Les étapes du Power score : mêmes titres côté serveur (`LeagueFormula`) et côté client (`PowerScoreExplanation`). */
export const LEAGUE_FORMULA_NAMES = {
  raw: 'Score brut',
  bots: 'Parties pleines de bots',
  volume: 'Pondération par le volume',
  team: 'Esprit d’équipe',
  qualification: 'Qualification',
} as const

export type LeagueFormulaId = keyof typeof LEAGUE_FORMULA_NAMES
export type LeagueFormulaHeading = { id: LeagueFormulaId; title: string; wide: boolean }
export type LeagueFormulaStep = LeagueFormulaHeading & { paragraphs: string[] }

/**
 * Étapes en vigueur, numérotées dans l'ordre du calcul. Bots : Normal seulement, et si un palier compte moins de 100 % ;
 * équipe : si la catégorie est ouverte. `wide` : le score brut, et la dernière carte quand leur nombre est impair.
 */
export function leagueFormulaHeadings(settings: LeagueSettings, matchType: LeagueMatchType): LeagueFormulaHeading[] {
  const ids: LeagueFormulaId[] = ['raw']
  if (matchType === 'official' && botRuleActive(settings)) ids.push('bots')
  ids.push('volume')
  if (settings.teamEnabled) ids.push('team')
  ids.push('qualification')
  return ids.map((id, index) => ({
    id,
    title: `${index + 1}. ${LEAGUE_FORMULA_NAMES[id]}`,
    wide: id === 'raw' || (index === ids.length - 1 && ids.length % 2 === 0),
  }))
}

export type LeagueFindings = {
  title: string
  scope: string
  podium: LeaguePodiumLine[]
  summary: string
  formula: LeagueFormulaStep[]
}

const integer = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 })
const oneDecimal = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
const longDate = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Paris' })

const twoDecimals = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** Ce que la règle des bots change, en phrases (page Ligue, méthodologie). */
export function botRuleParagraphs(settings: LeagueSettings): string[] {
  return [
    `Une partie remplie de bots est plus facile à gagner, donc elle compte moins : ${settings.botLowPercent} % à partir de ${settings.botLowMin} bots, ` +
      `${settings.botHighPercent} % à partir de ${settings.botHighMin}. Les autres parties comptent en entier, comme celles dont on ne connaît pas le nombre de bots.`,
    'Seul le score change : les dégâts, kills, Top 1 et win rate affichés restent les mêmes. Cela concerne les parties normales ; il n’y a pas de bots en Ranked.',
  ]
}

/** Ce que mesure la note d'équipe et ce qu'elle change, en phrases (page Ligue, méthodologie). */
export function teamRuleParagraphs(settings: LeagueSettings): string[] {
  const total = settings.teamSeatsWeight + settings.teamReviveWeight + settings.teamAssistWeight
  const share = (weight: number) => `${integer.format(total > 0 ? (weight / total) * 100 : 0)} %`
  const measures = [
    { weight: settings.teamSeatsWeight, text: `les places de l’équipe tenues par le clan (${share(settings.teamSeatsWeight)})` },
    { weight: settings.teamReviveWeight, text: `les réanimations pour chaque mise à terre (${share(settings.teamReviveWeight)})` },
    { weight: settings.teamAssistWeight, text: `les assistances pour chaque kill (${share(settings.teamAssistWeight)})` },
  ].filter((measure) => measure.weight > 0)
  const effect =
    settings.teamAmplitude > 0
      ? `Le score est multiplié par ${twoDecimals.format(teamFactor(0, settings))} (note 0) à ${twoDecimals.format(teamFactor(100, settings))} (note 100). À 50, il ne change pas.`
      : 'Cette note a son classement, elle ne change pas le Power score.'
  return [
    'Chaque clan reçoit une note d’équipe de 0 à 100. 50, c’est la moyenne des clans classés.',
    `Ce qui compte : ${measures.map((measure) => measure.text).join(', ')}.`,
    '2 joueurs du clan en duo, c’est une équipe complète ; 3 en squad, trois places sur quatre. Avec peu de parties, la note reste proche de 50.',
    effect,
  ]
}

const placeLabel = (rank: number) => (rank === 1 ? '1re' : `${rank}e`)
const plural = (count: number, singular: string, pluralForm = `${singular}s`) => `${integer.format(count)} ${count > 1 ? pluralForm : singular}`

export function leagueFindings(payload: ClanLeaguePayload, now: Date): LeagueFindings {
  const type = leagueMatchTypeOption(payload.matchType)
  const when = PERIOD_WHEN_LABELS[payload.period]
  const { minMatches, settings } = payload.scoring
  const ranked = payload.standings.length

  const summary =
    ranked === 0
      ? `Aucun clan n’a encore joué ${minMatches} parties ${when} : le classement commence à ${minMatches} parties.`
      : `${plural(ranked, 'clan classé', 'clans classés')}, ${integer.format(payload.qualifying.length)} en qualification ` +
        `(moins de ${minMatches} parties) et ${integer.format(payload.withoutMatch.length)} sans partie ${type.noun} ${when}.`

  const scale = settings.placementPoints.map((points, index) => `${placeLabel(index + 1)} place ${integer.format(points)}`).join(', ')
  const damage = settings.damageWeight !== 1 ? `dégâts × ${oneDecimal.format(settings.damageWeight)}` : 'dégâts'

  const paragraphs: Record<LeagueFormulaId, string[]> = {
    raw: [
      `Score brut d’un clan, en moyenne par partie et pour ses seuls membres actifs : points de placement × ` +
        `${integer.format(settings.placementWeight)} + ${damage} + kills × ${integer.format(settings.killWeight)} + knocks × ` +
        `${integer.format(settings.knockWeight)}.`,
      `Points de placement : ${scale} ; au-delà de la ${placeLabel(settings.placementPoints.length)} place, 0.`,
    ],
    bots: botRuleParagraphs(settings),
    volume: [
      `${plural(settings.priorMatches, 'partie fictive', 'parties fictives')} au niveau moyen de la ligue s’ajoutent à celles du ` +
        `clan. Avec peu de parties, le Power score reste proche de la moyenne ; plus un clan joue, plus son niveau pèse.`,
    ],
    team: teamRuleParagraphs(settings),
    qualification: [`Un clan est classé à partir de ${minMatches} parties sur la période ; en dessous, il est « en qualification ».`],
  }

  return {
    title: `En bref : la Ligue des clans ${when}`,
    scope: `${type.hint.charAt(0).toUpperCase()}${type.hint.slice(1)} · chiffres du ${longDate.format(now)}`,
    podium: payload.standings.slice(0, 3).map((entry) => ({
      rank: entry.rank,
      clanId: entry.clanId,
      label: `${entry.name} [${entry.tag}]`,
      powerScore: integer.format(Math.round(entry.powerScore)),
      matches: entry.matches,
    })),
    summary,
    formula: leagueFormulaHeadings(settings, payload.matchType).map((heading) => ({ ...heading, paragraphs: paragraphs[heading.id] })),
  }
}
