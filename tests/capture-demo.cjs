'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');
const { PAGE_URL, SERVER, START, freshPage, mockApi, configure } = require('./pit-display.test.cjs');

const IMAGE_DIR = path.resolve(__dirname, '../docs/images');
const EVENT_CODE = 'sample';
const EVENT_NAME = 'Sample FTC Invitational';
const MINUTE = 60_000;
const SURROGATE_MATCH = 15;
const PLAYOFF_START = Date.parse('2026-11-07T14:30:00-08:00');
const LAYOUTS = {
  widescreen: { width: 1920, height: 1080 },
  portrait: { width: 1080, height: 1920 }
};
const SCENES = [
  { view: 'auto', prefix: 'demo', stage: 'Qualifications', time: START, rows: 17 },
  { view: 'alliances', prefix: 'after-qualifications/alliances', stage: 'Playoffs', time: PLAYOFF_START - 15 * MINUTE, rows: 6 },
  { view: 'playoff', prefix: 'after-qualifications/playoff', stage: 'Playoffs', time: PLAYOFF_START + 24 * MINUTE, rows: 7 },
  { view: 'awards', prefix: 'after-qualifications/awards', stage: 'Playoffs', time: PLAYOFF_START + 45 * MINUTE, rows: 5 }
];
const TEAMS = [
  [10001, 'Circuit Breakers'], [742, 'CopperBots'], [3184, 'Gearshift Robotics'], [20567, 'Quantum Crew'],
  [918, 'The Spark Collective'], [14621, 'Atlas Robotics'], [5028, 'Carbon Knights'], [23714, 'Northstar Engineers'],
  [1862, 'Circuit Surfers'], [11305, 'The Torque Team'], [799, 'Bright Ideas'], [4128, 'Summit Robotics'],
  [15390, 'Voltage Vanguards'], [821, 'The Gear Garden'], [22416, 'Orbit Robotics'], [6502, 'Blue Sky Builders'],
  [17203, 'Catalyst Crew'], [904, 'The Code Collective'], [12658, 'Redwood Robotics'], [2871, 'Momentum Makers'],
  [19842, 'Silverline Robotics'], [367, 'The Inventors'], [24105, 'Pioneer Robotics']
];

/**
 * Schedule five matches per team, with one extra appearance as a surrogate in Q15.
 * @param {boolean} complete Whether the example has finished qualifications.
 * @returns {object[]} Qualification match briefs for the sample server.
 */
function qualificationMatches(complete)
{
  const slots = [];

  for (const [round, stride] of [1, 5, 7, 11, 13].entries())
  {
    for (let i = 0; i < TEAMS.length; i++)
    {
      slots.push(TEAMS[(i * stride + round * 3) % TEAMS.length][0]);
    }
  }

  //The second red team in Q15 gets its fifth counted match in the final slot.
  slots.push(slots[(SURROGATE_MATCH - 1) * 4 + 1]);
  const matches = [];

  for (let i = 0; i < slots.length; i += 4)
  {
    const number = matches.length + 1;
    const finished = complete || (number <= 12);
    let matchState = finished ? 'COMMITTED' : 'UNPLAYED';

    if (!complete && (number === 13))
    {
      matchState = 'REVIEW';
    }

    if (!complete && (number === 14))
    {
      matchState = 'TELEOP';
    }

    matches.push({
      matchNumber: number, matchName: 'Q' + number, field: matches.length % 2 + 1, finished, matchState,
      red: { team1: slots[i], team2: slots[i + 1], isTeam2Surrogate: number === SURROGATE_MATCH },
      blue: { team1: slots[i + 2], team2: slots[i + 3] },
      scheduledTime: START + (number - 14) * 5 * MINUTE, time: START - 24 * 60 * MINUTE
    });
  }

  return matches;
}

/**
 * Supply the schedule, standings, rosters, and recipients for one point in the sample event.
 * @param {string} view Display view from SCENES.
 * @returns {object} Lists returned by the mock FTC Live API.
 */
