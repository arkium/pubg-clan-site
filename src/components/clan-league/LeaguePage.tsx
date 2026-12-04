'use client'

import { ArrowDownUp, Trophy } from 'lucide-react'
import { Suspense, useMemo, useState } from 'react'

import { LeagueFeed, LeaguePodium, LeagueRanking, LeagueTitles, MatchTypeMenu, PowerScoreExplanation, type ClanAccess } from '@/components/clan-league/LeagueSections'
import CalculationHelp from '@/components/ui/CalculationHelp'
import { DockingToolbar } from '@/components/ui/DockingToolbar'
import MobileDropdownNav from '@/components/ui/MobileDropdownNav'
import PeriodFilter from '@/components/ui/PeriodFilter'
import { CardSkeleton } from '@/components/ui/skeletons/CardSkeleton'
import { useAuthSession } from '@/hooks/useAuthSession'
import { usePageData } from '@/hooks/usePageData'
import { usePagePeriod } from '@/hooks/usePagePeriod'
import { useSelectedClan } from '@/hooks/useSelectedClan'
import {
  leagueCriteria,
  leagueCriterion,
  leagueMatchTypeOption,
  rankByCriterion,
  type LeagueCriterion,
  type LeagueMatchType,
} from '@/lib/clan-league'
import { clanBackgroundImage } from '@/lib/clan-image'
import type { ClanLeaguePayload } from '@/lib/clan-league-service'
import { METHODOLOGY_PATH } from '@/lib/legal/legal-info'
import { PERIOD_OF_LABELS, PERIOD_WHEN_LABELS, STANDARD_PERIODS } from '@/lib/period'
import { elapsedLabel } from '@/lib/relative-time'

const pickLeague = (payload: unknown) => (payload as ClanLeaguePayload | null) ?? null

