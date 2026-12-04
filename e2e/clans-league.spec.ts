import type { Page, TestInfo } from '@playwright/test'

import { expect, test } from './support/api'
import { expectCalculationHelp } from './support/calculation-help'
import { CLAN_ID } from './support/data'
import { appHeader, dock, periodFilter, toolbar } from './support/layout'
import { mockClansLeaderboard } from './support/pages'

/**
 * Ligue Inter-Clans — docs/features/ligue-clans.md (maquette « Ligue clans », 2026-09-27 ; Power score pondéré et type
 * de partie, docs/TODO/score.md, 2026-10-04). Podium en marches, fil de la ligue, titres, classement par cercle (zone,
 * blue zone repliée, en qualification, sans partie), flèches par rapport à la période précédente, pastille « Mon clan »,
 * type de partie (menu à partir de 640 px, segmented au repos sur mobile), bandeau sur une ligne aussi docké sur mobile.
 */

const isMobile = (testInfo: TestInfo) => ['chromium-mobile', 'webkit-iphone'].includes(testInfo.project.name)

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow).toBeLessThanOrEqual(1)
}

/** Critère : liste déroulante « Classer par » du bandeau, à toutes les largeurs (2026-10-18). */
async function chooseCriterion(page: Page, label: string) {
  await toolbar(page).getByRole('button', { name: /^Classer par :/ }).click()
  await page.getByRole('menuitem', { name: label, exact: true }).click()
}

/** Menu à partir de 640 px, segmented au repos sur mobile. */
async function chooseMatchType(page: Page, label: string) {
  await toolbar(page).getByRole('button', { name: /^Type de partie :/ }).click()
  await page.getByRole('menuitemradio', { name: new RegExp(`^${label}`) }).click()
}

test.describe('Ligue des clans — bots et esprit d’équipe ouverts', () => {
  test.beforeEach(async ({ api, page }) => {
    mockClansLeaderboard(api, { rulesOpen: true })
    await page.goto('/clans-leaderboard')
    await expect(page.getByTestId('podium-1')).toBeVisible()
  })

  test('catégorie « Équipe » : classe par la note, montre les trois mesures sur ordinateur', async ({ page }, testInfo) => {
    await chooseCriterion(page, 'Équipe')
    await expect(page.getByRole('region', { name: 'Podium · Esprit d’équipe' })).toBeVisible()
    await expect(page.getByTestId('podium-1')).toContainText('Clan Charlie')
    await expect(page.getByTestId('podium-1').locator('.podium-plate')).toContainText('81')
    const row = page.getByRole('list', { name: 'Dans la zone' }).getByRole('listitem').first()
    if (!isMobile(testInfo)) {
      await expect(row).toContainText('84 % des places')
      await expect(row).toContainText('0,62 réanim. / chute')
      await expect(row).toContainText('0,41 assistance / kill')
    }
    await expectNoHorizontalScroll(page)
  })

  test('parties pleines de bots : sur ordinateur, au Power score seulement', async ({ page }, testInfo) => {
    const share = page.getByTestId('league-easy-share').first()
    if (isMobile(testInfo)) await expect(share).toBeHidden()
    else await expect(share).toContainText('12 % pleines de bots')
    await chooseCriterion(page, 'Dégâts')
    await expect(page.getByTestId('league-easy-share')).toHaveCount(0)
    await expectNoHorizontalScroll(page)
  })

  test('« Comment c’est calculé ? » : cinq étapes en Normal, sans les bots en Ranked', async ({ page }) => {
    const help = await expectCalculationHelp(page, 'power-score-help', 'points de placement × 250 + dégâts + kills × 10 + knocks × 5')
    const explanation = help.getByTestId('power-score-explanation')
    await expect(explanation).toContainText('2. Parties pleines de bots')
    await expect(explanation).toContainText('60 % à partir de 20 bots, 50 % à partir de 40')
    await expect(explanation).toContainText('4. Esprit d’équipe')
    await expect(explanation).toContainText('multiplié par 0,90')
    await expect(explanation).toContainText('5. Qualification')
    // Docké sur mobile, le bandeau ne garde que la période et le critère : on remonte pour changer de type.
    await page.evaluate(() => window.scrollTo(0, 0))
    await chooseMatchType(page, 'Ranked')
    await expect(explanation).toContainText('3. Esprit d’équipe')
    await expect(explanation).not.toContainText('Parties pleines de bots')
    await expectNoHorizontalScroll(page)
  })
})