function sampleData(view)
{
  const complete = view !== 'auto';
  const matches = qualificationMatches(complete);
  const played = new Map();

  for (const match of matches.filter((row) => row.finished))
  {
    for (const alliance of [match.red, match.blue])
    {
      const teams = alliance.isTeam2Surrogate ? [alliance.team1] : [alliance.team1, alliance.team2];

      for (const team of teams)
      {
        played.set(team, (played.get(team) || 0) + 1);
      }
    }
  }

  /** Use mid-event scores for the morning schedule and final standings for the later views. */
  const rankings = TEAMS.map(([team, teamName], i) => ({
    team, teamName, ranking: i + 1, matchesPlayed: played.get(team) || 0,
    rankingPoints: (complete ? 3.6 - Math.floor(i / 3) * .4 : 3.5 - Math.floor(i / 4) * .5).toFixed(2),
    tbp1: (complete ? 178.4 - i * 3.2 : 172.5 - i * 3.5).toFixed(1),
    tbp2: (complete ? 3.2 - Math.floor(i / 4) * .4 : 3 - Math.floor(i / 5) * .5).toFixed(1),
    tbp3: (complete ? 52.8 - i * 1.6 : 49.5 - i * 1.5).toFixed(1)
  }));
  const alliances = TEAMS.slice(0, 6).map(([captain], i) => ({
    seed: i + 1, captain, pick1: TEAMS[i + 6][0], pick2: 0, dq: false
  }));
  //Each match lists its red and blue alliance seeds and its state on the field.
  const draws = [
    [4, 5, 'COMMITTED'], [3, 6, 'COMMITTED'], [1, 4, 'COMMITTED'], [2, 3, 'COMMITTED'],
    [4, 6, 'TELEOP'], [3, 5, 'UNPLAYED'], [1, 2, 'UNPLAYED']
  ];
  const playoffs = draws.map(([red, blue, matchState], i) => ({
    matchNumber: i + 1, matchName: 'M' + (i + 1), field: i % 2 + 1, finished: matchState === 'COMMITTED', matchState,
    red: alliances[red - 1], blue: alliances[blue - 1], scheduledTime: PLAYOFF_START + i * 6 * MINUTE, time: 0
  }));
  const awards = [
    { name: 'Judges’ Choice Award', isTeamAward: true, winners: [{ series: 1, team: 1862 }] },
    { name: 'Design Award', isTeamAward: true, winners: [{ series: 1, team: 20567 }, { series: 2, team: 4128 }] },
    { name: 'Reach Award', isTeamAward: true, winners: [{ series: 1, team: 22416 }, { series: 2, team: 2871 }] }
  ];
  return {
    matches, rankings,
    alliances: complete ? alliances : [],
    playoffs: view === 'playoff' ? playoffs : [],
    awards: view === 'awards' ? awards : []
  };
}

/**
 * Open the real HTML, wait for both sample tables, then capture the full viewport.
 * @param {import('playwright').Browser} browser Shared Chromium process.
 * @param {typeof SCENES[number]} scene Event state and view to select.
 * @param {{width: number, height: number}} viewport Size of the demo screen in pixels.
 * @returns {Promise<Buffer>} PNG ready for the guide.
 */
async function capture(browser, scene, viewport)
{
  const { context, page, errors } = await freshPage(browser, {
    viewport, deviceScaleFactor: 1, reducedMotion: 'reduce', timezoneId: 'America/Los_Angeles', locale: 'en-US'
  });

  try
  {
    await page.clock.setSystemTime(new Date(scene.time));
    const api = await mockApi(page, sampleData(scene.view), SERVER, EVENT_CODE);
    api.responses.set('/api/v1/events/sample/', { body: {
        eventCode: EVENT_CODE, name: EVENT_NAME, fieldCount: 2, status: scene.stage
      } });
    await page.goto(PAGE_URL);
    await configure(page, { event: EVENT_CODE, phase: scene.view, scope: scene.view === 'auto' ? 'remaining' : 'all', queryInterval: 15 });

    //Advance the paused clock once for each paced request. Wait for the reply to reach its card.
    await page.getByRole('heading', { name: EVENT_NAME, exact: true }).waitFor();
    await page.clock.fastForward(16_000);
    const rows = page.locator('#schedule-track table').first().locator('tbody tr');
    await rows.first().waitFor();
    await page.clock.fastForward(16_000);
    await page.locator('#connection-label').getByText('Live', { exact: true }).waitFor();
    assert.equal(await rows.count(), scene.rows, 'The main card must contain the expected sample rows.');
    assert.equal(await page.locator('#rankings-track table').first().locator('tbody tr').count(), TEAMS.length);
    assert.equal(await page.locator('#event-stage').textContent(), scene.stage);
    await page.mouse.move(0, 0);
    await page.evaluate(() => document.fonts.ready);
    assert.deepEqual(errors, []);
    return await page.screenshot();
  }
  finally
  {
    await context.close();
  }
}

/** Render every scene before replacing the eight images used in the guides. */
async function main()
{
  const browser = await chromium.launch({ headless: true, chromiumSandbox: true });
  const images = new Map();

  try
  {
    for (const scene of SCENES)
    {
      for (const [layout, viewport] of Object.entries(LAYOUTS))
      {
        const name = scene.prefix + '-' + layout + '.png';
        images.set(name, await capture(browser, scene, viewport));
      }
    }
  }
  finally
  {
    await browser.close();
  }

  for (const [name, png] of images)
  {
    const file = path.join(IMAGE_DIR, name);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, png);
    console.log('Wrote ' + path.relative(process.cwd(), file));
  }
}

main().catch((error) =>
{
  console.error(error);
  process.exitCode = 1;
});