function LeagueContent({ findings, formula }: { findings?: React.ReactNode; formula?: React.ReactNode }) {
  // Période de la page : URL, puis mémoire de la visite, puis semaine (docs/TODO/sticky.md §4.E).
  const { period, setPeriod, ready } = usePagePeriod(STANDARD_PERIODS, 'week')
  const [matchType, setMatchType] = useState<LeagueMatchType>('official')
  const [chosenCriterion, setCriterion] = useState<LeagueCriterion>('power')
  const [blueOpen, setBlueOpen] = useState(false)
  const [now] = useState(() => new Date())
  const { authenticated, authDisabled, isSuperUser, members, activeMemberId } = useAuthSession()
  const { setClanId } = useSelectedClan()
  // « Mon clan » : celui du membre actif de la session (comme l'annuaire des clans) ; déconnecté, pas de pastille.
  const mineClanId = authenticated ? members.find((member) => member.memberId === activeMemberId)?.clanId ?? null : null

  // Ouverture d'un clan : même règle que l'annuaire des clans (SuperUser ou visiteur : tous ; membre : le sien).
  const access: ClanAccess = {
    canOpen: (clanId) => isSuperUser || authDisabled || clanId === mineClanId,
    onOpen: (clanId) => {
      setClanId(clanId, { force: true })
    },
  }

  const { data, loading, error } = usePageData(ready ? `/api/clans-leaderboard?period=${period}&matchType=${matchType}` : null, pickLeague)
  // « Équipe » n'existe que si la catégorie est ouverte (/settings/league) ; refermée, la page revient au Power score.
  const criteria = leagueCriteria(data?.scoring.settings)
  const criterion: LeagueCriterion = criteria.some((entry) => entry.key === chosenCriterion) ? chosenCriterion : 'power'
  const ranked = useMemo(() => (data ? rankByCriterion(data.standings, criterion) : []), [criterion, data])
  const mine = ranked.find((entry) => entry.clanId === mineClanId) ?? null
  const mineQualifying = data?.qualifying.find((clan) => clan.clanId === mineClanId) ?? null
  const mineIdle = data?.withoutMatch.find((clan) => clan.clanId === mineClanId) ?? null
  const type = leagueMatchTypeOption(matchType)

  const zoneEnd = data?.scoring.settings.zoneEnd ?? 8

  function goToMine() {
    if (!mineClanId) return
    if (mine && mine.position > zoneEnd) setBlueOpen(true)
    // Après l'ouverture éventuelle de la blue zone : la ligne existe alors dans la page.
    requestAnimationFrame(() => document.getElementById(`league-clan-${mineClanId}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
  }

  const mineLabel = mine ? `#${mine.position}` : mineQualifying ? `${mineQualifying.matches}/${mineQualifying.required}` : '—'
  const mineAria = mine
    ? `Mon clan : ${mine.position}e, aller à sa ligne`
    : mineQualifying
      ? `Mon clan : en qualification (${mineQualifying.matches} parties sur ${mineQualifying.required}), aller à sa ligne`
      : 'Mon clan : sans partie, aller à sa ligne'

  return (
    <>
      {/*
        Exception à sticky.md §2 (décision du 2026-09-27, maquette « Ligue clans ») : docké sur mobile, le bandeau garde,
        la période et le critère. Critère : liste déroulante « Classer par » (`MobileDropdownNav` compact, comme la page
        Joueurs) ; type de partie : le même menu à toutes les largeurs (demandes du 2026-10-18). Une ligne à partir de
        640 px. Sur téléphone, au repos : période et pastille « Mon clan », puis type de partie et critère côte à côte (ordre
        CSS, chaque contrôle rendu une fois, rien ne déborde) ; docké : période et critère.
      */}
      <DockingToolbar ariaLabel="Filtres de la ligue inter-clans">
        {({ compact }) => (
          <div className="flex w-full flex-wrap items-center gap-2 sm:flex-nowrap">
            <PeriodFilter periods={STANDARD_PERIODS} value={period} onChange={setPeriod} size="xs" className="map-toolbar-period" />
            {!compact ? (
              <div className="order-3 flex min-w-0 flex-1 self-stretch sm:order-none sm:flex-none">
                <MatchTypeMenu value={matchType} onChange={setMatchType} className="flex-1 sm:flex-none" triggerClassName="w-full justify-between sm:w-auto" />
              </div>
            ) : null}
              {/* Intitulé « Classer par » à partir de 640 px ; le nom accessible le garde (« Classer par : Power »). */}
              <MobileDropdownNav
                id="league-criterion"
                label="Classer par"
                variant="compact"
                currentLabel={leagueCriterion(criterion).label}
                leftIcon={<ArrowDownUp className="h-3.5 w-3.5" aria-hidden="true" />}
                items={criteria.map((entry) => ({
                  key: entry.key,
                  label: entry.label,
                  active: entry.key === criterion,
                  onSelect: () => setCriterion(entry.key),
                }))}
                visibilityClass="block"
                className="order-4 min-w-0 flex-1 sm:order-none sm:flex-none [&_.member-section-nav-mobile-label]:hidden sm:[&_.member-section-nav-mobile-label]:block"
              />
              {!compact ? <span aria-hidden="true" className="order-2 h-0 basis-full sm:hidden" /> : null}
              {!compact && (mine || mineQualifying || mineIdle) ? (
                <button
                  type="button"
                  onClick={goToMine}
                  className="app-toolbar-btn order-1 ml-auto shrink-0 self-stretch sm:order-none"
                  aria-label={mineAria}
                  data-testid="mine-chip"
                >
                  <span
                    aria-hidden="true"
                    className="h-[18px] w-[18px] rounded-[5px] bg-slate-950 bg-cover bg-center"
                    style={{ backgroundImage: clanBackgroundImage((mine ?? mineQualifying ?? mineIdle)?.imageUrl) }}
                  />
                  <span className="hidden sm:inline">Mon clan ·</span>
                  <span className="t-num font-bold text-gray-900">{mineLabel}</span>
                </button>
              ) : null}
          </div>
        )}
      </DockingToolbar>

      <div className="app-container app-gutter flex flex-col gap-4 pb-8 sm:gap-5">
        {error ? <p className="app-panel p-4 text-sm text-[var(--theme-ui-negative)]">{error}</p> : null}
        {!data && loading ? <CardSkeleton /> : null}
        {data ? (
          // Pendant un rechargement (période, type), la ligue précédente reste affichée, estompée.
          <div className={`flex flex-col gap-4 transition-opacity sm:gap-5 ${loading ? 'opacity-60' : ''}`} aria-busy={loading}>
            <p className="t-meta" data-testid="league-freshness">
              {type.label} · {data.standings.length} clan{data.standings.length > 1 ? 's' : ''} classé{data.standings.length > 1 ? 's' : ''} {PERIOD_WHEN_LABELS[period]}
              {data.qualifying.length > 0 ? ` · ${data.qualifying.length} en qualification` : ''}
              {data.lastMatchAt ? ` · dernière partie prise en compte ${elapsedLabel(data.lastMatchAt, now)}` : ''}
              {period !== 'all' && criterion === 'power' ? ' · ▲▼ par rapport à la période précédente' : ''}
            </p>
            {ranked.length > 0 ? (
              <>
                <div className="grid items-stretch gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
                  <LeaguePodium ranked={ranked} criterion={criterion} access={access} />
                  <LeagueFeed events={data.feed} />
                </div>
                <LeagueTitles titles={data.titles} periodOf={PERIOD_OF_LABELS[period]} />
              </>
            ) : (
              <p className="app-panel-muted p-4 text-sm text-gray-600" data-testid="league-empty">
                Aucun clan n’a encore joué {data.scoring.minMatches} parties {type.noun} {PERIOD_WHEN_LABELS[period]} : le classement commence à{' '}
                {data.scoring.minMatches} parties.
              </p>
            )}
            <LeagueRanking
              ranked={ranked}
              criterion={criterion}
              showMovement={criterion === 'power' && period !== 'all'}
              mineClanId={mineClanId}
              blueOpen={blueOpen}
              onToggleBlue={() => setBlueOpen((open) => !open)}
              qualifying={data.qualifying}
              withoutMatch={data.withoutMatch}
              periodWhen={PERIOD_WHEN_LABELS[period]}
              typeNoun={type.noun}
              zoneEnd={zoneEnd}
              access={access}
            />
          </div>
        ) : null}
        {/* « Comment c'est calculé ? » : hors des données du client, dans le HTML dès le premier affichage. Méthode : la
            formule du serveur (semaine, parties normales) tant que le classement n'est pas là, puis l'explication de la
            période et du type choisis ; « En bref » du serveur rangé dessous. */}
        <CalculationHelp methodologyHref={`${METHODOLOGY_PATH}#power-score`} summary={findings} testId="power-score-help">
          {data ? <PowerScoreExplanation scoring={data.scoring} matchType={data.matchType} /> : formula}
        </CalculationHelp>
      </div>
    </>
  )
}

/**
 * Ligue Inter-Clans — un classement qui se joue comme une partie (maquette « Ligue clans », 2026-09-27 ;
 * docs/features/ligue-clans.md). Podium en marches, fil de la ligue, titres, classement par cercle (dans la zone,
 * blue zone repliée, en qualification, sans partie), pastille « Mon clan ». Données recalculées depuis les parties du
 * type choisi (Normal par défaut). Charte UI : docs/ui/index.html (04/10/2026). Rendue par la page serveur
 * `src/app/clans-leaderboard/page.tsx`, qui lui passe `findings` et `formula` (docs/TODO/geo-seo-propositions.md, lot 2).
 */
export default function ClansLeaderboardPage({ findings, formula }: { findings?: React.ReactNode; formula?: React.ReactNode }) {
  return (
    // Page à bandeau (docs/TODO/sticky.md §4.A) : pleine largeur, blocs internes alignés sur la grille.
    // `.charte` : page migrée vers la charte UI (accent jaune, Teko, classes de rôle) — docs/ui/index.html.
    <div className="app-main-flush game-ui charte flex-1">
      <div className="app-container app-gutter">
        {/* Hauteur du bandeau inchangée : seul son contenu suit la charte (titre Teko, photo `.app-on-photo`). */}
        <header
          className="app-on-photo bg-hero-fallback relative min-h-[10rem] overflow-hidden rounded-[14px] bg-cover bg-no-repeat sm:min-h-[13rem]"
          style={{ backgroundImage: `url('/ClanLeaderboardTable.jpg')`, backgroundPosition: 'center 40%' }}
        >
          <div className="absolute inset-0 bg-gradient-to-t from-slate-950/90 via-slate-950/30 to-transparent" />
          <div className="absolute inset-x-0 bottom-0 z-10 flex flex-col gap-1.5 px-3.5 py-3 sm:px-6 sm:py-5">
            <div className="flex items-center gap-2">
              <Trophy className="h-5 w-5 text-[var(--theme-ui-accent)] sm:h-6 sm:w-6" aria-hidden="true" />
              <h1 className="t-banner-title text-white drop-shadow-md">Ligue des clans</h1>
            </div>
            <p className="text-[13px] text-white/80 drop-shadow-md">Les clans suivis, classés entre eux sur leurs parties — Normal, Ranked, Casual ou tournois.</p>
          </div>
        </header>
      </div>

      {/* `usePagePeriod` lit `?period=` : une route statique exige cette frontière (CLAUDE.md, piège n° 5). */}
      <Suspense fallback={<div className="app-container app-gutter"><CardSkeleton /></div>}>
        <LeagueContent findings={findings} formula={formula} />
      </Suspense>
    </div>
  )
}