test.describe('Ligue des clans (visiteur)', () => {
  test.beforeEach(async ({ api, page }) => {
    mockClansLeaderboard(api)
    await page.goto('/clans-leaderboard')
    await expect(page.getByRole('heading', { level: 1, name: 'Ligue des clans' })).toBeVisible()
    await expect(page.getByTestId('podium-1')).toBeVisible()
  })

  test('podium en marches 2-1-3 avec couronne, au gabarit de la page Joueurs, qui suit le critère', async ({ page }) => {
    await expect(page.getByTestId('podium-1')).toContainText('Clan Alpha')
    await expect(page.getByTestId('podium-1').getByLabel('Premier')).toBeVisible()
    // Titre en évidence, sans tampon ; plaque de score (valeur, unité), parties et Top 1.
    await expect(page.getByRole('region', { name: 'Podium · Power score' })).toContainText('Podium· Power score')
    await expect(page.getByText('Winner winner chicken dinner')).toHaveCount(0)
    await expect(page.getByTestId('podium-1').locator('.podium-plate')).toContainText('pts')
    await expect(page.getByTestId('podium-1')).toContainText('parties')
    await expect(page.getByTestId('podium-1')).toContainText('Top 1')
    await expect(toolbar(page).getByRole('button', { name: 'Classer par : Power' })).toBeVisible()
    await chooseCriterion(page, 'Knocks')
    await expect(page.getByRole('region', { name: 'Podium · Knocks moyens' })).toBeVisible()
    await expect(page.getByTestId('podium-1')).toContainText('Clan Echo')
    await expect(page.getByTestId('podium-1').locator('.podium-plate')).toContainText('knocks')
  })

  test('fil de la ligue (3 lignes sur mobile, 5 sur ordinateur) et titres de la période', async ({ page }, testInfo) => {
    const feed = page.getByRole('list', { name: 'Fil de la ligue' })
    await expect(feed.getByRole('listitem').filter({ visible: true })).toHaveCount(isMobile(testInfo) ? 3 : 5)
    await expect(feed.getByRole('listitem').first()).toContainText('Clan Alpha')
    await expect(feed.getByRole('listitem').first()).toContainText('a sorti Clan Bravo de la 1re place')
    await expect(page.getByRole('article', { name: 'Plus gros dégâts' })).toContainText('Clan Alpha')
    await expect(page.getByRole('article', { name: 'Machine à knocks' })).toContainText('5,2 / partie')
    await expect(page.getByRole('article', { name: 'Meilleure remontée' })).toContainText('▲3 places')
  })

  test('classement par cercle : zone 4 à 8, blue zone repliée, clans sans partie à part', async ({ page }) => {
    await expect(page.getByRole('list', { name: 'Dans la zone' }).getByRole('listitem')).toHaveCount(5)
    await expect(page.getByRole('list', { name: 'Blue zone' })).toHaveCount(0)
    await page.getByRole('button', { name: /Blue zone/ }).click()
    await expect(page.getByRole('list', { name: 'Blue zone' }).getByRole('listitem')).toHaveCount(8)
    await expect(page.getByRole('button', { name: /Sans partie/ })).toContainText('2 clans sans partie normale cette semaine')
    await page.getByRole('button', { name: /Sans partie/ }).click()
    await expect(page.getByRole('list', { name: 'Clans sans partie' })).toContainText('Clan Endormi')
    await expectNoHorizontalScroll(page)
  })

  test('flèches ▲▼ en Power score seulement, par rapport à la période précédente ; aucune pour « Tous »', async ({ page }) => {
    const zone = page.getByRole('list', { name: 'Dans la zone' })
    await expect(zone.getByRole('listitem').first()).toContainText('▼1') // Clan Delta : 3e la semaine d'avant, 4e
    await expect(zone.getByRole('listitem').nth(2)).toContainText('▲3') // Clan Foxtrot : 9e → 6e
    await chooseCriterion(page, 'Dégâts')
    await expect(zone.getByRole('listitem').first()).not.toContainText(/[▲▼]/)
    await chooseCriterion(page, 'Power')
    await periodFilter(page).getByRole('button', { name: 'Tous' }).click()
    await expect(page).toHaveURL(/[?&]period=all\b/)
    await expect(zone.getByRole('listitem').first()).not.toContainText(/[▲▼]/)
    await expect(page.getByRole('article', { name: 'Meilleure remontée' })).toHaveCount(0)
  })

  test('en qualification : sous le seuil, sans rang, avec la progression', async ({ page }) => {
    const qualifying = page.getByRole('list', { name: 'Clans en qualification' })
    await expect(qualifying.getByRole('listitem')).toHaveCount(2)
    await expect(qualifying.getByRole('listitem').first()).toContainText('Clan Novice')
    await expect(qualifying.getByRole('listitem').first()).toContainText('3 / 5 parties')
    await expect(page.getByTestId('league-freshness')).toContainText('2 en qualification')
  })

  test('type de partie : Ranked recharge le classement (matchType=competitive), Normal par défaut', async ({ api, page }) => {
    expect(api.paramValues('/api/clans-leaderboard', 'matchType')).toContain('official')
    await chooseMatchType(page, 'Ranked')
    await expect.poll(() => api.paramValues('/api/clans-leaderboard', 'matchType')).toContain('competitive')
    await expect(page.getByTestId('podium-1')).toContainText('Ranked Alpha')
    await expect(page.getByTestId('league-freshness')).toContainText('Ranked · 4 clans classés')
    await expect(page.getByRole('list', { name: 'Dans la zone' })).toHaveCount(1)
    await expect(page.getByRole('list', { name: 'Dans la zone' }).getByRole('listitem')).toHaveCount(1)
  })

  test('« Comment c’est calculé ? » : barème, pondération, seuil de la période, repliés mais dans le HTML', async ({ page }) => {
    const help = await expectCalculationHelp(page, 'power-score-help', 'points de placement × 250 + dégâts + kills × 10 + knocks × 5')
    // Classement chargé : l'explication de la période et du type choisis remplace la formule du serveur, jamais les deux.
    const explanation = help.getByTestId('power-score-explanation')
    await expect(explanation).toContainText('1er 10 · 2e 6 · 3e 5')
    await expect(explanation).toContainText('20 parties fictives')
    await expect(explanation).toContainText('5 parties')
    await expect(help.getByTestId('league-formula')).toHaveCount(0)
  })

  test('bots et équipe fermés (défaut) : ni catégorie « Équipe », ni étape de calcul, ni part de parties pleines de bots', async ({ page }) => {
    await toolbar(page).getByRole('button', { name: /^Classer par :/ }).click()
    await expect(page.getByRole('menuitem', { name: 'Knocks', exact: true })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'Équipe', exact: true })).toHaveCount(0)
    await expect(page.getByTestId('league-easy-share')).toHaveCount(0)
    const explanation = page.getByTestId('power-score-explanation')
    await expect(explanation).toContainText('3. Qualification')
    await expect(explanation).not.toContainText('bots')
    await expect(explanation).not.toContainText('Esprit d’équipe')
  })

  test('visiteur : pas de pastille « Mon clan » ; chaque clan ouvre sa vue d’ensemble', async ({ page }) => {
    await expect(page.getByTestId('mine-chip')).toHaveCount(0)
    await expect(page.getByRole('link', { name: '4. Clan Delta' })).toHaveAttribute('href', '/clans/5/overview')
  })

  test('bandeau docké sur une ligne, aussi sur mobile (le type de partie disparaît sur mobile une fois docké)', async ({ page }, testInfo) => {
    await expectNoHorizontalScroll(page)
    await page.waitForLoadState('networkidle')
    await expect(appHeader(page)).toBeVisible()
    await dock(page)
    await expect(toolbar(page)).toHaveAttribute('data-docked', 'true')
    await expect(periodFilter(page)).toBeVisible()
    // Docké sur téléphone : la période et le critère seuls ; le type de partie et « Mon clan » reviennent au repos.
    if (isMobile(testInfo)) await expect(toolbar(page).getByRole('button', { name: /^Type de partie :/ })).toHaveCount(0)
    else await expect(toolbar(page).getByRole('button', { name: /^Type de partie :/ })).toBeVisible()
    await expect(toolbar(page).getByRole('button', { name: /^Classer par :/ })).toBeVisible()
    expect((await toolbar(page).boundingBox())!.height).toBeLessThan(80)
    await expectNoHorizontalScroll(page)
  })
})

test.describe('Ligue des clans (membre connecté)', () => {
  test.beforeEach(async ({ api, page }) => {
    mockClansLeaderboard(api)
    api
      .on('GET', '/api/auth/mode', { body: { authDisabled: false } })
      .on('GET', '/api/members/1', { body: { id: 1, displayName: 'Joueur Alpha', avatarUrl: null, clanId: CLAN_ID } })
      .on('GET', '/api/auth/session', {
        body: {
          authenticated: true,
          user: { email: 'membre@example.com', isSuperUser: false },
          activeMemberId: 1,
          permissions: [],
          members: [{ memberId: 1, displayName: 'Joueur Alpha', clanId: CLAN_ID, clan: { id: CLAN_ID, name: 'Clan Démo', tag: 'DEMO' } }],
          isSuperUser: false,
        },
      })
    await page.goto('/clans-leaderboard')
    await expect(page.getByTestId('podium-1')).toBeVisible()
  })

  test('« Mon clan · #10 » : sa ligne reste visible repliée, avec la cible juste devant', async ({ page }) => {
    await expect(page.getByTestId('mine-chip')).toContainText('#10')
    const blue = page.getByRole('list', { name: 'Blue zone' })
    await expect(blue.getByRole('listitem')).toHaveCount(1)
    await expect(blue).toContainText('MON CLAN')
    await expect(page.getByTestId('league-target')).toContainText('Clan India à')
  })

  test('la pastille déplie la blue zone et amène sa ligne à l’écran', async ({ page }) => {
    await page.getByTestId('mine-chip').click()
    await expect(page.getByRole('list', { name: 'Blue zone' }).getByRole('listitem')).toHaveCount(8)
    await expect(page.locator(`#league-clan-${CLAN_ID}`)).toBeInViewport()
  })

  test('un membre n’ouvre que son clan ; les autres restent affichés sans lien', async ({ page }) => {
    await expect(page.getByRole('link', { name: /Clan Démo \(mon clan\)/ })).toHaveAttribute('href', `/clans/${CLAN_ID}/overview`)
    await expect(page.getByRole('link', { name: '4. Clan Delta' })).toHaveCount(0)
    await expect(page.getByLabel('4. Clan Delta')).toBeVisible()
  })
})
