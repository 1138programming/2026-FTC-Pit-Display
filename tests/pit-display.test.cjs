'use strict';

//Run with node tests/pit-display.test.cjs. PLAYWRIGHT_MODULE can point to an existing Playwright installation.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

/**
 * Load the browser driver when a selected test first needs it.
 * @returns {typeof import('playwright')} The installed Playwright API.
 * @throws {Error} If none of the supported packages can load.
 */
function loadPlaywright()
{
  const candidates = [process.env.PLAYWRIGHT_MODULE, 'playwright', 'playwright-core'].filter(Boolean);

  for (const candidate of candidates)
  {
    try
    {
      return require(candidate);
    }
    catch (error)
    {
      if (error.code !== 'MODULE_NOT_FOUND')
      {
        throw error;
      }
    }
  }

  throw new Error('Set PLAYWRIGHT_MODULE to an installed playwright or playwright-core package.');
}

const PAGE_URL = pathToFileURL(path.resolve(__dirname, '..', 'pit-display.html')).href;
const SERVER = 'http://ftc.test';
const EVENT_CODE = 'test1';
const START = Date.parse('2026-11-07T17:00:00Z');
const MALICIOUS_NAME = '<img src=x onerror="window.__injected=true"> & Long Robotics Team';
const SCREENSHOT_DIRECTORY = path.resolve(__dirname, '..', 'output', 'playwright');
const assertions = [];

/**
 * Build metadata for a two-field test event.
 * @param {string} [eventCode] Code returned by event discovery.
 */
function makeEvent(eventCode = EVENT_CODE)
{
  return { eventCode, name: eventCode === EVENT_CODE ? 'API Verification Event' : 'Second API Event',
    finals: false, division: 0, start: START, end: START + 86400000, fieldCount: 2 };
}

/**
 * Build one summary row for a schedule. Row one starts finished.
 * @param {number} index One-based match number.
 * @param {'qual'|'playoff'} [phase] Selects the team-slot format.
 * @param {boolean} [inlineTime] Include time on the brief to skip a detail request.
 */
function makeBrief(index, phase = 'qual', inlineTime = true)
{
  const playoff = phase === 'playoff';
  return {
    matchName: `${playoff ? 'M' : 'Q'}${index}`,
    matchNumber: index,
    field: index % 2 + 1,
    red: playoff ? { seed: 1, captain: 10001, pick1: 10002, pick2: 0, dq: false }
      : { team1: 10001, team2: 10002, isTeam1Surrogate: false, isTeam2Surrogate: false },
    blue: playoff ? { seed: 2, captain: 10003, pick1: 10004, pick2: 0, dq: false }
      : { team1: 10003, team2: 10004, isTeam1Surrogate: false, isTeam2Surrogate: false },
    finished: index === 1,
    matchState: index === 1 ? 'COMMITTED' : 'UNPLAYED',
    time: START - 86400000,
    ...(inlineTime ? { scheduledTime: index === 3 ? -1 : START + index * 300000 } : {})
  };
}

/**
 * Build fresh lists that a test can change between polls.
 * @param {number} [count] Number of qualification matches and ranked teams.
 * @param {boolean} [inlineTime] Include times on match summaries.
 */
function fixtures(count = 30, inlineTime = true)
{
  return {
    matches: Array.from({ length: count }, (_, i) => makeBrief(i + 1, 'qual', inlineTime)),
    playoffs: Array.from({ length: 6 }, (_, i) => makeBrief(i + 1, 'playoff', inlineTime)),
    alliances: [],
    awards: [],
    rankings: Array.from({ length: count }, (_, i) => ({
      team: 10001 + i,
      teamName: i === 0 ? MALICIOUS_NAME : `Robotics Team ${i + 1} with a longer name`,
      ranking: i + 1,
      leagueRanking: i + 1,
      rankingPoints: String(4 - i / 100),
      tbp1: String(150 - i),
      tbp2: String(100 - i),
      tbp3: String(50 - i),
      matchesPlayed: 1,
      highestScore: 250,
      wins: 1,
      losses: 0,
      ties: 0
    }))
  };
}

/** Mark every qualification in the given event finished and return the same fixture. */
function completeQualifications(data)
{
  data.matches.forEach((match) =>
  {
    match.finished = true;
    match.matchState = 'COMMITTED';
  });
  return data;
}

/** Build a minimal match detail with a scheduled time in Unix milliseconds. */
function detailPayload(scheduledTime)
{
  return { scheduledTime, startTime: 0, resultPostedTime: -1, redScore: 0, blueScore: 0 };
}

/** Create published alliances and awards, including empty slots and text that needs escaping. */
function publishedViewFixtures()
{
  const data = fixtures(4);
  data.alliances = [
    { seed: 2, captain: 12, pick1: 123, pick2: 54321, dq: false },
    { seed: 1, captain: 1, pick1: 99999, pick2: 54322, dq: true },
    { seed: 3, captain: 0, pick1: 23456, pick2: 54323, dq: false }
  ];
  data.awards = [
    { name: 'Not Presented Yet', isTeamAward: true, winners: [] },
    { name: 'Not Presented Either', isTeamAward: false },
    { name: '<img src=x onerror="window.__awardInjected=true"> Design Award', isTeamAward: true,
      winners: [{ series: 2, team: 23456 }, { series: 1, team: 12345 }] },
    { name: 'Individual Recognition', isTeamAward: false,
      winners: [{ series: 2, team: 0, name: 'Unaffiliated Mentor' }, { series: 1, team: 99999, name: 'Affiliated Mentor' }] },
    { isTeamAward: true, winners: [{ series: 1, team: 34567 }] }
  ];
  return data;
}

/**
 * Serve fixture responses for one event and record each request. Change the returned state to simulate event updates or failures.
 * @param {import('playwright').Page} page Browser tab under test.
 * @param {ReturnType<typeof fixtures>} [data] Lists shared with the running test.
 * @param {string} [server] Origin to intercept.
 * @param {string} [eventCode] Event code in the intercepted paths.
 */
async function mockApi(page, data = fixtures(), server = SERVER, eventCode = EVENT_CODE)
{
  const state = { mode: 'ok', requests: [], calls: new Map(), responses: new Map(), data, hold: null };

  /** Handle preflight, record GETs, and apply test overrides before the normal mock routes. */
  await page.route(`${server}/**`, async (route) =>
  {
    const request = route.request();
    const url = new URL(request.url());

    if (request.method() === 'OPTIONS')
    {
      return route.fulfill({ status: 204, headers: {
          'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET', 'access-control-allow-headers': 'Authorization'
        } });
    }

    state.requests.push({ url: url.pathname, method: request.method(), headers: request.headers(), at: await page.evaluate(() => Date.now()) });
    state.calls.set(url.pathname, (state.calls.get(url.pathname) || 0) + 1);
    assert.equal(request.method(), 'GET', 'The display must only make read-only GET requests.');
    assert.ok(url.pathname.endsWith('/'), `API endpoint must keep its trailing slash: ${url.pathname}`);

    if (state.mode === 'offline')
    {
      return route.abort('connectionrefused');
    }

    const cors = { 'access-control-allow-origin': '*', 'content-type': 'application/json' };

    /** Reply with a JSON body and the mock server's cross-origin headers. */
    const reply = (body, status = 200) => route.fulfill({ status, headers: cors, body: JSON.stringify(body) });

    if (state.mode === 'rate-limit')
    {
      state.mode = 'ok';
      state.rateAt = await page.evaluate(() => Date.now());
      return route.fulfill({ status: 429, headers: { ...cors, ...(state.retryAfter === null ? {} : { 'Retry-After': state.retryAfter || '1' }), 'access-control-expose-headers': 'Retry-After' }, body: JSON.stringify({ errorCode: 'TOO_MANY_REQUESTS', message: 'Rate limit exceeded' }) });
    }

    if (state.responses.has(url.pathname))
    {
      const configured = state.responses.get(url.pathname);
      const response = typeof configured === 'function' ? configured() : configured;
      return reply(response.body, response.status || 200);
    }

    const endpoint = url.pathname.replace(/^\/api\/(?:\d{4}\/)?v[12]\//, '');

    if (endpoint === 'version/')
    {
      return reply({ version: '8.1.0' });
    }

    if (endpoint === 'events/')
    {
      return reply({ eventCodes: [eventCode] });
    }

    if (endpoint === `events/${eventCode}/`)
    {
      return reply({ ...makeEvent(eventCode),
        fieldCount: Object.hasOwn(state, 'fieldCount') ? state.fieldCount : 2 });
    }

    if (endpoint === `events/${eventCode}/rankings/`)
    {
      if (state.rankingsNetworkFailure)
      {
        return route.abort('connectionrefused');
      }

      if (state.mode === 'ranking-failure')
      {
        return reply({ errorCode: 'UNKNOWN_ERROR', message: 'rankings unavailable' }, 500);
      }

      if (state.mode === 'malformed')
      {
        return reply({ rankingList: 'not an array' });
      }

      return reply({ rankingList: data.rankings });
    }

    if (endpoint === `events/${eventCode}/matches/`)
    {
      if (state.delayScheduleMs)
      {
        await new Promise((resolve) =>
        {
          state.releaseSchedule = resolve;
        });
      }

      if (state.mode === 'malformed')
      {
        return reply({ matches: 'not an array' });
      }

      return reply({ matches: data.matches });
    }

    if (endpoint === `events/${eventCode}/matches/active/`)
    {
      return reply({ matches: [] });
    }

    if (endpoint === `events/${eventCode}/elims/`)
    {
      if (state.elimsNetworkFailure)
      {
        return route.abort('connectionrefused');
      }

      if (state.elimsStatus)
      {
        return reply({ errorCode: state.elimsErrorCode || (state.elimsStatus === 404 ? 'NO_SUCH_ROUTE' : 'UNKNOWN_ERROR'), message: 'playoff schedule unavailable' }, state.elimsStatus);
      }

      return reply({ matches: data.playoffs });
    }

    if (endpoint === `events/${eventCode}/elim/alliances/`)
    {
      const payload = { alliances: data.alliances };

      if (state.holdView === 'alliances')
      {
        await new Promise((resolve) =>
        {
          state.releaseView = resolve;
        });
      }

      return reply(payload);
    }

    if (endpoint === `events/${eventCode}/awards/`)
    {
      const payload = { awards: data.awards };

      if (state.holdView === 'awards')
      {
        await new Promise((resolve) =>
        {
          state.releaseView = resolve;
        });
      }

      return reply(payload);
    }

    if (endpoint === `events/${eventCode}/teams/`)
    {
      return reply({ teamNumbers: data.rankings.map((row) => row.team) });
    }

    const detailMatch = endpoint.match(new RegExp(`^events/${eventCode}/(matches|elims)/([^/]+)/$`));

    if (detailMatch)
    {
      const identifier = decodeURIComponent(detailMatch[2]);
      const index = Number(identifier.replace(/^[A-Z]+/i, ''));

      if (state.missingDetail === index)
      {
        return reply({ errorCode: 'NO_SUCH_MATCH', message: 'The match is unplayed or does not exist' }, 404);
      }

      const phase = detailMatch[1] === 'elims' ? 'playoff' : 'qual';

      if ((phase === 'qual') && !/^\d+$/.test(identifier))
      {
        return reply({ errorCode: 'NO_SUCH_MATCH', message: 'qualifications use numeric match identifiers' }, 404);
      }

      const brief = (phase === 'playoff' ? data.playoffs : data.matches).find((row) => row.matchNumber === index);

      if (!brief)
      {
        return reply({ errorCode: 'NO_SUCH_MATCH', message: 'not found' }, 404);
      }

      const payload = {
        matchBrief: brief,
        scheduledTime: index === 3 ? -1 : (phase === 'qual' ? state.qualDetailBase || START : START) + index * 300000,
        startTime: index === 1 ? START : 0,
        resultPostedTime: index === 1 ? START + 150000 : -1,
        redScore: 0,
        blueScore: 0
      };

      if ((phase === 'qual') && (state.holdDetail === identifier))
      {
        await new Promise((resolve) =>
        {
          state.releaseDetail = resolve;
        });
      }

      return reply(payload);
    }

    const teamMatch = endpoint.match(new RegExp(`^events/${eventCode}/teams/(\\d+)/$`));

    if (teamMatch)
    {
      const team = data.rankings.find((row) => row.team === Number(teamMatch[1]));
      return reply({ number: Number(teamMatch[1]), name: team?.teamName || 'Team' });
    }

    return reply({ errorCode: 'NO_SUCH_ROUTE', message: `Unexpected API route: ${url.pathname}` }, 404);
  });

  return state;
}

/**
 * Fill the display's settings as an operator would. Use fast polling and manual qualifications unless the test asks for another view.
 * @param {import('playwright').Page} page Tab containing the display.
 * @param {object} [options] Server, event, timing, view, scope, or key to use.
 */
async function configure(page, options = {})
{
  if (!await page.locator('#settings-dialog').evaluate((dialog) => dialog.open))
  {
    await page.locator('#settings-button').click();
  }

  await page.locator('#server-url').fill(options.server || SERVER);
  await page.locator('#event-input').fill(options.event || EVENT_CODE);
  await page.locator('#refresh-input').fill('5');
  await page.locator('#query-interval-input').fill(String(options.queryInterval || 10));
  await page.locator('#speed-input').fill(String(options.speed || 20));
  //Unrelated fixtures intentionally stay manual; Auto progression cases opt in explicitly.
  await page.locator('#phase-input').selectOption(options.phase || 'qual');

  if (options.scope)
  {
    await page.locator('#schedule-scope').selectOption(options.scope);
  }

  if (options.apiKey)
  {
    await page.locator('#api-key-input').fill(options.apiKey);
  }

  await page.locator('#settings-form button[type="submit"]').click();
  await page.waitForFunction(() => !document.getElementById('settings-dialog').open);
}

/** Wait for the visible schedule to contain a match with the given label. */
async function waitForSchedule(page, contains = 'Q2')
{
  await page.waitForFunction((text) =>
  {
    const viewport = document.getElementById('schedule-viewport');
    return !viewport.hidden && Array.from(viewport.querySelectorAll('.match-label')).some((label) => label.textContent === text);
  }, contains, { timeout: 240000 });
}

/** Wait until a fixture team appears in the rankings panel. */
async function waitForRankings(page)
{
  await page.waitForFunction(() => !document.getElementById('rankings-viewport').hidden &&
    document.getElementById('rankings-viewport').textContent.includes('10001'), null, { timeout: 600000 });
}

/** Wait for a published alliance or award recipient and its matching card title. */
async function waitForView(page, view)
{
  const expected = view === 'alliances' ? '99999' : 'Affiliated Mentor';
  await page.waitForFunction(({ view, expected }) =>
  {
    const viewport = document.getElementById('schedule-viewport');
    return !viewport.hidden && document.getElementById('schedule-title').textContent.toLowerCase().includes(view === 'alliances' ? 'alliance' : 'award') &&
      viewport.textContent.includes(expected);
  }, { view, expected });
}

/** Measure the scroll offset in pixels, including motion driven by CSS transforms. */
async function trackOffset(page, prefix)
{
  return page.locator(`#${prefix}-viewport`).evaluate((viewport) =>
  {
    const track = viewport.firstElementChild;
    const matrix = new DOMMatrixReadOnly(getComputedStyle(track).transform);
    return viewport.scrollTop - matrix.m42;
  });
}

/**
 * Open an isolated tab with a paused clock. Return its context, page, and uncaught errors.
 * @param {import('playwright').Browser} browser Browser shared by selected tests.
 * @param {import('playwright').BrowserContextOptions} [options] Viewport and other per-test settings.
 */
async function freshPage(browser, options = {})
{
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, ...options });
  const page = await context.newPage();
  await page.clock.install({ time: new Date(START) });
  await page.clock.pauseAt(new Date(START + 1000));

  /** Install request tracking before the display's own script starts. */
  await page.addInitScript(() =>
  {
    const original = window.fetch.bind(window);
    window.__qaFetchLog = [];
    window.__qaActive = 0;
    window.__qaMaxActive = 0;

    /** Record start times and peak concurrency, then release the active slot when fetch settles. */
    window.fetch = (...args) =>
    {
      window.__qaFetchLog.push({ url: String(args[0]), at: Date.now() });
      window.__qaActive++;
      window.__qaMaxActive = Math.max(window.__qaMaxActive, window.__qaActive);
      return original(...args).finally(() =>
      {
        window.__qaActive--;
      });
    };
  });

  //All waits in this harness advance the paused browser clock, allowing minute-long backoffs to be tested quickly.
  /** Advance the test clock through every animation frame during a timed wait. */
  page.waitForTimeout = (milliseconds) => advanceClock(page, milliseconds, true);

  /** Poll the browser predicate against the same virtual clock as production timers. */
  page.waitForFunction = (predicate, argument, options = {}) => untilClock(page,
    () => page.evaluate(predicate, argument), options.timeout || 600000);

  const errors = [];

  page.on('pageerror', (error) => errors.push(error.message));

  return { context, page, errors };
}

/** Give in-flight browser messages and promise callbacks time to reach their handlers. */
async function settle(page)
{
  await new Promise((resolve) => setTimeout(resolve, 3));
  await page.evaluate(() => Promise.resolve());
}

/**
 * Move the paused clock in one-second steps. Run all frames when testing motion.
 * @param {import('playwright').Page} page Tab with the installed clock.
 * @param {number} milliseconds Virtual time to advance.
 * @param {boolean} [motion] Run animation frames between steps.
 */
async function advanceClock(page, milliseconds, motion = false)
{
  for (let left = milliseconds; left > 0;)
  {
    const step = Math.min(left, 1000);

    if (motion)
    {
      await page.clock.runFor(step);
    }
    else
    {
      await page.clock.fastForward(step);
    }

    await settle(page);
    left -= step;
  }
}

/**
 * Advance the browser clock until the condition holds. Include the display diagnostic on timeout.
 * @param {import('playwright').Page} page Tab under test.
 * @param {() => unknown} predicate Condition to check each second. It may return a promise.
 * @param {number} [milliseconds] Maximum virtual wait.
 */
async function untilClock(page, predicate, milliseconds = 600000)
{
  for (let elapsed = 0; elapsed <= milliseconds; elapsed += 1000)
  {
    if (await predicate())
    {
      return;
    }

    if (elapsed < milliseconds)
    {
      await advanceClock(page, 1000);
    }
  }

  assert.fail(`Timed out after ${milliseconds}ms of browser time. ${await page.locator('#help-last-error').textContent()}`);
}

/** Check that viewer-facing status text uses event language. Team names are outside this check. */
async function assertViewerCopy(page)
{
  //Event/team names are user data and may legitimately contain words such as API.
  const text = await page.evaluate(() => Array.from(document.querySelectorAll('#connection-label, .panel-title, .empty-state, .panel-footer'))
    .filter((element) => element.getClientRects().length).map((element) => element.innerText).join('\n'));
  assert.doesNotMatch(text, /\b(?:HTTP|API|server|queued|backoff|CORS|schema|endpoint)\b/i);
}

/** Check that a cleared timestamp has no value, tooltip, or accessible label. */
async function assertNoTimestamp(page, prefix)
{
  const timestamp = page.locator(`#${prefix}-updated-at`);
  assert.equal(await timestamp.evaluate((node) => node.hidden), true);
  assert.equal(await timestamp.textContent(), '');

  for (const attribute of ['datetime', 'title', 'aria-label'])
  {
    assert.equal(await timestamp.getAttribute(attribute), null);
  }
}

/** Check that the visible card timestamp has a machine-readable date. */
async function assertTimestamp(page, prefix)
{
  const timestamp = page.locator(`#${prefix}-updated-at`);
  assert.equal(await timestamp.evaluate((node) => node.hidden), false);
  assert.ok(Number.isFinite(Date.parse(await timestamp.getAttribute('datetime'))));
}

/**
 * Check both metric headings for matching names, fonts, and alignment.
 * @param {import('playwright').Page} page Tab under test.
 * @param {string[]} labels Expected titles in screen order.
 */
async function assertMetricHeading(page, labels)
{
  for (const selector of ['#rankings-heading th:last-child', '#rankings-track table:first-child thead th:last-child'])
  {
    const heading = page.locator(selector).first();
    assert.deepEqual(await heading.locator('.metric-heading-line').allTextContents(), labels);
    assert.deepEqual((await heading.getAttribute('aria-label')).split(',').map((label) => label.trim()), labels);
    assert.equal(await heading.evaluate((node) => getComputedStyle(node).textAlign), 'right');
    const sizes = await heading.locator('.metric-heading-line').evaluateAll((lines) => lines.map((line) => parseFloat(getComputedStyle(line).fontSize)));
    sizes.slice(1).forEach((size) => assert.ok(Math.abs(size / sizes[0] - .64) < .003, 'Secondary header lines use64% of the primary line font size.'));
  }

  /** Read layout boxes inside the page so the test can check line breaks and alignment. */
  const geometry = await page.locator('#rankings-heading th:last-child').evaluate((heading) =>
  {
    const box = heading.getBoundingClientRect();
    return { left: box.left, right: box.right, top: box.top, bottom: box.bottom,
      lines: Array.from(heading.querySelectorAll('.metric-heading-line'), (line) =>
      {
        const rect = line.getBoundingClientRect();
        const style = getComputedStyle(line);
        return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, display: style.display, align: style.textAlign };
      }) };
  });
  geometry.lines.forEach((line, index) =>
  {
    assert.equal(line.display, 'block');
    assert.equal(line.align, 'right');
    assert.ok((line.left >= geometry.left - 1) && (line.right <= geometry.right + 1) && (line.top >= geometry.top - 1) && (line.bottom <= geometry.bottom + 1));

    if (index)
    {
      assert.ok(line.top >= geometry.lines[index - 1].bottom - 1, 'Metric headings occupy separate non-overlapping lines.');
    }

    assert.ok(Math.abs(line.right - geometry.lines[0].right) < 1, 'Metric headings share the same right edge.');
  });
}

/**
 * Check one team's secondary metrics against the heading in the same table.
 * @param {import('playwright').Page} page Tab under test.
 * @param {string} team Team number used as the row key.
 * @param {string[]} values Expected secondary metric text in row order.
 */
async function assertMetricValues(page, team, values)
{
  const cell = page.locator(`#rankings-track table:first-child [data-key="${team}"] td:last-child`);
  assert.deepEqual(await cell.locator('.team-name').allTextContents(), values);
  const lines = await cell.evaluate((cell) =>
  {
    const base = parseFloat(getComputedStyle(cell).fontSize);
    return Array.from(cell.querySelectorAll('.team-name'), (line) =>
    {
      const style = getComputedStyle(line), rect = line.getBoundingClientRect();
      return { right: rect.right, top: rect.top, bottom: rect.bottom, align: style.textAlign,
        ratio: parseFloat(style.fontSize) / base, title: line.title };
    });
  });
  const header = await page.locator('#rankings-heading .metric-heading-line').first().boundingBox();
  lines.forEach((line, index) =>
  {
    assert.equal(line.align, 'right');
    assert.ok(Math.abs(line.right - header.x - header.width) < 1.1, 'Secondary values align with the metric header’s right edge.');
    assert.ok(Math.abs(line.ratio - .64) < .003, 'Secondary values use64% of the base metric-cell font size.');
    assert.ok(line.title.length > 0, 'Descriptions remain available as tooltips.');

    if (index)
    {
      assert.ok(line.top >= lines[index - 1].bottom - 1);
    }
  });
}

/** Read heights and screen positions from both cards for the layout checks. */
async function cardBands(page)
{
  return page.locator('.panel').evaluateAll((panels) => panels.map((panel) =>
  {
    /** Get the screen rectangle for one part of the current card. */
    const rect = (selector) => panel.querySelector(selector).getBoundingClientRect();

    const title = rect('.panel-title'), heading = rect('.table-heading'), table = rect('.table-heading > table');
    const footer = rect('.panel-footer'), viewport = rect('.table-viewport');
    return { title: title.height, heading: heading.height, table: table.height, footer: footer.height,
      viewportTop: viewport.top, viewportBottom: viewport.bottom,
      cells: Array.from(panel.querySelectorAll('.table-heading th'), (cell) => cell.getBoundingClientRect().height) };
  }));
}

/** Allow one pixel for rounding when matching the bands of two side-by-side cards. */
function assertSharedBands(bands)
{
  for (const name of ['title', 'heading', 'footer', 'viewportTop', 'viewportBottom'])
  {
    assert.ok(Math.abs(bands[0][name] - bands[1][name]) <= 1.1, `Side-by-side ${name} aligns: ${JSON.stringify(bands)}.`);
  }

  for (const band of bands)
  {
    assert.ok(Math.abs(band.table - band.heading) <= 1.1, 'Header tables fill the shared band, including alliance backgrounds.');
    band.cells.forEach((height) => assert.ok(Math.abs(height - band.table) <= 1.1));
  }
}

/** Read the request start times from the instrumented tab. */
async function audit(page)
{
  return page.evaluate(() => window.__qaFetchLog);
}

/** Record the browser time when each JSON body is ready so a card's timestamp can be checked. */
async function recordResponseTimes(page)
{
  await page.addInitScript(() =>
  {
    const original = window.fetch.bind(window);
    window.__qaBodyCompletions = [];

    /** Pass the real response to the page with its JSON reader wrapped. */
    window.fetch = (...args) => original(...args).then((response) =>
    {
      const parse = response.json.bind(response);

      /** Save the completion time for this route and return the original data. */
      response.json = async () =>
      {
        const body = await parse();
        window.__qaBodyCompletions.push({ path: new URL(String(args[0])).pathname, at: Date.now() });
        return body;
      };

      return response;
    });
  });
}

/** Assert that consecutive requests start at least the given number of milliseconds apart. */
function assertSpacing(log, minimum)
{
  for (let index = 1; index < log.length; index++)
  {
    assert.ok(log[index].at - log[index - 1].at >= minimum,
      `Queries must be spaced by ${minimum}ms: ${JSON.stringify(log.slice(index - 1, index + 1))}`);
  }
}

/** Run the selected browser checks in order and close the shared browser on exit. */
async function main()
{
  const filterText = process.env.PIT_TEST_FILTER;
  let filter;

  try
  {
    filter = filterText ? new RegExp(filterText, 'i') : null;
  }
  catch (error)
  {
    throw new Error(`Invalid PIT_TEST_FILTER ${JSON.stringify(filterText)}: ${error.message}`);
  }

  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
  let browser;

  /**
   * Run a matching case, launch the browser on first use, and record a pass only after all assertions finish.
   * @param {string} name Case title matched by PIT_TEST_FILTER.
   * @param {() => Promise<void>} operation Test case to run.
   */
  async function check(name, operation)
  {
    if (filter && !filter.test(name))
    {
      return;
    }

    if (!browser)
    {
      const { chromium } = loadPlaywright();
      fs.mkdirSync(SCREENSHOT_DIRECTORY, { recursive: true });
      browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
    }

    await operation();
    assertions.push(name);
    console.log(`PASS ${name}`);
  }

  try
  {
    /** Open the distribution file offline and check its empty panels, help dialog, and network log. */
    await check('No server means no data; Help opens locally; logos and pause control are removed', async () =>
    {
      const { context, page, errors } = await freshPage(browser);
      const remote = [];

      page.on('request', (request) =>
      {
        if (/^https?:/.test(request.url()))
        {
          remote.push(request.url());
        }
      });

      await page.goto(PAGE_URL);
      await page.waitForTimeout(200);
      assert.equal(await page.locator('#schedule-viewport').isVisible(), false);
      assert.equal(await page.locator('#rankings-viewport').isVisible(), false);
      assert.match(await page.locator('#connection-label').innerText(), /waiting for updates/i);
      assert.equal(await page.locator('#connection-detail').count(), 0);
      await assertViewerCopy(page);

      for (const prefix of ['schedule', 'rankings'])
      {
        await assertNoTimestamp(page, prefix);
        assert.equal(await page.locator(`#${prefix}-empty .empty-icon, #${prefix}-empty svg`).count(), 0);
      }

      await page.screenshot({ path: path.join(SCREENSHOT_DIRECTORY, 'qa-current-no-data-1920.png') });
      await page.setViewportSize({ width: 375, height: 667 });
      await advanceClock(page, 100, true);

      for (const prefix of ['schedule', 'rankings'])
      {
        assert.equal(await page.locator(`#${prefix}-empty .empty-icon, #${prefix}-empty svg`).count(), 0);
      }

      await page.screenshot({ path: path.join(SCREENSHOT_DIRECTORY, 'qa-current-no-data-375.png') });
      await page.setViewportSize({ width: 1920, height: 1080 });
      await advanceClock(page, 100, true);
      assert.equal(await page.locator('.brand, .brand-symbol, #pause-button').count(), 0);
      assert.equal(await page.locator('.page-footer, .panel-index').count(), 0);
      assert.equal(await page.locator('.toolbar #help-button').count(), 1);
      assert.equal(await page.getByRole('button', { name: 'Connection help', exact: true }).count(), 1);
      assert.equal(await page.locator('#schedule-scroll-state, #rankings-scroll-state').count(), 0);
      assert.doesNotMatch(await page.locator('body').innerText(), /Live data only|Scroll ready|All rows visible|Auto scroll|Scroll paused/i);
      const emptyFooters = await page.locator('.panel-footer').evaluateAll((footers) => footers.map((footer) => ({
        hidden: footer.hidden, height: footer.getBoundingClientRect().height, text: footer.textContent.trim()
      })));

      for (const footer of emptyFooters)
      {
        assert.equal(footer.hidden, true);
        assert.equal(footer.height, 0);
        assert.equal(footer.text, '');
      }

      await page.locator('#help-button').click();
      assert.equal(await page.locator('#help-dialog').evaluate((dialog) => dialog.open), true);
      assert.ok((await page.locator('#help-dialog').innerText()).length > 100);
      assert.match(await page.locator('#help-dialog').innerText(), /API|server|CORS/i);
      await page.screenshot({ path: path.join(SCREENSHOT_DIRECTORY, 'qa-current-help-1920.png') });
      await page.locator('#close-help').click();
      assert.equal(await page.locator('#help-dialog').evaluate((dialog) => dialog.open), false);
      await page.locator('#settings-button').click();
      await page.screenshot({ path: path.join(SCREENSHOT_DIRECTORY, 'qa-current-settings-1920.png') });
      await page.locator('#cancel-settings').click();
      await page.locator('#help-button').click();
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('#help-dialog').evaluate((dialog) => dialog.open), false);
      assert.deepEqual(remote, []);
      assert.deepEqual(errors, []);
      await page.screenshot({ path: path.join(SCREENSHOT_DIRECTORY, 'qa-disconnected-1920.png') });
      await context.close();
    });

    /** Enter and exit fullscreen through Settings using the same controls a volunteer sees. */
    await check('Settings gear is accessible and fullscreen is controlled inside its dialog', async () =>
    {
      const { context, page, errors } = await freshPage(browser);
      await page.goto(PAGE_URL);
      assert.equal(await page.getByRole('button', { name: 'Settings', exact: true }).count(), 1);
      assert.equal((await page.locator('#settings-button').textContent()).trim(), '');
      assert.equal(await page.locator('#settings-button svg').count(), 1);
      assert.equal(await page.locator('.toolbar #fullscreen-button').count(), 0);
      await page.locator('#settings-button').click();
      assert.equal(await page.locator('#settings-dialog #fullscreen-button').count(), 1);
      await page.locator('#fullscreen-button').click();
      await settle(page);
      await untilClock(page, () => page.evaluate(() => Boolean(document.fullscreenElement)), 5000);
      assert.equal(await page.evaluate(() => Boolean(document.fullscreenElement)), true);
      await untilClock(page, async () => /exit fullscreen/i.test(await page.locator('#fullscreen-button').innerText()), 5000);
      assert.match(await page.locator('#fullscreen-button').innerText(), /exit fullscreen/i);
      await page.locator('#fullscreen-button').click();
      await settle(page);
      await untilClock(page, () => page.evaluate(() => !document.fullscreenElement), 5000);
      assert.equal(await page.evaluate(() => Boolean(document.fullscreenElement)), false);
      await untilClock(page, async () => /enter fullscreen/i.test(await page.locator('#fullscreen-button').innerText()), 5000);
      assert.match(await page.locator('#fullscreen-button').innerText(), /enter fullscreen/i);
      assert.deepEqual(errors, []);
      await context.close();
    });

    /** Compare rendered rows with fixture values and inspect the log for detail requests. */
    await check('Read-only API loads schedule, rankings, scheduled times and escaped names', async () =>
    {
      const { context, page, errors } = await freshPage(browser);
      const data = fixtures(4, false);
      data.matches[0].matchState = 'AUTO';
      data.matches[3].finished = true;
      data.matches[3].matchState = 'REVIEW';
      const state = await mockApi(page, data);
      await page.goto(PAGE_URL);
      await configure(page);
      await waitForSchedule(page);
      await waitForRankings(page);
      assert.equal(await page.locator('#event-title').innerText(), 'API Verification Event');
      assert.ok((await page.locator('#rankings-track').textContent()).includes(MALICIOUS_NAME));
      assert.equal(await page.locator('#rankings-track img').count(), 0);
      assert.equal(await page.evaluate(() => window.__injected), undefined);
      assert.ok(!(await page.locator('#schedule-track .match-label').allTextContents()).includes('Q1'), 'Completed matches are excluded by default.');
      const expectedTime = await page.evaluate((timestamp) => new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(timestamp)), START + 2 * 300000);
      await page.waitForFunction((expected) => document.querySelector('[data-key="qual:Q2"] .match-time')?.textContent === expected, expectedTime, { timeout: 240000 });
      assert.equal(await page.locator('[data-key="qual:Q2"] .match-time').first().textContent(), expectedTime,
        'Only scheduledTime determines the schedule clock; brief.time is a different timestamp.');
      assert.equal(await page.locator('[data-key="qual:Q3"] .match-time').first().textContent(), '—', 'A private scheduled time remains unavailable.');
      await page.screenshot({ path: path.join(SCREENSHOT_DIRECTORY, 'qa-populated-1920.png') });
      await page.locator('#settings-button').click();
      await page.locator('#schedule-scope').selectOption('all');
      await page.locator('#settings-form button[type="submit"]').click();
      await waitForSchedule(page, 'Q1');

      for (const name of ['Q1', 'Q4'])
      {
        const row = page.locator(`#schedule-track [data-key="qual:${name}"]`).first();
        assert.ok(!(await row.getAttribute('class') || '').includes('active-match'));
        assert.equal(await row.locator('.row-note .note-long').textContent(), 'Finished',
          'Explicit finished:true takes precedence over contradictory active/scoring state strings.');
      }

      assert.ok(state.requests.some((request) => /\/matches\/\d+\/$/.test(request.url)), 'Schedule details must supply scheduled time.');
      assert.deepEqual(errors, []);
      await context.close();
    });

    /** Compare each public match state with its row text and both schedule filters. */
    await check('FTC Live 8.1 match states, surrogate slots and logical finals fields', async () =>
    {
      const { context, page, errors } = await freshPage(browser);
      const cases = [
        ['UNPLAYED', 'Scheduled'], ['AUTO', 'In progress'], ['TELEOP', 'In progress'],
        ['REVIEW', 'Under review'], ['SUBMITTED', 'Score submitted'], ['COMMITTED', 'Finished'],
        ['CANCELLED', 'Cancelled'], ['FUTURE_UNKNOWN_VALUE', '']
      ];
      const data = fixtures(cases.length);
      cases.forEach(([state], index) =>
      {
        data.matches[index].matchState = state;
        data.matches[index].finished = state === 'COMMITTED';
      });
      data.matches[0].red.isTeam2Surrogate = true;
      data.matches[0].blue.isTeam1Surrogate = true;
      data.matches[0].field = 1;
      data.matches[1].field = 2;
      data.matches[2].field = 1;
      data.playoffs[1].field = 0;
      await mockApi(page, data);
      await page.goto(PAGE_URL);
      await configure(page, { scope: 'all' });
      await waitForSchedule(page, 'Q1');
      const schedule = page.locator('#schedule-track table').first();

      for (const [index, [state, note]] of cases.entries())
      {
        const row = schedule.locator(`[data-key="qual:Q${index + 1}"]`);
        assert.deepEqual(await row.locator('.note-long').allTextContents(), note ? [note] : [], state);
        assert.equal((await row.getAttribute('class') || '').includes('active-match'), ['AUTO', 'TELEOP'].includes(state), state);
      }

      const surrogates = schedule.locator('[data-key="qual:Q1"] [data-surrogate]');
      assert.deepEqual(await surrogates.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label'))),
        ['Team 10002, surrogate', 'Team 10003, surrogate']);
      assert.match(await page.locator('#schedule-note').textContent(), /\* = surrogate/);
      assert.deepEqual(await schedule.locator('.active-match .field-name').allTextContents(), ['2', '1']);
      assert.equal(await schedule.locator('[data-key="qual:Q1"] .note-long').textContent(), 'Scheduled',
        'An earlier match can wait while later matches run on two fields.');
      await configure(page, { scope: 'remaining' });
      await waitForSchedule(page, 'Q1');
      assert.deepEqual(await schedule.locator('.match-label').allTextContents(), ['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q8']);
      data.matches[6].matchState = 'UNPLAYED';
      await waitForSchedule(page, 'Q7');
      assert.equal(await schedule.locator('[data-key="qual:Q7"] .note-long').textContent(), 'Scheduled');
      await configure(page, { phase: 'playoff', scope: 'all' });
      await waitForSchedule(page, 'M2');
      assert.equal(await schedule.locator('[data-key="playoff:M2"] .field-name').textContent(), 'TBD');
      assert.deepEqual(errors, []);
      await context.close();
    });

    /** Change only the server's metadata to exercise missed polls, resets, and manual selection. */
    await check('FTC Live 8.1 event stages follow server updates and allow reversals', async () =>
    {
      const { context, page, errors } = await freshPage(browser);
      const data = publishedViewFixtures();
      const qualifications = data.matches;
      data.matches = [];
      const state = await mockApi(page, data);
      const event = { ...makeEvent(), status: 'Future' };
      state.responses.set('/api/v1/events/test1/', { body: event });
      const activePath = '/api/v1/events/test1/matches/active/';
      const practice = { ...makeBrief(1), matchName: 'P1', finished: false, matchState: 'AUTO' };
      state.responses.set(activePath, { body: { matches: [practice] } });
      state.responses.set('/api/v1/events/test1/elim/alliances/', { status: 503, body: { errorCode: 'NOT_READY' } });
      await page.goto(PAGE_URL);
      await configure(page, { phase: 'auto', scope: 'all' });

      for (const stage of ['Future', 'Setup', 'Practice', 'UNKNOWN_TEST_STAGE', 'Qualifications', 'Alliance Selection', 'Playoffs', 'Archived', 'Qualifications'])
      {
        event.status = stage;

        if (stage === 'UNKNOWN_TEST_STAGE')
        {
          data.matches = qualifications;
        }

        const expectedStage = stage === 'UNKNOWN_TEST_STAGE' ? '' : stage;
        await page.waitForFunction((expected) => document.querySelector('#event-stage')?.textContent === expected, expectedStage);

        if ((stage === 'Future') || (stage === 'Setup'))
        {
          await untilClock(page, async () => /^0\b/.test(await page.locator('#schedule-count').textContent()));
          assert.equal(await page.locator('#schedule-viewport').isVisible(), false);
        }
        else if (stage === 'Practice')
        {
          await waitForSchedule(page, 'P1');
          assert.equal(await page.locator('#phase-label').textContent(), 'Loaded matches');
          state.responses.set(activePath, { body: { matches: [] } });
          await untilClock(page, () => page.locator('#schedule-viewport').isHidden());
          assert.equal(state.requests.filter((request) => /\/matches\/\d+\/$/.test(request.url)).length, 0);
        }
        else if (stage === 'Alliance Selection')
        {
          await untilClock(page, () => state.calls.has('/api/v1/events/test1/elim/alliances/'));
          await untilClock(page, () => page.locator('#schedule-viewport').isHidden());
        }
        else if (stage === 'Playoffs')
        {
          await waitForSchedule(page, 'M2');
        }
        else if (stage === 'Archived')
        {
          await waitForView(page, 'awards');
        }
        else
        {
          await waitForSchedule(page, 'Q2');
        }

        await waitForRankings(page);
      }

      await configure(page, { phase: 'awards' });
      await waitForView(page, 'awards');
      assert.equal(await page.locator('#event-stage').textContent(), 'Qualifications');
      event.status = 'UNRECOGNIZED_TEST_STAGE';
      await untilClock(page, async () => (await page.locator('#event-stage').textContent()) === '');
      await waitForView(page, 'awards');
      assert.deepEqual(errors, []);
      await context.close();
    });

    /** Break an archived event's higher-priority sources, then restore its presented awards. */
    await check('Archived Auto shows a valid fallback with its own timestamp and recovers to awards', async () =>
    {
      const eventPath = '/api/v1/events/test1/';
      const awardsPath = '/api/v2/events/test1/awards/';
      const playoffsPath = '/api/v2/events/test1/elims/';

      for (const brokenPlayoffs of [false, true])
      {
        const { context, page, errors } = await freshPage(browser);
        await recordResponseTimes(page);
        const data = completeQualifications(publishedViewFixtures());
        const state = await mockApi(page, data);
        state.responses.set(eventPath, { body: { ...makeEvent(), status: 'Archived' } });
        await page.goto(PAGE_URL);
        await configure(page, { phase: 'auto', scope: 'all' });
        await waitForView(page, 'awards');
        await waitForRankings(page);
        const originalStamp = await page.locator('#schedule-updated-at').getAttribute('datetime');

        state.responses.set(awardsPath, { body: { awards: 'invalid list' } });

        if (brokenPlayoffs)
        {
          state.responses.set(playoffsPath, { body: { matches: 'invalid list' } });
        }

        await waitForSchedule(page, brokenPlayoffs ? 'Q2' : 'M2');
        await untilClock(page, async () => await page.locator('#connection').getAttribute('data-state') === 'partial');
        const diagnostic = await page.locator('#help-last-error').textContent();
        assert.match(diagnostic, /awards/i);

        if (brokenPlayoffs)
        {
          assert.match(diagnostic, /playoffs/i);
        }

        const source = brokenPlayoffs ? eventPath + 'matches/' : playoffsPath;
        const updatedAt = await page.evaluate((path) => window.__qaBodyCompletions.filter((row) => row.path === path).at(-1).at, source);
        const fallbackStamp = await page.locator('#schedule-updated-at').getAttribute('datetime');
        assert.equal(Date.parse(fallbackStamp), updatedAt);
        assert.ok(Date.parse(fallbackStamp) > Date.parse(originalStamp));
        assert.equal(await page.locator('#rankings-viewport').isVisible(), true);

        if (!brokenPlayoffs)
        {
          assert.equal(state.calls.has(eventPath + 'matches/'), false);
        }

        state.responses.delete(awardsPath);
        await waitForView(page, 'awards');
        await untilClock(page, async () => await page.locator('#connection').getAttribute('data-state') === 'connected');
        assert.deepEqual(errors, []);
        await context.close();
      }
    });

    /** Keep returning HTTP 500 for awards while the next two polls receive different playoff schedules. */
    await check('Archived Auto respects each server cooldown and keeps fetching playoff changes after repeated HTTP 500s', async () =>
    {
      const { context, page, errors } = await freshPage(browser);
      const data = publishedViewFixtures();
      const state = await mockApi(page, data);
      const eventPath = '/api/v1/events/test1/';
      const awardsPath = '/api/v2/events/test1/awards/';
      const playoffsPath = '/api/v2/events/test1/elims/';
      state.responses.set(eventPath, { body: { ...makeEvent(), status: 'Archived' } });
      state.responses.set(awardsPath, { status: 500, body: { errorCode: 'UNKNOWN_ERROR' } });
      await page.goto(PAGE_URL);
      await configure(page, { phase: 'auto', scope: 'all' });
      await waitForSchedule(page, 'M2');
      await untilClock(page, async () => await page.locator('#connection').getAttribute('data-state') === 'partial');
      assert.match(await page.locator('#help-last-error').textContent(), /Awards:.*500/i);
      data.playoffs.push(makeBrief(7, 'playoff'));
      await waitForSchedule(page, 'M7');
      const failedIndexes = state.requests.flatMap((request, index) => request.url === awardsPath ? [index] : []);
      assert.equal(failedIndexes.length, 2, 'Both polls checked awards before falling back.');

      for (const [poll, index] of failedIndexes.entries())
      {
        const failure = state.requests[index];
        const next = state.requests[index + 1];
        assert.ok(next && (next.at - failure.at >= 30000), 'Every route waits for the shared HTTP 500 cooldown.');
        const afterFailure = state.requests.slice(index + 1, failedIndexes[poll + 1]);
        assert.ok(afterFailure.some((request) => request.url === playoffsPath), 'The published bracket is read before awards are retried.');
      }

      assert.equal(state.calls.has(eventPath + 'matches/'), false);
      assert.ok(state.calls.has(eventPath + 'rankings/'), 'A repeated awards error must allow healthy rankings to load.');
      assert.equal(await page.locator('#rankings-viewport').isVisible(), true);
      state.responses.delete(awardsPath);
      await waitForView(page, 'awards');
      await waitForRankings(page);
      await untilClock(page, async () => await page.locator('#connection').getAttribute('data-state') === 'connected');
      assert.deepEqual(errors, []);
      await context.close();
    });

    /** Verify access, missing-event, and rate-limit failures stop the search for other archived data. */
    await check('Archived Auto stops fallback on denied access, a missing event, and a shared rate limit', async () =>
    {
      for (const [status, errorCode, diagnostic] of [
        [403, 'UNAUTHORIZED', /denied/i], [404, 'NO_SUCH_EVENT', /unavailable/i], [429, 'TOO_MANY_REQUESTS', /limit/i]
      ])
      {
        const { context, page, errors } = await freshPage(browser);
        const state = await mockApi(page, publishedViewFixtures());
        state.responses.set('/api/v1/events/test1/', { body: { ...makeEvent(), status: 'Archived' } });
        const awardsPath = '/api/v2/events/test1/awards/';
        state.responses.set(awardsPath, { status, body: { errorCode } });
        await page.goto(PAGE_URL);
        await configure(page, { phase: 'auto', scope: 'all' });
        await untilClock(page, async () => diagnostic.test(await page.locator('#help-last-error').textContent()));
        assert.equal(await page.locator('#schedule-viewport').isVisible(), false);

        if (status === 429)
        {
          const count = state.requests.length;
          const startedAt = state.requests.find((request) => request.url === awardsPath).at;
          const now = await page.evaluate(() => Date.now());
          await advanceClock(page, Math.max(0, startedAt + 299000 - now));
          assert.equal(state.requests.length, count, 'The cooldown covers every route for this server.');
        }

        assert.equal(state.calls.has('/api/v2/events/test1/elims/'), false);
        assert.equal(state.calls.has('/api/v1/events/test1/matches/'), false);
        assert.deepEqual(errors, []);
        await context.close();
      }
    });

    /** Switch events while the archived poll is waiting for its last fallback source. */
    await check('Archived Auto retires a pending fallback and keeps polling the new event', async () =>
    {
      const { context, page, errors } = await freshPage(browser);
      const archivedData = fixtures(4);
      archivedData.playoffs = [];
      const archived = await mockApi(page, archivedData);
      const archivedPath = '/api/v1/events/test1/';
      archived.responses.set(archivedPath, { body: { ...makeEvent(), status: 'Archived' } });
      archived.delayScheduleMs = true;

      const server = 'http://second-ftc.test';
      const eventCode = 'second1';
      const currentData = fixtures(4);
      currentData.matches = [makeBrief(101)];
      const current = await mockApi(page, currentData, server, eventCode);
      const currentPath = '/api/v1/events/second1/';
      current.responses.set(currentPath, { body: { ...makeEvent(eventCode), status: 'Qualifications' } });

      await page.goto(PAGE_URL);
      await configure(page, { phase: 'auto' });
      await untilClock(page, () => Boolean(archived.releaseSchedule));
      assert.deepEqual(archived.requests.map((request) => request.url), [
        archivedPath, '/api/v2/events/test1/awards/', '/api/v2/events/test1/elims/', archivedPath + 'matches/'
      ]);
      const requestsBeforeSwitch = archived.requests.length;

      await configure(page, { server, event: eventCode, phase: 'auto' });
      archived.releaseSchedule();
      await waitForSchedule(page, 'Q101');
      await waitForRankings(page);
      currentData.matches = [makeBrief(102)];
      await waitForSchedule(page, 'Q102');
      assert.equal(await page.locator('#event-code').textContent(), eventCode);
      assert.equal(await page.locator('#event-stage').textContent(), 'Qualifications');
      assert.equal(archived.calls.has(archivedPath + 'rankings/'), false, 'Cancelling the fallback skips archived rankings.');
      assert.equal(archived.requests.length, requestsBeforeSwitch, 'The old connection must stay idle through the next poll.');
      assert.deepEqual(errors, []);
      await context.close();
    });

    /** A division-finals event can begin with a published bracket and no qualification list. */
    await check('FTC Live 8.1 cold start in division finals bypasses the qualification schedule', async () =>
    {
      const { context, page, errors } = await freshPage(browser);
      const data = fixtures(3);
      data.matches = [];
      const state = await mockApi(page, data);
      state.responses.set('/api/v1/events/test1/', { body: { ...makeEvent(), status: 'Playoffs', finals: true } });
      await page.goto(PAGE_URL);
      await configure(page, { phase: 'auto' });
      await waitForSchedule(page, 'M2');
      assert.equal(state.calls.has('/api/v1/events/test1/matches/'), false);
      assert.equal(await page.locator('#event-scope').textContent(), 'Division finals');
      data.playoffs = data.playoffs.filter((match) => match.matchName !== 'M2');
      await untilClock(page, async () => await page.locator('[data-key="playoff:M2"]').count() === 0);
      await waitForSchedule(page, 'M3');
      assert.deepEqual(errors, []);
      await context.close();
    });

    /** Complete a meet, archive it, and start a league tournament with standings from earlier meets. */
    await check('FTC Live 8.1 league meets stop at qualifications and league tournaments preserve the published rank', async () =>
    {
      const { context, page, errors } = await freshPage(browser);
      const data = completeQualifications(fixtures(3));
      const state = await mockApi(page, data);
      const event = { ...makeEvent(), status: 'Qualifications', type: 'League Meet' };
      state.responses.set('/api/v1/events/test1/', { body: event });
      await page.goto(PAGE_URL);
      await configure(page, { phase: 'auto', scope: 'all' });
      await waitForSchedule(page, 'Q1');
      event.status = 'Archived';
      await page.waitForFunction(() => document.querySelector('#event-stage').textContent === 'Archived');
      await waitForRankings(page);
      await untilClock(page, () => (state.calls.get('/api/v1/events/test1/matches/') || 0) >= 2);
      assert.deepEqual(await page.locator('#schedule-track table').first().locator('.match-label').allTextContents(), ['Q1', 'Q2', 'Q3']);
      assert.equal(state.requests.some((request) => /\/(?:elim|elims|awards)\//.test(request.url)), false);
      const code = 'tournament';
      const tournament = fixtures(3);
      tournament.rankings[0].ranking = 3;
      tournament.rankings[0].leagueRanking = 1;
      tournament.rankings[2].ranking = 1;
      tournament.rankings[2].leagueRanking = 3;
      const tournamentOrigin = 'http://league.test';
      const second = await mockApi(page, tournament, tournamentOrigin, code);
      second.responses.set('/api/v1/events/tournament/', { body: {
          ...makeEvent(code), status: 'Qualifications', type: 'League Tournament', division: 1
        } });
      await configure(page, { server: tournamentOrigin, event: code, phase: 'auto' });
      await waitForRankings(page);
      const standings = page.locator('#rankings-track table').first();
      await untilClock(page, async () => await standings.locator('[data-key="10001"] .rank-number').textContent() === '3');
      assert.equal(await standings.locator('tbody tr').first().getAttribute('data-key'), '10003');
      assert.equal(await page.locator('#event-scope').textContent(), 'Division 1');
      assert.deepEqual(errors, []);
      await context.close();
    });

    /** Reload the page and inspect all storage values for the test key. */
    await check('Optional API keys stay in tab memory and are never stored with preferences', async () =>
    {
      const { context, page } = await freshPage(browser);
      const state = await mockApi(page, fixtures(4));
      const testKey = 'test-session-only-api-key';
      await page.goto(PAGE_URL);
      await configure(page, { apiKey: testKey });
      await waitForSchedule(page);
      assert.ok(state.requests.some((request) => request.headers.authorization === testKey));
      const saved = await page.evaluate(() => Object.values(localStorage).join('\n'));
      assert.ok(!saved.includes(testKey));
      assert.ok(saved.includes(SERVER), 'Non-secret connection preferences are saved.');
      state.requests.length = 0;
      await page.reload();
      await waitForSchedule(page);
      assert.ok(state.requests.length > 0);
      assert.ok(state.requests.every((request) => !request.headers.authorization), 'Reloading loses the session key.');
      await context.close();
    });

    /** Check both settings actions when only the scoring server port changes. */
    await check('API key origin binding protects discovery and Save after a server change', async () =>
    {
      const { context, page } = await freshPage(browser);
      const otherOrigin = SERVER + ':8080';
      const first = await mockApi(page, fixtures(4));
      const other = await mockApi(page, fixtures(4), otherOrigin);
      const firstKey = 'first-origin-test-key';
      await page.goto(PAGE_URL);
      await configure(page, { apiKey: firstKey });
      await waitForSchedule(page);

      await page.locator('#settings-button').click();
      await page.locator('#server-url').fill(otherOrigin);
      assert.ok(await page.locator('#api-key-input').evaluate((input) => input.value === ''),
        'Changing the origin clears the key field immediately.');
      await page.locator('#cancel-settings').click();

      await page.locator('#settings-button').click();
      //A form value can change without an input event. Both actions must check the submitted address.
      await page.locator('#server-url').evaluate((input, address) =>
      {
        input.value = address;
      }, otherOrigin);
      await page.locator('#load-events').click();
      await untilClock(page, () => page.locator('#load-events').isEnabled());
      assert.ok(other.requests.some((request) => request.url === '/api/v1/events/'), 'Discovery reached the new origin.');
      assert.ok(other.requests.every((request) => !request.headers.authorization), 'Discovery uses no inherited key.');
      await page.locator('#cancel-settings').click();

      await page.locator('#settings-button').click();
      await page.locator('#load-events').click();
      await untilClock(page, () => page.locator('#load-events').isEnabled());
      assert.ok(first.requests.some((request) => (request.url === '/api/v1/events/') && (request.headers.authorization === firstKey)),
        'Cancelling a server edit keeps the key for the active connection.');
      await page.locator('#server-url').evaluate((input, address) =>
      {
        input.value = address;
      }, otherOrigin);
      await page.locator('#settings-form button[type="submit"]').click();
      await waitForSchedule(page);
      assert.ok(other.requests.some((request) => request.url.endsWith('/matches/')), 'Save connected the display to the new origin.');
      assert.ok(other.requests.every((request) => !request.headers.authorization), 'The new connection uses no inherited key.');
      await context.close();
    });

    /** Keep a key across event changes and use a replacement only at its own origin. */
    await check('API key origin binding retains same-origin keys and accepts a key for the new origin', async () =>
    {
      const { context, page } = await freshPage(browser);
      const otherOrigin = SERVER + ':8080';
      const eventCode = 'test2';
      const data = fixtures(4);
      const first = await mockApi(page, data);
      const other = await mockApi(page, fixtures(4), otherOrigin, eventCode);
      const eventPath = '/api/v1/events/' + eventCode + '/';
      first.responses.set(eventPath, { body: makeEvent(eventCode) });
      first.responses.set(eventPath + 'matches/', { body: { matches: data.matches } });
      first.responses.set(eventPath + 'rankings/', { body: { rankingList: data.rankings } });
      const firstKey = 'first-origin-test-key';
      const otherKey = 'second-origin-test-key';
      await page.goto(PAGE_URL);
      await configure(page, { apiKey: firstKey });
      await waitForSchedule(page);

      await configure(page, { server: 'http://FTC.TEST:80/', event: eventCode });
      await waitForSchedule(page);
      assert.ok(first.requests.some((request) => (request.url === eventPath) && (request.headers.authorization === firstKey)),
        'The same origin retains its key across events and equivalent URL spellings.');

      await page.locator('#settings-button').click();
      await page.locator('#server-url').fill(otherOrigin);
      await page.locator('#api-key-input').fill(otherKey);
      await page.locator('#load-events').click();
      await untilClock(page, () => page.locator('#load-events').isEnabled());
      await page.locator('#settings-form button[type="submit"]').click();
      await waitForSchedule(page);
      assert.ok(other.requests.some((request) => request.url === '/api/v1/events/'), 'A discovery request reached the new origin.');
      assert.ok(other.requests.some((request) => request.url === eventPath + 'matches/'), 'The saved settings reached the new event.');
      assert.ok(other.requests.every((request) => request.headers.authorization === otherKey),
        'Discovery and event requests both use the key entered for the new origin.');

      const priorCount = first.requests.length;
      await configure(page, { server: SERVER });
      await waitForSchedule(page);
      const afterReturn = first.requests.slice(priorCount);
      assert.ok(afterReturn.some((request) => request.url.endsWith('/matches/')), 'The original server received a new poll.');
      assert.ok(afterReturn.every((request) => request.headers.authorization !== otherKey), 'The replacement key stays at its own origin.');

      const freshKey = 'fresh-origin-test-key';
      const beforeEdit = other.requests.length;
      await page.locator('#settings-button').click();
      await page.locator('#api-key-input').fill(firstKey);
      const address = page.locator('#server-url');
      await address.focus();
      await address.evaluate((input, server) =>
      {
        input.value = server;
      }, otherOrigin);
      const keyInput = page.locator('#api-key-input');
      await keyInput.focus();
      await keyInput.pressSequentially(freshKey);
      await page.locator('#load-events').click();
      await untilClock(page, () => page.locator('#load-events').isEnabled());
      await page.locator('#event-input').fill(eventCode);
      await page.locator('#settings-form button[type="submit"]').click();
      await waitForSchedule(page);
      const afterEdit = other.requests.slice(beforeEdit);
      assert.ok(afterEdit.some((request) => request.url === '/api/v1/events/'), 'Discovery used the silently changed address.');
      assert.ok(afterEdit.some((request) => request.url === eventPath + 'matches/'), 'Save connected to the silently changed address.');
      assert.ok(afterEdit.every((request) => request.headers.authorization === freshKey),
        'A key typed after the address change is used in full for that origin.');
      await context.close();
    });

    /** Try each denied-key response, then reconnect with an accepted key. */
    await check('Swagger denied authorization uses the raw key and recovers without storing it', async () =>
    {
      for (const status of [401, 403])
      {
        const { context, page, errors } = await freshPage(browser);
        const state = await mockApi(page, fixtures(4));
        const apiKey = 'rejected-test-key';
        state.responses.set('/api/v1/events/test1/', { status, body: { errorCode: 'NO_PERMS', message: 'Access denied' } });
        await page.goto(PAGE_URL);
        await configure(page, { apiKey });
        await untilClock(page, async () => /denied/i.test(await page.locator('#help-last-error').textContent()));
        assert.equal(state.requests[0].headers.authorization, apiKey, 'Authorization contains the raw key without a Bearer prefix.');

        for (const prefix of ['schedule', 'rankings'])
        {
          assert.equal(await page.locator(`#${prefix}-viewport`).isVisible(), false);
          await assertNoTimestamp(page, prefix);
        }

        assert.ok(!(await page.evaluate(() => Object.values(localStorage).join('\n'))).includes(apiKey));
        assert.ok(!(await page.locator('body').innerText()).includes(apiKey));
        state.responses.clear();
        await page.evaluate(() => window.dispatchEvent(new Event('online')));
        await waitForSchedule(page);
        await waitForRankings(page);
        assertSpacing(await audit(page), 10000);
        assert.deepEqual(errors, []);
        await context.close();
      }
    });

    /** Exercise the event picker with an empty form, invalid inputs, and denied access. */
    await check('Settings discovery handles available and denied events and validates input before connecting', async () =>
    {
      const { context, page, errors } = await freshPage(browser);
      const state = await mockApi(page, fixtures(4));
      await page.goto(PAGE_URL);
      await page.locator('#settings-button').click();
      await page.locator('#server-url').fill(SERVER);
      await page.locator('#load-events').click();
      await untilClock(page, () => page.locator('#event-options option').count().then((count) => count === 1));
      assert.equal(await page.locator('#event-options option').first().getAttribute('value'), EVENT_CODE);
      assert.equal(await page.locator('#event-input').inputValue(), EVENT_CODE, 'A sole available event fills an empty event selection.');
      assert.match(await page.locator('#event-hint').textContent(), /1 event.*found/i);
      state.responses.set('/api/v1/events/', { status: 403, body: { errorCode: 'NO_PERMS', message: 'Access denied' } });
      await page.locator('#load-events').click();
      await untilClock(page, async () => /denied/i.test(await page.locator('#event-hint').textContent()));
      assert.equal(await page.locator('#settings-dialog').evaluate((dialog) => dialog.open), true);
      assert.equal(await page.locator('#schedule-viewport').isVisible(), false);
      const requestCount = state.requests.length;
      await page.locator('#timezone-input').fill('Not/A_Timezone');
      await page.locator('#settings-form button[type="submit"]').click();
      assert.equal(await page.locator('#settings-dialog').evaluate((dialog) => dialog.open), true);
      assert.equal(await page.locator('#settings-message').isVisible(), true);
      await page.locator('#timezone-input').fill('');
      await page.locator('#server-url').fill('ftp://ftc.test');
      await page.locator('#settings-form button[type="submit"]').click();
      assert.equal(await page.locator('#settings-dialog').evaluate((dialog) => dialog.open), true);
      assert.match(await page.locator('#settings-message').textContent(), /http/i);
      assert.equal(state.requests.length, requestCount, 'Invalid Settings never begin API traffic.');
      state.responses.clear();
      await configure(page);
      await waitForSchedule(page);
      await waitForRankings(page);
      assertSpacing(await audit(page), 10000);
      assert.deepEqual(errors, []);
      await context.close();
    });

    /** Advance the clock to either side of the shortest legal retry time. */
    await check('HTTP 429 honors Retry-After and the ten-second minimum', async () =>
    {
      for (const scenario of [{ header: '1', queryInterval: 10 }, { header: '0', queryInterval: 15 }])
      {
        const { context, page } = await freshPage(browser);
        const state = await mockApi(page, fixtures(4));
        state.mode = 'rate-limit';
        state.retryAfter = scenario.header;
        await page.goto(PAGE_URL);
        await configure(page, { queryInterval: scenario.queryInterval });
        await page.waitForFunction(() => /limit/i.test(document.getElementById('help-last-error').textContent));
        await assertViewerCopy(page);
        await page.waitForTimeout(5200);
        assert.equal(state.requests.length, 1, 'The server waiting period must suppress all retries.');
        await waitForSchedule(page);
        const starts = await audit(page);
        assertSpacing(starts, scenario.queryInterval * 1000);
        const delay = starts[1].at - state.rateAt;
        assert.ok(delay >= 10000, 'The retry waits at least ten seconds after the rate-limit response.');
        assert.ok(delay < 300000, 'A readable nonnegative Retry-After is clamped to pacing rather than the inaccessible-header fallback.');
        await context.close();
      }
    });

    /** Measure the track before and after the reading delay, pointer movement, and a refresh. */
    await check('Scrolling moves after its reading pause, pauses and survives refresh', async () =>
    {
      const { context, page, errors } = await freshPage(browser);
      const state = await mockApi(page, fixtures(45));
      await page.goto(PAGE_URL);
      await configure(page);
      await waitForSchedule(page);
      await waitForRankings(page);
      await page.mouse.move(5, 5);
      await page.waitForTimeout(4600);
      const before = await trackOffset(page, 'schedule');
      await page.waitForTimeout(1100);
      const after = await trackOffset(page, 'schedule');
      assert.ok(after > before + 5, `Schedule should move upward: ${before} -> ${after}.`);
      const callsBefore = state.calls.get(`/api/v1/events/${EVENT_CODE}/matches/`) || 0;
      await page.waitForFunction(() => true);
      await untilClock(page, () => (state.calls.get(`/api/v1/events/${EVENT_CODE}/matches/`) || 0) > callsBefore);
      assert.ok((state.calls.get(`/api/v1/events/${EVENT_CODE}/matches/`) || 0) > callsBefore, 'Polling continues while scrolling.');
      assert.ok(await trackOffset(page, 'schedule') > after, 'A successful refresh must not reset the scroll position.');
      await page.locator('#schedule-viewport').focus();
      await advanceClock(page, 100, true);
      const stopped = await trackOffset(page, 'schedule');
      await page.waitForTimeout(500);
      assert.ok(Math.abs(await trackOffset(page, 'schedule') - stopped) < 2, 'Pause freezes the reading position.');
      assert.deepEqual(errors, []);
      await context.close();
    });

    /** Fail only the rankings request and watch both cards on recovery. */
    await check('Partial rankings failure clears rankings while preserving schedule, then recovers', async () =>
    {
      const { context, page } = await freshPage(browser);
      const state = await mockApi(page);
      await page.goto(PAGE_URL);
      await configure(page);
      await waitForRankings(page);
      state.mode = 'ranking-failure';
      await page.waitForFunction(() => document.getElementById('rankings-viewport').hidden, null, { timeout: 240000 });
      assert.equal(await page.locator('#schedule-viewport').isVisible(), true);
      assert.ok(!(await page.locator('#rankings-track').textContent()).includes('10001'));
      await settle(page);
      assert.equal(await page.locator('#rankings-empty h3').textContent(), 'No data');
      assert.equal(await page.locator('#rankings-empty p').evaluate((paragraph) => paragraph.hidden), true);
      assert.equal(await page.locator('#rankings-empty .empty-icon, #rankings-empty svg').count(), 0);
      await assertNoTimestamp(page, 'rankings');
      assert.equal(await page.locator('#rankings-note').textContent(), '');
      await assertViewerCopy(page);
      assert.match(await page.locator('#help-last-error').textContent(), /500/);
      state.mode = 'ok';
      await waitForRankings(page);
      await context.close();
    });

    /** Change a row as the two scroll copies meet and measure the anchor before and after. */
    await check('Changed rows preserve the virtual scroll position across the duplicated loop seam', async () =>
    {
      const { context, page } = await freshPage(browser);
      const state = await mockApi(page, fixtures(18));
      await page.goto(PAGE_URL);
      await configure(page, { speed: 20 });
      await waitForSchedule(page);
      await waitForRankings(page);
      await page.mouse.move(5, 5);
      await advanceClock(page, 4100, true);
      const geometry = await page.locator('#schedule-viewport').evaluate((viewport) => ({
        primaryHeight: viewport.firstElementChild.firstElementChild.getBoundingClientRect().height,
        viewportHeight: viewport.clientHeight
      }));
      assert.ok(geometry.primaryHeight > geometry.viewportHeight, 'The seam regression needs overflowing content.');
      const seamStart = geometry.primaryHeight - geometry.viewportHeight;
      const target = seamStart + Math.min(100, geometry.viewportHeight / 4);

      for (let attempt = 0; (attempt < 200) && (await trackOffset(page, 'schedule') < target); attempt++)
      {
        await advanceClock(page, 250, true);
      }

      let previousOffset = await trackOffset(page, 'schedule');
      assert.ok(previousOffset > seamStart + 20, `The test must reach the virtual seam, not native scroll bounds: ${previousOffset} > ${seamStart}.`);
      state.data.matches[5].red.team1 = 22000;
      let refreshed = false;

      for (let attempt = 0; attempt < 35; attempt++)
      {
        await advanceClock(page, 1000, true);
        const currentOffset = await trackOffset(page, 'schedule');
        assert.ok(currentOffset >= previousOffset - 3, `A changed-data refresh must not jump backward at the seam: ${previousOffset} -> ${currentOffset}.`);
        previousOffset = currentOffset;
        refreshed = (await page.locator('#schedule-track').textContent()).includes('22000');

        if (refreshed)
        {
          break;
        }
      }

      assert.ok(refreshed, 'The changed API row must be rendered during the seam test.');
      await context.close();
    });

    /** Interrupt a working server, inspect both empty panels, and restore connectivity. */
    await check('Connection interruption clears all rows and reconnects without sample data', async () =>
    {
      const { context, page } = await freshPage(browser);
      const state = await mockApi(page);
      await page.goto(PAGE_URL);
      await configure(page);
      await waitForSchedule(page);
      await waitForRankings(page);
      state.mode = 'offline';
      await page.waitForFunction(() => document.getElementById('schedule-viewport').hidden &&
        document.getElementById('rankings-viewport').hidden, null, { timeout: 600000 });
      assert.ok(!(await page.locator('#schedule-track').textContent()).includes('Q2'));
      assert.ok(!(await page.locator('#rankings-track').textContent()).includes('10001'));
      await settle(page);

      for (const prefix of ['schedule', 'rankings'])
      {
        assert.equal(await page.locator(`#${prefix}-empty h3`).textContent(), 'No data');
        assert.equal(await page.locator(`#${prefix}-empty p`).evaluate((paragraph) => paragraph.hidden), true);
        assert.equal(await page.locator(`#${prefix}-empty .empty-icon, #${prefix}-empty svg`).count(), 0);
        await assertNoTimestamp(page, prefix);
        assert.equal(await page.locator(`#${prefix}-note`).textContent(), '');
      }

      await assertViewerCopy(page);
      assert.match(await page.locator('#help-last-error').textContent(), /Cannot read FTC Live/i);
      state.mode = 'ok';
      await waitForSchedule(page);
      await waitForRankings(page);
      await context.close();
    });

    /** Send wrong collection types and inspect the affected cards and Help. */
    await check('Malformed API responses produce empty affected panels', async () =>
    {
      const { context, page, errors } = await freshPage(browser);
      const state = await mockApi(page);
      state.mode = 'malformed';
      await page.goto(PAGE_URL);
      await configure(page);
      await advanceClock(page, 25000);
      assert.equal(await page.locator('#schedule-viewport').isVisible(), false);
      assert.equal(await page.locator('#rankings-viewport').isVisible(), false);
      assert.deepEqual(errors, []);
      await context.close();
    });

    /** Hold the first server's reply until after selecting the second server. */
    await check('Changing servers cancels or ignores responses from the previous configuration', async () =>
    {
      const { context, page, errors } = await freshPage(browser);
      const old = await mockApi(page);
      old.delayScheduleMs = 1800;
      const secondData = fixtures(8);
      secondData.matches = secondData.matches.map((row) => ({ ...row, matchNumber: row.matchNumber + 100, matchName: `Q${row.matchNumber + 100}` }));
      await mockApi(page, secondData, 'http://second-ftc.test', 'second1');
      await page.goto(PAGE_URL);
      await configure(page);

      for (let attempt = 0; (attempt < 100) && !old.requests.some((request) => request.url.endsWith('/matches/')); attempt++)
      {
        await advanceClock(page, 250);
      }

      assert.ok(old.requests.some((request) => request.url.endsWith('/matches/')), 'The old schedule request must be in flight.');
      await configure(page, { server: 'http://second-ftc.test', event: 'second1' });
      old.releaseSchedule();
      await waitForSchedule(page, 'Q102');
      await page.waitForTimeout(1900);
      assert.equal(await page.locator('#event-title').innerText(), 'Second API Event');
      assert.ok((await page.locator('#schedule-track').innerText()).includes('Q102'));
      assert.ok(!(await page.locator('#schedule-track').innerText()).includes('Q2\n'));
      assert.deepEqual(errors, []);
      await context.close();
    });

    /** Load saved settings from both storage formats and inspect the selected option. */
    await check('Phase-mode migration preserves explicit new modes and legacy playoff override', async () =>
    {
      for (const scenario of [
        { saved: {}, expected: 'auto' },
        { saved: { phase: 'qual' }, expected: 'auto' },
        { saved: { phase: 'playoff' }, expected: 'playoff' },
        { saved: { phaseMode: 'qual', phase: 'playoff' }, expected: 'qual' },
        { saved: { phaseMode: 'playoff', phase: 'qual' }, expected: 'playoff' },
        { saved: { phaseMode: 'auto', phase: 'playoff' }, expected: 'auto' },
        { saved: { phaseMode: 'alliances', phase: 'playoff' }, expected: 'alliances' },
        { saved: { phaseMode: 'awards', phase: 'qual' }, expected: 'awards' }
      ])
      {
        const { context, page, errors } = await freshPage(browser);

        await page.addInitScript((saved) => localStorage.setItem('ftc-pit-display-v1', JSON.stringify(saved)), scenario.saved);

        await page.goto(PAGE_URL);
        await page.locator('#settings-button').click();
        assert.equal(await page.locator('#phase-input').inputValue(), scenario.expected, JSON.stringify(scenario.saved));
        assert.deepEqual(await audit(page), [], 'Reading/migrating empty connection preferences makes no API requests.');
        assert.deepEqual(errors, []);
        await context.close();
      }
    });

    /** Select each schedule and check outgoing endpoints and saved settings. */
    await check('Manual phase modes route and persist without requiring undocumented stage fields', async () =>
    {
      for (const phase of ['qual', 'playoff'])
      {
        const { context, page, errors } = await freshPage(browser);
        const state = await mockApi(page, fixtures(4));
        await page.goto(PAGE_URL);
        await configure(page, { phase });
        await waitForSchedule(page, phase === 'qual' ? 'Q2' : 'M2');
        await waitForRankings(page);
        assert.equal(await page.locator('#phase-label').textContent(), phase === 'qual' ? 'Qualifications' : 'Playoffs');
        assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('ftc-pit-display-v1')).phaseMode), phase);
        assert.ok(state.requests.some((request) => request.url === (phase === 'qual' ? '/api/v1/events/test1/matches/' : '/api/v2/events/test1/elims/')));
        assert.ok(!state.requests.some((request) => request.url === (phase === 'qual' ? '/api/v2/events/test1/elims/' : '/api/v1/events/test1/matches/')));
        assertSpacing(await audit(page), 10000);
        assert.equal(await page.evaluate(() => window.__qaMaxActive), 1);
        await page.locator('#settings-button').click();
        assert.equal(await page.locator('#phase-input').inputValue(), phase);
        assert.deepEqual(errors, []);
        await context.close();
      }
    });

    /** Supply partly played and empty lists beside a published bracket, then inspect the chosen view. */
    await check('Auto does not advance from an early bracket, empty list or inferred completion', async () =>
    {
      for (const kind of ['unfinished', 'empty', 'false-terminal', 'missing-terminal'])
      {
        const { context, page, errors } = await freshPage(browser);
        const data = fixtures(4);

        if (kind === 'empty')
        {
          data.matches = [];
        }

        if (kind.endsWith('terminal'))
        {
          data.matches.forEach((match) =>
          {
            match.matchState = 'COMMITTED';

            if (kind === 'false-terminal')
            {
              match.finished = false;
            }
            else
            {
              delete match.finished;
            }
          });
        }

        const state = await mockApi(page, data);
        await page.goto(PAGE_URL);
        await configure(page, { phase: 'auto' });
        await waitForRankings(page);
        await untilClock(page, () => (state.calls.get('/api/v1/events/test1/matches/') || 0) >= 2, 120000);
        assert.equal(await page.locator('#phase-label').textContent(), 'Qualifications', kind);
        assert.equal(state.requests.filter((request) => request.url === '/api/v2/events/test1/elims/').length, 0, kind);

        if (kind === 'false-terminal')
        {
          assert.equal(await page.locator('#schedule-viewport').isVisible(), true);
          assert.deepEqual(await page.locator('#schedule-track table').first().locator('.match-label').allTextContents(), ['Q1', 'Q2', 'Q3', 'Q4'],
            'Explicit finished:false remains visible despite a terminal-looking optional state string.');
        }

        assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('ftc-pit-display-v1')).phaseMode), 'auto');
        assert.deepEqual(errors, []);
        await context.close();
      }
    });

    /** Load a completed qualification list, change display settings, and reconnect mid-event. */
    await check('Auto startup selects a published next schedule and preserves stage across presentation saves and reconnect', async () =>
    {
      const { context, page, errors } = await freshPage(browser);
      const data = completeQualifications(fixtures(4));
      data.playoffs.forEach((match) =>
      {
        match.finished = false;
        match.matchState = 'UNPLAYED';
      });
      const state = await mockApi(page, data);
      await page.goto(PAGE_URL);
      await configure(page, { phase: 'auto' });
      await waitForSchedule(page, 'M1');
      await waitForRankings(page);
      assert.equal(await page.locator('#phase-label').textContent(), 'Playoffs');
      assert.equal(await page.locator('#schedule-track .active-match').count(), 0, 'Published unstarted playoffs are never labelled in progress.');
      const before = state.requests.length;
      const stamps = await page.locator('.panel-updated').evaluateAll((nodes) => nodes.map((node) => node.dateTime));
      await page.locator('#settings-button').click();
      assert.equal(await page.locator('#phase-input').inputValue(), 'auto');
      await page.locator('#game-profile-input').selectOption('generic');
      await page.locator('#schedule-scope').selectOption('all');
      await page.locator('#timezone-input').fill('Pacific/Honolulu');
      await page.locator('#settings-form button[type="submit"]').click();
      await settle(page);
      assert.equal(await page.locator('#phase-label').textContent(), 'Playoffs');
      assert.deepEqual(await page.locator('.panel-updated').evaluateAll((nodes) => nodes.map((node) => node.dateTime)), stamps);
      assert.equal(state.requests.length, before);
      const qualificationCalls = state.calls.get('/api/v1/events/test1/matches/');
      data.matches.forEach((match) =>
      {
        match.finished = false;
        match.matchState = 'UNPLAYED';
      });
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await waitForSchedule(page, 'M1');
      await waitForRankings(page);
      assert.equal(state.calls.get('/api/v1/events/test1/matches/'), qualificationCalls, 'Same-event Auto reconnect keeps confirmed playoffs sticky.');
      const playoffCalls = state.calls.get('/api/v2/events/test1/elims/');
      await configure(page, { phase: 'qual' });
      await waitForSchedule(page);
      assert.equal(await page.locator('#phase-label').textContent(), 'Qualifications');
      assert.equal(state.calls.get('/api/v2/events/test1/elims/'), playoffCalls, 'Manual qualifications override never probes the next schedule.');
      completeQualifications(data);
      await configure(page, { phase: 'auto' });
      await waitForSchedule(page, 'M1');
      const next = await mockApi(page, fixtures(4), SERVER, 'second1');
      await configure(page, { phase: 'auto', event: 'second1' });
      await waitForSchedule(page);
      assert.equal(await page.locator('#phase-label').textContent(), 'Qualifications', 'Changing events resets the Auto selection.');
      assert.equal(next.requests.filter((request) => request.url.endsWith('/elims/')).length, 0);
      assertSpacing(await audit(page), 10000);
      assert.equal(await page.evaluate(() => window.__qaMaxActive), 1);
      assert.deepEqual(errors, []);
      await context.close();
    });

    /** Publish the first playoff round after a poll with no bracket. */
    await check('Auto retains valid qualifications for unpublished playoffs then advances when published', async () =>
    {
      for (const unpublished of ['empty', '404'])
      {
        const { context, page, errors } = await freshPage(browser);
        const data = completeQualifications(fixtures(4));
        const published = data.playoffs;
        const state = await mockApi(page, data);

        if (unpublished === 'empty')
        {
          data.playoffs = [];
        }
        else
        {
          state.elimsStatus = 404;
        }

        await page.goto(PAGE_URL);
        await configure(page, { phase: 'auto', scope: 'all' });
        await waitForSchedule(page);
        await waitForRankings(page);
        await untilClock(page, () => state.requests.some((request) => request.url === '/api/v2/events/test1/elims/'));
        await settle(page);
        assert.equal(await page.locator('#phase-label').textContent(), 'Qualifications');
        assert.equal(await page.locator('#schedule-viewport').isVisible(), true);
        assert.equal(await page.locator('#rankings-viewport').isVisible(), true);
        data.playoffs = published;
        state.elimsStatus = null;
        await waitForSchedule(page, 'M2');
        assert.equal(await page.locator('#phase-label').textContent(), 'Playoffs');
        assert.deepEqual(errors, []);
        await context.close();
      }
    });

    /** Hold a qualification detail during the switch to playoff identifiers. */
    await check('Auto transition cancels queued qualification hydration and uses official playoff details', async () =>
    {
      const { context, page, errors } = await freshPage(browser);
      const data = fixtures(4, false);
      const state = await mockApi(page, data);
      state.qualDetailBase = START + 3600000;
      await page.goto(PAGE_URL);
      await configure(page, { phase: 'auto' });
      await waitForSchedule(page);
      await waitForRankings(page);
      await untilClock(page, () => state.requests.some((request) => request.url === '/api/v1/events/test1/matches/2/'));
      await advanceClock(page, 1000);
      completeQualifications(data);
      await waitForSchedule(page, 'M2');
      assert.equal(state.requests.filter((request) => request.url === '/api/v1/events/test1/matches/3/').length, 0, 'Queued old-phase detail work is aborted before fetching.');
      const expected = await page.evaluate((timestamp) => new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(timestamp)), START + 600000);
      await page.waitForFunction((value) => document.querySelector('[data-key="playoff:M2"] .match-time')?.textContent === value, expected);
      assert.equal(await page.locator('#schedule-track [data-key^="qual:"]').count(), 0);
      assert.ok(state.requests.some((request) => /\/api\/(?:\d{4}\/)?v2\/events\/test1\/elims\/m2\/$/.test(request.url)));
      assert.ok(!state.requests.some((request) => /\/matches\/M\d+\/$/i.test(request.url)));
      assertSpacing(await audit(page), 10000);
      assert.equal(await page.evaluate(() => window.__qaMaxActive), 1);
      assert.deepEqual(errors, []);
      await context.close();
    });

    /** Make the next-stage query fail and inspect retry spacing and the current panel. */
    await check('Auto optional-probe failures honor shared backoff without an invented transition', async () =>
    {
      for (const kind of ['server', 'network'])
      {
        const { context, page, errors } = await freshPage(browser);
        const state = await mockApi(page, completeQualifications(fixtures(4)));

        if (kind === 'server')
        {
          state.elimsStatus = 500;
        }
        else
        {
          state.elimsNetworkFailure = true;
        }

        await page.goto(PAGE_URL);
        await configure(page, { phase: 'auto', scope: 'all' });
        await untilClock(page, () => page.locator('#help-last-error').textContent().then((text) => kind === 'server' ? /500/.test(text) : /Cannot read FTC Live/.test(text)));
        assert.equal(await page.locator('#phase-label').textContent(), 'Qualifications');
        assert.equal(await page.locator('#schedule-viewport').isVisible(), kind === 'server');
        assert.equal(await page.locator('#rankings-viewport').isVisible(), kind === 'server');
        const count = state.requests.length, last = (await audit(page)).at(-1).at;
        const now = await page.evaluate(() => Date.now());
        await advanceClock(page, Math.max(0, last + 29000 - now));
        assert.equal(state.requests.length, count, 'Optional-probe failures share the server cooldown.');
        state.elimsStatus = null;
        state.elimsNetworkFailure = false;
        await waitForSchedule(page, 'M2');
        assert.equal(await page.locator('#phase-label').textContent(), 'Playoffs');
        assertSpacing(await audit(page), 10000);
        assert.deepEqual(errors, []);
        await context.close();
      }
    });

    /** Choose a view while an older request is pending, then release that request. */
    await check('Manual override cancels an in-flight Auto hydration without stale rows or a quota reset', async () =>
    {
      const { context, page, errors } = await freshPage(browser);
      const state = await mockApi(page, fixtures(4, false));
      state.holdDetail = '2';
      state.qualDetailBase = START + 3600000;
      await page.goto(PAGE_URL);
      await configure(page, { phase: 'auto' });
      await waitForSchedule(page);
      await waitForRankings(page);
      await untilClock(page, () => Boolean(state.releaseDetail));
      await configure(page, { phase: 'playoff' });
      state.releaseDetail();
      await waitForSchedule(page, 'M2');
      assert.equal(await page.locator('#phase-label').textContent(), 'Playoffs');
      assert.equal(await page.locator('#schedule-track [data-key^="qual:"]').count(), 0);
      assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('ftc-pit-display-v1')).phaseMode), 'playoff');
      assertSpacing(await audit(page), 10000);
      assert.equal(await page.evaluate(() => window.__qaMaxActive), 1);
      assert.deepEqual(errors, []);
      await context.close();
    });

    /** Inspect the playoff request paths captured by the fake server. */
    await check('Playoffs use their separate endpoint and match-name detail identifiers', async () =>
    {
      const { context, page } = await freshPage(browser);
      const state = await mockApi(page, fixtures(4, false));
      await page.goto(PAGE_URL);
      await configure(page, { phase: 'playoff' });
      await waitForSchedule(page, 'M2');
      await untilClock(page, () => state.requests.some((request) => /\/api\/(?:\d{4}\/)?v2\/events\/test1\/elims\/m\d+\/$/.test(request.url)));
      assert.ok(state.requests.some((request) => /\/api\/v2\/events\/test1\/elims\/$/.test(request.url)));
      assert.ok(state.requests.some((request) => /\/api\/(?:\d{4}\/)?v2\/events\/test1\/elims\/m\d+\/$/.test(request.url)));
      await context.close();
    });

    /** Remove optional IDs, names, teams, and details to test the public schema's minimum data. */
    await check('Swagger optional event, brief and detail fields do not reject valid responses', async () =>
    {
      for (const phase of ['qual', 'playoff'])
      {
        const { context, page, errors } = await freshPage(browser);
        const data = fixtures(2, false);
        const brief = (phase === 'qual' ? data.matches : data.playoffs)[1];

        for (const property of ['matchName', 'red', 'blue'])
        {
          delete brief[property];
        }

        if (phase === 'qual')
        {
          data.matches = [brief];
        }
        else
        {
          data.playoffs = [brief];
        }

        const state = await mockApi(page, data);
        const event = makeEvent();
        delete event.name;
        delete event.eventCode;
        state.responses.set('/api/v1/events/test1/', { body: event });
        const scheduledTime = START + 600000;
        state.responses.set('/api/v1/events/test1/matches/2/', { body: {
            scheduledTime, startTime: START, resultPostedTime: START + 150000, redScore: 0, blueScore: 0
          } });
        await page.goto(PAGE_URL);
        await configure(page, { phase });
        await untilClock(page, () => page.locator('#schedule-viewport').isVisible());
        await waitForRankings(page);
        assert.equal(await page.locator('#event-title').textContent(), EVENT_CODE, 'Selected code replaces optional event name/code.');
        assert.equal(await page.locator('#schedule-track .match-label').first().textContent(), '2');
        const slots = page.locator('#schedule-track table').first().locator('tbody tr').first().locator('.alliance-team');
        assert.equal(await slots.count(), 4);
        assert.deepEqual(await slots.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-hidden'))), ['true', 'true', 'true', 'true']);

        if (phase === 'qual')
        {
          const expected = await page.evaluate((timestamp) => new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(timestamp)), scheduledTime);
          await page.waitForFunction((value) => document.querySelector('#schedule-track .match-time')?.textContent === value, expected);
        }
        else
        {
          await untilClock(page, () => (state.calls.get('/api/v2/events/test1/elims/') || 0) >= 3, 120000);
          assert.equal(state.requests.filter((request) => /\/elims\/[^/]+\/$/.test(request.url)).length, 0,
            'The symbolic playoff-detail endpoint cannot be addressed without optional matchName.');
          assert.equal(await page.locator('#schedule-track .match-time').first().textContent(), '—');
        }

        assertSpacing(await audit(page), 10000);
        assert.deepEqual(errors, []);
        await context.close();
      }
    });

    /** Keep a bracket unpublished for several polls, then make its matches available. */
    await check('Swagger NOT_READY playoff lists wait normally in Auto and manual mode and recover', async () =>
    {
      for (const phase of ['auto', 'playoff'])
      {
        const { context, page, errors } = await freshPage(browser);
        const state = await mockApi(page, completeQualifications(fixtures(4)));
        state.elimsStatus = 503;
        state.elimsErrorCode = 'NOT_READY';
        await page.goto(PAGE_URL);
        await configure(page, { phase, scope: 'all' });
        await waitForRankings(page);
        await untilClock(page, () => state.requests.some((request) => request.url === '/api/v2/events/test1/elims/'));
        await advanceClock(page, 1000);

        if (phase === 'auto')
        {
          assert.equal(await page.locator('#phase-label').textContent(), 'Qualifications');
          assert.equal(await page.locator('#schedule-viewport').isVisible(), true);
          await assertTimestamp(page, 'schedule');
        }
        else
        {
          assert.equal(await page.locator('#schedule-viewport').isVisible(), false);
          assert.equal(await page.locator('#schedule-empty h3').textContent(), 'Playoff schedule not available yet');
          await assertNoTimestamp(page, 'schedule');
        }

        const unavailableAt = state.requests.find((request) => request.url === '/api/v2/events/test1/elims/').at;
        await untilClock(page, () => state.requests.some((request) => request.at > unavailableAt));
        const next = state.requests.find((request) => request.at > unavailableAt);
        assert.ok((next.at - unavailableAt >= 10000) && (next.at - unavailableAt < 30000),
          'Documented expected waiting keeps normal pacing rather than the global503 backoff.');
        assert.equal(await page.locator('#rankings-viewport').isVisible(), true);
        assert.equal(await page.locator('#connection-label').textContent(), 'Live');
        state.elimsStatus = null;
        await waitForSchedule(page, 'M2');
        await assertTimestamp(page, 'schedule');
        const qualificationCalls = state.calls.get('/api/v1/events/test1/matches/') || 0;
        state.elimsStatus = 503;
        await untilClock(page, () => page.locator('#schedule-viewport').isHidden());
        assert.equal(await page.locator('#schedule-empty h3').textContent(), 'Playoff schedule not available yet');
        assert.equal(await page.locator('#phase-label').textContent(), 'Playoffs');
        await assertNoTimestamp(page, 'schedule');
        assert.equal(await page.locator('#rankings-viewport').isVisible(), true);
        assert.equal(state.calls.get('/api/v1/events/test1/matches/') || 0, qualificationCalls,
          'Confirmed Auto selection remains sticky through an expected unavailable playoff response.');
        state.elimsStatus = null;
        await waitForSchedule(page, 'M2');
        assertSpacing(await audit(page), 10000);
        assert.equal(await page.evaluate(() => window.__qaMaxActive), 1);
        await assertViewerCopy(page);
        assert.deepEqual(errors, []);
        await context.close();
      }
    });

    /** Delay one match detail while allowing other rows to load. */
    await check('Swagger NOT_READY playoff details stay transient and allow other rows to hydrate', async () =>
    {
      const { context, page, errors } = await freshPage(browser);
      const data = fixtures(4, false);
      data.playoffs = data.playoffs.filter((brief) => [2, 4].includes(brief.matchNumber));
      const state = await mockApi(page, data);
      const unavailablePath = '/api/v2/events/test1/elims/m2/';
      state.responses.set(unavailablePath, { status: 503, body: { errorCode: 'NOT_READY', message: 'Eliminations not started' } });
      await page.goto(PAGE_URL);
      await configure(page, { phase: 'playoff' });
      await waitForSchedule(page, 'M2');
      const initialStamp = await page.locator('#schedule-updated-at').getAttribute('datetime');
      await untilClock(page, () => state.requests.some((request) => request.url === unavailablePath));
      await advanceClock(page, 1000);
      assert.equal(await page.locator('#schedule-updated-at').getAttribute('datetime'), initialStamp,
        'Expected unavailable detail does not advance the schedule timestamp.');
      const expectedOther = await page.evaluate((timestamp) => new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(timestamp)), START + 1200000);
      await page.waitForFunction((value) => document.querySelector('[data-key="playoff:M4"] .match-time')?.textContent === value, expectedOther, { timeout: 180000 });
      assert.equal(await page.locator('[data-key="playoff:M2"] .match-time').first().textContent(), '—');
      const firstUnavailable = state.requests.find((request) => request.url === unavailablePath);
      const afterUnavailable = state.requests.find((request) => request.at > firstUnavailable.at);
      assert.ok(afterUnavailable.at - firstUnavailable.at < 30000, 'Expected detail waiting does not penalize all event queries.');
      state.responses.delete(unavailablePath);
      const expected = await page.evaluate((timestamp) => new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(timestamp)), START + 600000);
      await page.waitForFunction((value) => document.querySelector('[data-key="playoff:M2"] .match-time')?.textContent === value, expected, { timeout: 120000 });
      assert.ok(state.requests.filter((request) => request.url === unavailablePath).length >= 2,
        'NOT_READY detail is retried before the five-minute unavailable-detail cache would expire.');
      assertSpacing(await audit(page), 10000);
      assert.deepEqual(errors, []);
      await context.close();
    });

    /** Vary the event dates and record the route used to load a match detail. */
    await check('Swagger canonical detail routes never infer an API season from event dates', async () =>
    {
      for (const phase of ['qual', 'playoff'])
      {
        const { context, page, errors } = await freshPage(browser);
        const data = fixtures(2, false);

        if (phase === 'playoff')
        {
          data.playoffs = data.playoffs.slice(0, 2);
        }

        const state = await mockApi(page, data);
        const suffix = phase === 'qual' ? 'matches/2/' : 'elims/m2/';
        const version = phase === 'qual' ? 'v1' : 'v2';
        const original = `/api/${version}/events/test1/${suffix}`;
        state.responses.set(original, { status: 404, body: { errorCode: 'NO_SUCH_ROUTE', message: 'Unsupported detail route' } });
        await page.goto(PAGE_URL);
        await configure(page, { phase });
        await waitForSchedule(page, phase === 'qual' ? 'Q2' : 'M2');
        await untilClock(page, async () => /event or API endpoint is unavailable/i.test(await page.locator('#help-last-error').textContent()));
        assert.equal(await page.locator('#schedule-viewport').isVisible(), true);
        assert.equal(await page.locator('#schedule-track .match-time').first().textContent(), '—');
        await advanceClock(page, 20000);
        assert.ok(state.requests.some((request) => request.url === original));
        assert.equal(state.requests.filter((request) => /\/api\/\d{4}\//.test(request.url)).length, 0,
          'An event date cannot identify the API season for an offseason event.');
        assert.ok(!state.requests.some((request) => /\/v1\/events\/test1\/matches\/m\d+\/$/i.test(request.url)));
        assertSpacing(await audit(page), 10000);
        assert.deepEqual(errors, []);
        await context.close();
      }
    });

    /** Compare structured and unexpected errors across the event and playoff endpoints. */
    await check('Swagger contextual errors distinguish invalid events and genuine server failures', async () =>
    {
      for (const kind of ['invalid-event', 'unknown-404', 'unknown-503', 'qualification-not-ready'])
      {
        const { context, page, errors } = await freshPage(browser);
        const qualification = kind === 'qualification-not-ready';
        const state = await mockApi(page, qualification ? fixtures(4) : completeQualifications(fixtures(4)));
        const status = (kind === 'unknown-503') || qualification ? 503 : 404;
        const body = kind === 'invalid-event' ? { errorCode: 'NO_SUCH_EVENT', message: 'No such event' }
          : qualification ? { errorCode: 'NOT_READY', message: 'A qualification request failed' }
            : kind === 'unknown-503' ? { errorCode: 'UNKNOWN_ERROR', message: 'Internal scoring failure' } : { message: 'Unexpected missing resource' };
        const failedPath = qualification ? '/api/v1/events/test1/matches/' : '/api/v2/events/test1/elims/';

        if (qualification)
        {
          await page.goto(PAGE_URL);
          await configure(page);
          await waitForSchedule(page);
          await waitForRankings(page);
          state.responses.set(failedPath, { status, body });
        }
        else
        {
          state.responses.set(failedPath, { status, body });
          await page.goto(PAGE_URL);
          await configure(page, { phase: 'auto', scope: 'all' });
        }

        await untilClock(page, async () =>
        {
          const text = await page.locator('#help-last-error').textContent();
          return status === 404 ? /event or API endpoint is unavailable/i.test(text) : text.includes(String(status));
        });
        assert.equal(await page.locator('#phase-label').textContent(), 'Qualifications');

        for (const prefix of ['schedule', 'rankings'])
        {
          const remainsAvailable = (kind !== 'invalid-event') && !(qualification && (prefix === 'schedule'));
          assert.equal(await page.locator(`#${prefix}-viewport`).isVisible(), remainsAvailable, kind);

          if (!remainsAvailable)
          {
            await assertNoTimestamp(page, prefix);
          }
        }

        if ((kind === 'unknown-503') || qualification)
        {
          const failedAt = state.requests.filter((request) => request.url === failedPath).at(-1).at;
          const count = state.requests.length;
          const now = await page.evaluate(() => Date.now());
          await advanceClock(page, Math.max(0, failedAt + 29000 - now));
          assert.equal(state.requests.length, count, 'UNKNOWN_ERROR503 keeps the real shared server backoff.');
        }

        state.responses.clear();
        await waitForSchedule(page, qualification ? 'Q2' : 'M2');
        await waitForRankings(page);
        assertSpacing(await audit(page), 10000);
        assert.deepEqual(errors, []);
        await context.close();
      }
    });

    /** Read rosters and award winners, then change display settings without a new fetch. */
    await check('Manual alliance and awards views use their documented resources and preserve cached display saves', async () =>
    {
      for (const view of ['alliances', 'awards'])
      {
        const { context, page, errors } = await freshPage(browser);
        const data = publishedViewFixtures();
        const state = await mockApi(page, data);
        const resource = view === 'alliances' ? '/api/v1/events/test1/elim/alliances/' : '/api/v2/events/test1/awards/';
        await page.goto(PAGE_URL);
        await configure(page, { phase: view });
        await waitForView(page, view);
        await waitForRankings(page);
        assert.ok(state.requests.some((request) => request.url === resource));
        assert.equal(state.requests.filter((request) => /\/(?:matches|elims)(?:\/|$)/.test(request.url)).length, 0,
          'A manual auxiliary view never polls a match list or match detail.');
        assert.equal(await page.locator('#ranking-description').textContent(), 'Qualification standings');
        assert.equal(await page.locator('#schedule-track .match-label').count(), 0);
        assert.doesNotMatch(await page.locator('#schedule-heading').innerText(), /\b(?:Match|Time|Field)\b|Red alliance|Blue alliance/i);
        assert.match(await page.locator('#schedule-count').textContent(), view === 'alliances' ? /alliance/i : /award|winner|recipient/i);
        assert.equal(await page.locator('#schedule-note').textContent(), '');
        await assertTimestamp(page, 'schedule');
        await assertTimestamp(page, 'rankings');
        const table = page.locator('#schedule-track table').first();
        const text = await table.textContent();

        if (view === 'alliances')
        {
          assert.equal(await table.locator('tbody tr').count(), 3);

          for (const secondPick of ['54321', '54322', '54323'])
          {
            assert.ok(text.includes(secondPick), 'All published picks appear in the roster.');
          }

          assert.match(text, /\bDQ\b|disqualified/i);
          assert.doesNotMatch(text, /\bTeam\s+0\b/);
        }
        else
        {
          assert.ok(text.includes(data.awards[2].name), 'Award names render as literal API text.');
          assert.equal(await table.locator('img, svg, script').count(), 0);
          assert.equal(await page.evaluate(() => window.__awardInjected), undefined);
          assert.doesNotMatch(text, /Not Presented Yet|Not Presented Either|\bTeam\s+0\b|\b(?:1st|2nd|3rd)\b|(?:first|second|third) place/i);
          assert.ok(text.indexOf('12345') < text.indexOf('23456'), 'Series orders recipients without claiming ordinal placements.');
          assert.ok(text.indexOf('Affiliated Mentor') < text.indexOf('Unaffiliated Mentor'));
          assert.ok(text.includes('99999') && text.includes('34567'));
        }

        for (const size of [{ width: 1920, height: 1080 }, { width: 375, height: 667 }])
        {
          await page.setViewportSize(size);
          await advanceClock(page, 100);
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
          const bounds = await table.evaluate((node) => ({ width: node.getBoundingClientRect().width, available: node.closest('.table-viewport').clientWidth }));
          assert.ok(bounds.width <= bounds.available + 1);
          await page.screenshot({ path: path.join(SCREENSHOT_DIRECTORY, `qa-current-${view}-${size.width}.png`) });
        }

        const before = state.requests.length;
        const stamps = await page.locator('.panel-updated').evaluateAll((nodes) => nodes.map((node) => node.dateTime));
        await page.locator('#settings-button').click();
        await page.locator('#game-profile-input').selectOption('generic');
        await page.locator('#schedule-scope').selectOption('all');
        await page.locator('#timezone-input').fill('Pacific/Honolulu');
        await page.locator('#settings-form button[type="submit"]').click();
        await settle(page);
        await waitForView(page, view);
        assert.equal(state.requests.length, before, 'Display-only settings keep the current source and request budget.');
        assert.deepEqual(await page.locator('.panel-updated').evaluateAll((nodes) => nodes.map((node) => node.dateTime)), stamps);
        assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('ftc-pit-display-v1')).phaseMode), view);
        await page.reload();
        await waitForView(page, view);
        await waitForRankings(page);
        assert.equal(await page.locator('#schedule-track .match-label').count(), 0);
        assertSpacing(await audit(page), 10000);
        assert.deepEqual(errors, []);
        await context.close();
      }
    });

    /** Reopen a qualification after roster publication and then publish a bracket. */
    await check('Auto shows published alliances after qualifications and restores match headers for a replay or playoff schedule', async () =>
    {
      const { context, page, errors } = await freshPage(browser);
      const data = completeQualifications(publishedViewFixtures());
      data.playoffs = [];
      const state = await mockApi(page, data);
      await page.goto(PAGE_URL);
      await configure(page, { phase: 'auto' });
      await waitForView(page, 'alliances');
      await waitForRankings(page);
      const initialRoutes = state.requests.map((request) => request.url);
      assert.ok(initialRoutes.indexOf('/api/v2/events/test1/elims/') < initialRoutes.indexOf('/api/v1/events/test1/elim/alliances/'),
        'A published match schedule has priority over the alliance fallback.');
      assert.equal(initialRoutes.filter((url) => url === '/api/v2/events/test1/awards/').length, 0);
      const allianceCalls = state.calls.get('/api/v1/events/test1/elim/alliances/');
      data.matches.push(makeBrief(5));
      await waitForSchedule(page, 'Q5');
      assert.equal(await page.locator('#schedule-title').textContent(), 'Match schedule');
      assert.equal(await page.locator('#phase-label').textContent(), 'Qualifications');
      assert.match(await page.locator('#schedule-heading').innerText(), /Red alliance/i);
      assert.match(await page.locator('#schedule-count').textContent(), /match/i);
      assert.equal(state.calls.get('/api/v1/events/test1/elim/alliances/'), allianceCalls,
        'An unfinished qualification replay stops optional auxiliary probes.');
      completeQualifications(data);
      data.playoffs = fixtures(4).playoffs;
      await waitForSchedule(page, 'M2');
      assert.equal(await page.locator('#schedule-title').textContent(), 'Match schedule');
      assert.equal(await page.locator('#phase-label').textContent(), 'Playoffs');
      assert.match(await page.locator('#schedule-heading').innerText(), /Red alliance/i);
      assert.match(await page.locator('#schedule-count').textContent(), /match/i);
      assert.equal(await page.locator('#rankings-viewport').isVisible(), true);
      assertSpacing(await audit(page), 10000);
      assert.deepEqual(errors, []);
      await context.close();
    });

    /** Publish a new round after awards have appeared and check that matches return. */
    await check('Auto awards are a reversible published-data fallback rather than an event-complete claim', async () =>
    {
      const { context, page, errors } = await freshPage(browser);
      const data = completeQualifications(publishedViewFixtures());
      data.playoffs.forEach((match) =>
      {
        match.finished = true;
        match.matchState = 'COMMITTED';
      });
      const state = await mockApi(page, data);
      await page.goto(PAGE_URL);
      await configure(page, { phase: 'auto' });
      await waitForView(page, 'awards');
      await waitForRankings(page);
      assert.doesNotMatch(await page.locator('#event-title, #phase-label, #connection-label').allTextContents().then((parts) => parts.join(' ')), /event complete|competition complete/i);
      const awardCalls = state.calls.get('/api/v2/events/test1/awards/');
      data.playoffs.push(makeBrief(7, 'playoff'));
      await waitForSchedule(page, 'M7');
      assert.equal(await page.locator('#schedule-title').textContent(), 'Match schedule');
      assert.equal(await page.locator('#phase-label').textContent(), 'Playoffs');
      assert.match(await page.locator('#schedule-heading').innerText(), /Red alliance/i);
      assert.match(await page.locator('#schedule-count').textContent(), /match/i);
      assert.equal(state.calls.get('/api/v2/events/test1/awards/'), awardCalls, 'New unfinished playoffs take priority over already published awards.');
      data.playoffs.at(-1).finished = true;
      data.playoffs.at(-1).matchState = 'COMMITTED';
      await waitForView(page, 'awards');
      assert.equal(await page.locator('#schedule-track .match-label').count(), 0);
      assert.match(await page.locator('#schedule-count').textContent(), /award|winner|recipient/i);
      assert.equal(await page.locator('#rankings-viewport').isVisible(), true);
      assertSpacing(await audit(page), 10000);
      assert.deepEqual(errors, []);
      await context.close();
    });

    /** Offer awards and alliances while their prerequisite schedules are empty or incomplete. */
    await check('Auto never selects alliances or awards from incomplete or empty prerequisite schedules', async () =>
    {
      for (const kind of ['unfinished-qualifications', 'empty-qualifications', 'unfinished-playoffs', 'empty-playoffs', 'false-terminal-playoffs'])
      {
        const { context, page, errors } = await freshPage(browser);
        const data = publishedViewFixtures();

        if (kind === 'empty-qualifications')
        {
          data.matches = [];
        }

        if (kind.includes('playoffs'))
        {
          completeQualifications(data);
        }

        if (kind === 'empty-playoffs')
        {
          data.playoffs = [];
        }

        if (kind === 'false-terminal-playoffs')
        {
          data.playoffs.forEach((match) =>
          {
            match.finished = false;
            match.matchState = 'COMMITTED';
          });
        }

        const state = await mockApi(page, data);
        await page.goto(PAGE_URL);
        await configure(page, { phase: 'auto' });
        await waitForRankings(page);
        await untilClock(page, () => (state.calls.get(kind.includes('playoffs') ? '/api/v2/events/test1/elims/' : '/api/v1/events/test1/matches/') || 0) >= 2, 180000);
        assert.equal(state.requests.filter((request) => request.url === '/api/v2/events/test1/awards/').length, 0, kind);

        if (!kind.includes('playoffs'))
        {
          assert.equal(state.requests.filter((request) => /\/elims\/|\/elim\/alliances\//.test(request.url)).length, 0, kind);
        }
        else if (kind !== 'empty-playoffs')
        {
          assert.equal(state.requests.filter((request) => /\/elim\/alliances\//.test(request.url)).length, 0, kind);
          assert.equal(await page.locator('#schedule-title').textContent(), 'Match schedule');
        }
        else
        {
          await waitForView(page, 'alliances');
        }

        assert.deepEqual(errors, []);
        await context.close();
      }
    });

    /** Switch a working roster or award list to empty data and then malformed data. */
    await check('Auxiliary empty and malformed responses clear stale metadata while preserving qualification rankings', async () =>
    {
      for (const view of ['alliances', 'awards'])
      {
        const { context, page, errors } = await freshPage(browser);
        const state = await mockApi(page, publishedViewFixtures());
        const resource = view === 'alliances' ? '/api/v1/events/test1/elim/alliances/' : '/api/v2/events/test1/awards/';
        await page.goto(PAGE_URL);
        await configure(page, { phase: view });
        await waitForView(page, view);
        await waitForRankings(page);
        state.responses.set(resource, { body: {} });
        await untilClock(page, () => page.locator('#schedule-viewport').isHidden());
        assert.equal(await page.locator('#rankings-viewport').isVisible(), true);
        assert.equal(await page.locator('#schedule-count').evaluate((node) => node.hidden), false, 'A successful empty list is known data.');
        assert.match(await page.locator('#schedule-count').textContent(), /^0\b/);
        await assertTimestamp(page, 'schedule');
        state.responses.set(resource, { body: { [view]: 'not an array' } });
        await untilClock(page, async () => /incompatible|response|contain/i.test(await page.locator('#help-last-error').textContent()));
        await assertNoTimestamp(page, 'schedule');
        assert.equal(await page.locator('#schedule-footer').evaluate((node) => node.hidden), true);
        assert.equal(await page.locator('#rankings-viewport').isVisible(), true);
        state.responses.clear();
        await waitForView(page, view);
        assert.deepEqual(errors, []);
        await context.close();
      }
    });

    /** Compare an expected roster wait with an unexpected awards server error. */
    await check('Alliance NOT_READY is expected waiting while undocumented awards503 retains normal server backoff', async () =>
    {
      for (const view of ['alliances', 'awards'])
      {
        const { context, page, errors } = await freshPage(browser);
        const state = await mockApi(page, publishedViewFixtures());
        const resource = view === 'alliances' ? '/api/v1/events/test1/elim/alliances/' : '/api/v2/events/test1/awards/';
        await page.goto(PAGE_URL);
        await configure(page, { phase: view });
        await waitForView(page, view);
        await waitForRankings(page);
        state.responses.set(resource, { status: 503, body: { errorCode: 'NOT_READY', message: 'Not ready' } });
        await untilClock(page, () => page.locator('#schedule-viewport').isHidden());
        await assertNoTimestamp(page, 'schedule');
        assert.equal(await page.locator('#rankings-viewport').isVisible(), true);

        if (view === 'alliances')
        {
          assert.match(await page.locator('#schedule-empty h3').textContent(), /alliance.*not available yet/i);
          await untilClock(page, async () => await page.locator('#connection-label').textContent() === 'Live');
        }
        else
        {
          assert.match(await page.locator('#help-last-error').textContent(), /503/);
          const last = state.requests.filter((request) => request.url === resource).at(-1).at;
          const count = state.requests.length, now = await page.evaluate(() => Date.now());
          await advanceClock(page, Math.max(0, last + 29000 - now));
          assert.equal(state.requests.length, count, 'Awards does not document the expected-playoff NOT_READY exception.');
        }

        state.responses.clear();
        await waitForView(page, view);
        await waitForRankings(page);
        assertSpacing(await audit(page), 10000);
        assert.deepEqual(errors, []);
        await context.close();
      }
    });

    /** Delay a response until after selecting awards and watch for stale rows. */
    await check('Switching to awards rejects in-flight qualification hydration and older alliance responses', async () =>
    {
      for (const previous of ['qual', 'alliances'])
      {
        const { context, page, errors } = await freshPage(browser);
        const data = publishedViewFixtures();
        data.matches = fixtures(4, false).matches;
        const state = await mockApi(page, data);

        if (previous === 'qual')
        {
          state.holdDetail = '2';
        }
        else
        {
          state.holdView = 'alliances';
        }

        await page.goto(PAGE_URL);
        await configure(page, { phase: previous });
        await untilClock(page, () => Boolean(previous === 'qual' ? state.releaseDetail : state.releaseView));
        await configure(page, { phase: 'awards' });

        if (previous === 'qual')
        {
          state.releaseDetail();
        }
        else
        {
          state.releaseView();
        }

        await waitForView(page, 'awards');
        await waitForRankings(page);
        await advanceClock(page, 1000);
        assert.equal(await page.locator('#schedule-track .match-label').count(), 0);
        assert.doesNotMatch(await page.locator('#schedule-heading').innerText(), /Red alliance|Blue alliance|Captain|Pick/i);
        assert.match(await page.locator('#schedule-count').textContent(), /award|winner|recipient/i);
        assert.equal(await page.locator('#schedule-note').textContent(), '');
        assertSpacing(await audit(page), 10000);
        assert.equal(await page.evaluate(() => window.__qaMaxActive), 1);
        assert.deepEqual(errors, []);
        await context.close();
      }
    });

    /** Disconnect during a check for the next view and inspect both card bodies. */
    await check('Edge: origin failure during a future-view probe never resurrects buffered match rows', async () =>
    {
      for (const phase of ['qual', 'playoff'])
      {
        const { context, page, errors } = await freshPage(browser);
        const data = completeQualifications(fixtures(4));
        const state = await mockApi(page, data);

        if (phase === 'qual')
        {
          state.rankingsNetworkFailure = true;
        }

        await page.goto(PAGE_URL);
        await configure(page, { phase: 'auto', scope: 'all' });

        if (phase === 'playoff')
        {
          await waitForSchedule(page, 'M2');
          await waitForRankings(page);
          data.playoffs.forEach((match) =>
          {
            match.finished = true;
            match.matchState = 'COMMITTED';
          });
          state.rankingsNetworkFailure = true;
        }

        await untilClock(page, async () => /Cannot read FTC Live/i.test(await page.locator('#help-last-error').textContent()));
        await advanceClock(page, 1000);

        for (const prefix of ['schedule', 'rankings'])
        {
          assert.equal(await page.locator(`#${prefix}-viewport`).isVisible(), false,
            `${phase}: a queued deferred probe cannot republish rows fetched before an origin-wide failure.`);
          await assertNoTimestamp(page, prefix);
        }

        const failedAt = state.requests.filter((request) => /\/rankings\/$/.test(request.url)).at(-1).at;
        const count = state.requests.length, now = await page.evaluate(() => Date.now());
        state.rankingsNetworkFailure = false;
        await advanceClock(page, Math.max(0, failedAt + 29000 - now));
        assert.equal(state.requests.length, count);
        assert.equal(await page.locator('#schedule-viewport').isVisible(), false, 'Recovery needs a new successful source response.');
        await waitForSchedule(page, phase === 'qual' ? 'Q2' : 'M2');
        await waitForRankings(page);
        assertSpacing(await audit(page), 10000);
        assert.deepEqual(errors, []);
        await context.close();
      }
    });

    /** Change the match revision before the cache expires and check the new scheduled time. */
    await check('Edge: private detail time and schedule revisions invalidate cached times before their normal expiry', async () =>
    {
      for (const kind of ['private-state-change', 'positive-brief-time-change'])
      {
        const { context, page, errors } = await freshPage(browser);
        const data = fixtures(2, false), state = await mockApi(page, data);
        const resource = '/api/v1/events/test1/matches/2/';
        const initialTime = kind === 'private-state-change' ? -1 : START + 600000;
        state.responses.set(resource, { body: detailPayload(initialTime) });
        await page.goto(PAGE_URL);
        await configure(page);
        await waitForSchedule(page);
        await untilClock(page, () => (state.calls.get(resource) || 0) >= 1);
        await advanceClock(page, 1000);
        const firstFetchAt = state.requests.find((request) => request.url === resource).at;
        const changedTime = START + 4200000;
        state.responses.set(resource, { body: detailPayload(changedTime) });

        if (kind === 'private-state-change')
        {
          data.matches[1].matchState = 'REVIEW';
        }
        else
        {
          data.matches[1].time += 60000;
        }

        const expected = await page.evaluate((timestamp) => new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(timestamp)), changedTime);
        await page.waitForFunction((value) => document.querySelector('[data-key="qual:Q2"] .match-time')?.textContent === value, expected, { timeout: 120000 });
        const second = state.requests.filter((request) => request.url === resource)[1];
        assert.ok(second && (second.at - firstFetchAt < 300000), 'A source revision invalidates even a previously successful private/positive detail.');
        assert.deepEqual(errors, []);
        await context.close();
      }
    });

    /** Supply unusable inline times and verify the display asks for match details. */
    await check('Edge: invalid inline scheduled-time extensions still allow canonical detail hydration', async () =>
    {
      for (const invalidTime of [null, 'not published'])
      {
        const { context, page, errors } = await freshPage(browser);
        const data = fixtures(2, false);
        data.matches[1].scheduledTime = invalidTime;
        const state = await mockApi(page, data);
        await page.goto(PAGE_URL);
        await configure(page);
        await waitForSchedule(page);
        const expected = await page.evaluate((timestamp) => new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(timestamp)), START + 600000);
        await page.waitForFunction((value) => document.querySelector('[data-key="qual:Q2"] .match-time')?.textContent === value, expected, { timeout: 120000 });
        assert.ok(state.requests.some((request) => request.url === '/api/v1/events/test1/matches/2/'));
        assert.deepEqual(errors, []);
        await context.close();
      }
    });

    /** Return error headers immediately, stall the body, and advance the browser clock. */
    await check('Edge: known HTTP status survives stalled bodies and credential changes', async () =>
    {
      for (const kind of ['stalled-body', 'changed-credentials'])
      {
        const { context, page, errors } = await freshPage(browser);
        const state = await mockApi(page, fixtures(4));

        await page.addInitScript((server) =>
        {
          const original = window.fetch.bind(window);
          let intercepted = false;

          /** Return 429 headers immediately but leave the body pending until the request is aborted. */
          window.fetch = (...args) =>
          {
            if (!intercepted && String(args[0]).startsWith(server + '/api/'))
            {
              intercepted = true;
              window.__qa429HeadersAt = Date.now();
              window.__qaFetchLog.push({ url: String(args[0]), at: Date.now() });
              return Promise.resolve(new Response(new ReadableStream({ start(controller)
                {
                  /** Record that the display released the pending response body. */
                  args[1]?.signal?.addEventListener('abort', () =>
                  {
                    window.__qa429BodyAborted = true;
                    controller.error(new DOMException('Aborted pending body', 'AbortError'));
                  }, { once: true });
                } }), { status: 429, headers: { 'Retry-After': '600', 'Content-Type': 'application/json' } }));
            }

            return original(...args);
          };
        }, SERVER);

        await page.goto(PAGE_URL);
        await configure(page, { apiKey: 'old-test-key' });
        await untilClock(page, () => page.evaluate(() => Number.isFinite(window.__qa429HeadersAt)));

        if (kind === 'changed-credentials')
        {
          await configure(page, { phase: 'playoff', apiKey: 'new-test-key' });
        }

        await advanceClock(page, 9000);
        assert.match(await page.locator('#help-last-error').textContent(), /limit/i, 'Known429 status must not become an8-second body timeout.');
        assert.equal(await page.evaluate(() => window.__qa429BodyAborted), true, 'The unread429 response body is explicitly aborted.');
        const headerAt = await page.evaluate(() => window.__qa429HeadersAt), now = await page.evaluate(() => Date.now());
        await advanceClock(page, Math.max(0, headerAt + 599000 - now));
        assert.equal(state.requests.length, 0, 'Neither reconfiguration nor body cancellation can bypass the known server cooldown.');
        await untilClock(page, () => state.requests.length > 0, 20000);
        assert.ok(state.requests[0].at - headerAt >= 600000);

        if (kind === 'changed-credentials')
        {
          assert.equal(state.requests[0].headers.authorization, 'new-test-key');
        }

        await waitForSchedule(page, kind === 'changed-credentials' ? 'M2' : 'Q2');
        assertSpacing(await audit(page), 10000);
        assert.deepEqual(errors, []);
        await context.close();
      }

      {
        const { context, page, errors } = await freshPage(browser);
        await mockApi(page, fixtures(4));

        await page.addInitScript(() =>
        {
          const original = window.fetch.bind(window);
          let intercepted = false;

          /** Stall one failed rankings response so the test can inspect error handling before its body arrives. */
          window.fetch = (...args) =>
          {
            if (!intercepted && window.__qaStallRankings && String(args[0]).endsWith('/rankings/'))
            {
              intercepted = true;
              window.__qaFetchLog.push({ url: String(args[0]), at: Date.now() });
              return Promise.resolve(new Response(new ReadableStream({ start(controller)
                {
                  args[1]?.signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted pending error body', 'AbortError')), { once: true });
                } }), { status: 500, headers: { 'Content-Type': 'application/json' } }));
            }

            return original(...args);
          };
        });

        await page.goto(PAGE_URL);
        await configure(page);
        await waitForSchedule(page);
        await waitForRankings(page);
        await page.evaluate(() =>
        {
          window.__qaStallRankings = true;
        });
        await untilClock(page, () => page.locator('#rankings-viewport').isHidden());
        assert.match(await page.locator('#help-last-error').textContent(), /500/,
          'Known endpoint HTTP500 must not become an origin-wide body timeout.');
        assert.equal(await page.locator('#schedule-viewport').isVisible(), true);
        await assertTimestamp(page, 'schedule');
        await assertNoTimestamp(page, 'rankings');
        await page.evaluate(() =>
        {
          window.__qaStallRankings = false;
        });
        await waitForRankings(page);
        assertSpacing(await audit(page), 10000);
        assert.deepEqual(errors, []);
        await context.close();
      }
    });

    /** Withdraw a roster or awards list during a delayed refresh, then compare timestamps. */
    await check('Edge: retracted Auto auxiliary data restores the match source timestamp after delayed probes', async () =>
    {
      for (const view of ['alliances', 'awards'])
      {
        const { context, page, errors } = await freshPage(browser);
        await recordResponseTimes(page);
        const data = completeQualifications(publishedViewFixtures());

        if (view === 'alliances')
        {
          data.playoffs = [];
        }
        else
        {
          data.playoffs.forEach((match) =>
          {
            match.finished = true;
            match.matchState = 'COMMITTED';
          });
        }

        const state = await mockApi(page, data);
        await page.goto(PAGE_URL);
        await configure(page, { phase: 'auto', scope: 'all' });
        await waitForView(page, view);
        await waitForRankings(page);
        data[view] = [];
        state.holdView = view;
        await untilClock(page, () => Boolean(state.releaseView));
        const primaryResource = view === 'alliances' ? '/api/v1/events/test1/matches/' : '/api/v2/events/test1/elims/';
        const sourceAt = await page.evaluate((resource) => window.__qaBodyCompletions.filter((row) => row.path === resource).at(-1).at, primaryResource);
        await advanceClock(page, 5000);
        state.holdView = null;
        state.releaseView();
        await waitForSchedule(page, view === 'alliances' ? 'Q2' : 'M2');
        await settle(page);
        assert.equal(await page.locator('#schedule-title').textContent(), 'Match schedule');
        assert.equal(Date.parse(await page.locator('#schedule-updated-at').getAttribute('datetime')), sourceAt,
          'A delayed empty future-source probe cannot stamp the older match data with its own completion time.');
        assert.match(await page.locator('#schedule-count').textContent(), /match/i);
        assert.equal(await page.locator('#rankings-viewport').isVisible(), true);
        assert.deepEqual(errors, []);
        await context.close();
      }
    });

    /** Try missing arrays and malformed scalar values across each data source. */
    await check('Edge: consumed API collections allow absent arrays and reject incompatible ranking values', async () =>
    {
      for (const invalid of [{ team: {} }, { ranking: null }, { matchesPlayed: 'bad' }, { rankingPoints: {} }, { tbp2: true }, { tbp3: true }])
      {
        const { context, page, errors } = await freshPage(browser);
        const data = fixtures(4), state = await mockApi(page, data);
        await page.goto(PAGE_URL);
        await configure(page);
        await waitForSchedule(page);
        await waitForRankings(page);
        state.responses.set('/api/v1/events/test1/rankings/', { body: { rankingList: [{ ...data.rankings[0], ...invalid }] } });
        await untilClock(page, () => page.locator('#rankings-viewport').isHidden());
        await assertNoTimestamp(page, 'rankings');
        assert.equal(await page.locator('#schedule-viewport').isVisible(), true);
        state.responses.clear();
        await waitForRankings(page);
        assert.deepEqual(errors, []);
        await context.close();
      }

      {
        const { context, page, errors } = await freshPage(browser);
        const state = await mockApi(page, fixtures(4));
        state.responses.set('/api/v1/events/test1/matches/', { body: {} });
        state.responses.set('/api/v1/events/test1/rankings/', { body: {} });
        await page.goto(PAGE_URL);
        await configure(page);
        await untilClock(page, async () => await page.locator('#connection-label').textContent() === 'Live');

        for (const prefix of ['schedule', 'rankings'])
        {
          assert.equal(await page.locator(`#${prefix}-viewport`).isVisible(), false);
          assert.match(await page.locator(`#${prefix}-count`).textContent(), /^0\b/);
          await assertTimestamp(page, prefix);
        }

        assert.deepEqual(errors, []);
        await context.close();
      }
      {
        const { context, page, errors } = await freshPage(browser);
        const state = await mockApi(page, fixtures(4));
        state.responses.set('/api/v1/events/', { body: {} });
        await page.goto(PAGE_URL);
        await page.locator('#settings-button').click();
        await page.locator('#server-url').fill(SERVER);
        await page.locator('#load-events').click();
        await untilClock(page, async () => /No events/i.test(await page.locator('#event-hint').textContent()));
        assert.equal(await page.locator('#event-options option').count(), 0);
        state.responses.set('/api/v1/events/', { body: { eventCodes: 'not an array' } });
        await page.locator('#load-events').click();
        await untilClock(page, async () => /incompatible/i.test(await page.locator('#event-hint').textContent()));
        assert.equal(await page.locator('#event-options option').count(), 0);
        assert.deepEqual(errors, []);
        await context.close();
      }
    });

    /** Measure actual browser layout at TV, narrow desktop, portrait, and mobile sizes. */
    await check('Responsive panels fit television, portrait and mobile screens', async () =>
    {
      const { context, page, errors } = await freshPage(browser);
      const data = fixtures(60);
      data.rankings[0].teamName = 'Robotics Team One';
      data.rankings[0].tbp1 = null;
      data.rankings[1].tbp2 = null;
      data.rankings[2].tbp1 = 0;
      data.rankings[2].tbp2 = 0;
      data.rankings[2].tbp3 = 0;
      await mockApi(page, data);
      await page.goto(PAGE_URL);
      await configure(page);
      await waitForSchedule(page);
      await waitForRankings(page);
      assert.deepEqual(await page.locator('#rankings-track [data-key="10001"] td:last-child .team-name').first().locator('..').locator('.team-name').allTextContents(), ['—', '100', '50']);
      assert.deepEqual(await page.locator('#rankings-track [data-key="10002"] td:last-child .team-name').first().locator('..').locator('.team-name').allTextContents(), ['149', '—', '49']);
      assert.equal(await page.locator('.panel-tools').count(), 0);
      assert.equal(await page.locator('.panel-title .panel-meta, .panel-title .panel-updated').count(), 0);

      for (const size of [{ width: 3840, height: 2160 }, { width: 1920, height: 1080 }, { width: 825, height: 650 }, { width: 761, height: 650 },
      { width: 1080, height: 1920 }, { width: 390, height: 844 }, { width: 375, height: 667 }])
      {
        await page.setViewportSize(size);
        await page.waitForTimeout(100);
        await assertMetricHeading(page, ['RS', 'Avg Match', 'Avg Tips', 'Avg AUTO']);
        await assertMetricValues(page, '10001', ['—', '100', '50']);
        await assertMetricValues(page, '10002', ['149', '—', '49']);
        await assertMetricValues(page, '10003', ['0', '0', '0']);
        const metricSpacing = await page.locator('#rankings-track table').first().evaluate((table) => ['10001', '10002'].map((key) =>
        {
          const lines = table.querySelector(`[data-key="${key}"] td:last-child`).querySelectorAll('.team-name');
          return lines[1].getBoundingClientRect().top - lines[0].getBoundingClientRect().top;
        }));
        assert.ok((metricSpacing[0] > 0) && (Math.abs(metricSpacing[0] - metricSpacing[1]) < 1), 'Missing values do not collapse or shift later metric lines.');
        const geometry = await page.evaluate(() => ({
          width: document.documentElement.scrollWidth,
          innerWidth,
          panels: Array.from(document.querySelectorAll('.panel'), (element) =>
          {
            const rect = element.getBoundingClientRect();
            return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, height: rect.height };
          }),
          headers: Array.from(document.querySelectorAll('.panel-title'), (header) =>
          {
            /** Read the four edges needed to check that heading text fits. */
            const bounds = (element) =>
            {
              const rect = element.getBoundingClientRect();
              return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
            };

            return { bounds: bounds(header), pieces: Array.from(header.querySelectorAll('h2, .panel-heading > span'), bounds) };
          }),
          footers: Array.from(document.querySelectorAll('.panel-footer'), (footer) =>
          {
            /** Read the four edges needed to check that footer text fits. */
            const bounds = (element) =>
            {
              const rect = element.getBoundingClientRect();
              return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
            };

            return { bounds: bounds(footer), pieces: Array.from(footer.children)
                .filter((child) => child.getClientRects().length && child.textContent.trim()).map(bounds) };
          })
        }));
        assert.ok(geometry.width <= size.width + 1, `No horizontal document overflow at ${size.width}px.`);

        for (const panel of geometry.panels)
        {
          assert.ok((panel.left >= 0) && (panel.right <= size.width + 1));
          assert.ok((panel.height > 100) && (panel.bottom <= size.height + 1), `Panels fit ${JSON.stringify(size)}.`);
        }

        for (const header of geometry.headers)
        {
          for (const piece of header.pieces)
          {
            assert.ok((piece.left >= header.bounds.left - 1) && (piece.right <= header.bounds.right + 1) &&
              (piece.top >= header.bounds.top - 1) && (piece.bottom <= header.bounds.bottom + 1), `Header content fits at ${size.width}px: ${JSON.stringify(header)}.`);
          }
        }

        for (const footer of geometry.footers)
        {
          for (const piece of footer.pieces)
          {
            assert.ok((piece.left >= footer.bounds.left - 1) && (piece.right <= footer.bounds.right + 1) &&
              (piece.top >= footer.bounds.top - 1) && (piece.bottom <= footer.bounds.bottom + 1), `Footer content fits at ${size.width}px: ${JSON.stringify(footer)}.`);
          }

          for (let first = 0; first < footer.pieces.length; first++)
          {
            for (let second = first + 1; second < footer.pieces.length; second++)
            {
              const a = footer.pieces[first], b = footer.pieces[second];
              assert.ok((a.right <= b.left + 1) || (b.right <= a.left + 1) || (a.bottom <= b.top + 1) || (b.bottom <= a.top + 1),
                `Footer metadata must wrap without overlap at ${size.width}px.`);
            }
          }
        }

        const stacked = (size.height > size.width) || (size.width <= 760);
        assert.equal(geometry.panels[1].top > geometry.panels[0].top + 20, stacked);
        const bands = await cardBands(page);

        if (size.width === 761)
        {
          const title = await page.locator('#rankings-title').boundingBox();
          const qualifier = await page.locator('#ranking-description').boundingBox();
          assert.ok(qualifier.y >= title.y + title.height - 1, 'The narrow side-by-side case exercises a naturally wrapped qualifier.');
        }

        if (stacked)
        {
          assert.ok(bands[1].heading > bands[0].heading + 5, 'Stacked cards retain independent natural table-heading heights.');
        }
        else
        {
          if (['title', 'heading', 'footer', 'viewportTop'].some((key) => Math.abs(bands[0][key] - bands[1][key]) > 1.1))
          {
            await page.screenshot({ path: path.join(SCREENSHOT_DIRECTORY, `qa-shared-band-failure-${size.width}.png`) });
          }

          assertSharedBands(bands);
        }

        if ((size.width === 825) && !geometry.footers.some((footer) => footer.pieces.some((piece) => Math.abs(piece.top - footer.pieces[0].top) > 2)))
        {
          await page.locator('#schedule-note').evaluate((note) =>
          {
            note.style.flexBasis = '100%';
          });
          await advanceClock(page, 100, true);
          const wrapped = await cardBands(page);
          assertSharedBands(wrapped);
          assert.ok(wrapped[0].footer > bands[0].footer + 5, 'A wrapped note grows both side-by-side footers.');
          await page.locator('#schedule-note').evaluate((note) =>
          {
            note.style.flexBasis = '';
          });
          await advanceClock(page, 100, true);
          const restored = await cardBands(page);
          assertSharedBands(restored);
          assert.ok(Math.abs(restored[0].footer - bands[0].footer) <= 1.1);
        }

        if (size.width === 375)
        {
          await page.screenshot({ path: path.join(SCREENSHOT_DIRECTORY, 'qa-populated-portrait-375.png') });
        }

        if ((size.width === 1920) || (size.width === 375))
        {
          await page.screenshot({ path: path.join(SCREENSHOT_DIRECTORY, `qa-merged-header-${size.width}.png`) });
        }

        if ([1920, 825, 375].includes(size.width))
        {
          await page.screenshot({ path: path.join(SCREENSHOT_DIRECTORY, `qa-current-loaded-${size.width}.png`) });
        }
      }

      assert.deepEqual(errors, []);
      await context.close();
    });

    /** Emulate reduced motion and compare automatic movement with manual scrolling. */
    await check('Reduced motion starts paused and keeps manual scrolling available', async () =>
    {
      const { context, page } = await freshPage(browser, { reducedMotion: 'reduce' });
      await mockApi(page, fixtures(45));
      await page.goto(PAGE_URL);
      await configure(page);
      await waitForSchedule(page);
      assert.equal(await page.locator('#pause-button').count(), 0);
      const before = await trackOffset(page, 'schedule');
      await page.waitForTimeout(500);
      assert.ok(Math.abs(await trackOffset(page, 'schedule') - before) < 2);
      await page.locator('#schedule-viewport').evaluate((viewport) =>
      {
        viewport.scrollTop = 100;
      });
      assert.ok(await trackOffset(page, 'schedule') >= 90);
      await context.close();
    });

    /** Change time zone and schedule scope in one session and compare the same ranking rows. */
    await check('Schedule scope and timezone save without clearing data or reconnecting', async () =>
    {
      const { context, page, errors } = await freshPage(browser, { timezoneId: 'UTC' });
      const state = await mockApi(page, fixtures(4));
      await page.goto(PAGE_URL);
      await configure(page);
      await waitForSchedule(page);
      await waitForRankings(page);
      assert.equal(await page.locator('.panel-tools #schedule-scope').count(), 0);
      assert.equal(await page.locator('#settings-dialog #schedule-scope').count(), 1);
      const rankingTable = await page.locator('#rankings-track table').first().elementHandle();
      const rankingUpdated = await page.locator('#rankings-updated-at').textContent();
      const scheduleISO = await page.locator('#schedule-updated-at').getAttribute('datetime');
      const rankingsISO = await page.locator('#rankings-updated-at').getAttribute('datetime');
      const count = state.requests.length;
      await page.locator('#settings-button').click();
      await page.locator('#schedule-scope').selectOption('all');
      await page.locator('#timezone-input').fill('Pacific/Honolulu');
      assert.ok(!(await page.locator('#schedule-track .match-label').allTextContents()).includes('Q1'), 'Changing a form option does not apply it until Save.');
      await page.locator('#settings-form button[type="submit"]').click();
      await settle(page);
      assert.equal(await page.locator('#settings-dialog').evaluate((dialog) => dialog.open), false);
      assert.equal(await page.locator('#schedule-viewport').isVisible(), true);
      assert.equal(await page.locator('#rankings-viewport').isVisible(), true);
      assert.ok((await page.locator('#schedule-track .match-label').allTextContents()).includes('Q1'));
      assert.equal(await rankingTable.evaluate((table) => table.isConnected), true, 'Display-only changes preserve the fetched rankings.');
      assert.notEqual(await page.locator('#rankings-updated-at').textContent(), rankingUpdated, 'The saved timezone immediately reformats cached update times.');
      assert.equal(await page.locator('#schedule-updated-at').getAttribute('datetime'), scheduleISO);
      assert.equal(await page.locator('#rankings-updated-at').getAttribute('datetime'), rankingsISO);
      const expected = await page.evaluate(({ scheduleISO, rankingsISO, matchTime }) =>
      {
        const timeZone = 'Pacific/Honolulu';
        const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZone });
        const updated = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit', timeZone });
        return { clock: clock.format(new Date()), schedule: `Updated ${updated.format(new Date(scheduleISO))}`,
          rankings: `Updated ${updated.format(new Date(rankingsISO))}`, match: clock.format(new Date(matchTime)) };
      }, { scheduleISO, rankingsISO, matchTime: START + 600000 });
      assert.equal(await page.locator('#clock').textContent(), expected.clock);
      assert.equal(await page.locator('#schedule-updated-at').textContent(), expected.schedule);
      assert.equal(await page.locator('#rankings-updated-at').textContent(), expected.rankings);
      assert.equal(await page.locator('[data-key="qual:Q2"] .match-time').first().textContent(), expected.match);
      assert.equal(state.requests.length, count, 'Display-only Save must not initiate API queries.');
      assert.deepEqual(errors, []);
      await context.close();
    });

    /** Refresh identical data and inspect each card's separate update time. */
    await check('Card timestamps follow their own successful refreshes even when rows are unchanged', async () =>
    {
      const { context, page, errors } = await freshPage(browser);
      const data = fixtures(4);
      data.matches[2].scheduledTime = START + 900000;
      await mockApi(page, data);
      await page.goto(PAGE_URL);
      assert.equal(await page.locator('#updated-at').count(), 0);
      await assertNoTimestamp(page, 'schedule');
      await assertNoTimestamp(page, 'rankings');
      await configure(page);
      await waitForSchedule(page);
      const scheduleFirst = await page.locator('#schedule-updated-at').textContent();
      await assertTimestamp(page, 'schedule');
      await assertNoTimestamp(page, 'rankings');
      assert.equal(await page.locator('#schedule-note').textContent(), '');
      assert.equal(await page.locator('#schedule-note').evaluate((note) => note.hidden), true);
      assert.equal(await page.locator('#schedule-footer').isVisible(), true, 'An empty schedule note must not hide count or update metadata.');
      assert.equal(await page.locator('#schedule-footer #schedule-count').isVisible(), true);
      assert.equal(await page.locator('#schedule-footer #schedule-updated-at').isVisible(), true);
      await waitForRankings(page);
      const rankingsFirst = await page.locator('#rankings-updated-at').textContent();
      await assertTimestamp(page, 'rankings');
      assert.equal(await page.locator('#connection-detail').count(), 0);
      await untilClock(page, async () => await page.locator('#schedule-updated-at').textContent() !== scheduleFirst, 60000);
      const scheduleSecond = await page.locator('#schedule-updated-at').textContent();
      assert.equal(await page.locator('#rankings-updated-at').textContent(), rankingsFirst);
      await untilClock(page, async () => await page.locator('#rankings-updated-at').textContent() !== rankingsFirst, 60000);
      assert.equal(await page.locator('#schedule-updated-at').textContent(), scheduleSecond);
      const metrics = await page.locator('#rankings-track [data-key="10001"]').first().innerText();
      assert.doesNotMatch(metrics, /avg\.?\s*match|avg\.?\s*tips/i);
      assert.deepEqual(await page.locator('#rankings-track table:first-child [data-key="10001"] td:last-child .team-name').allTextContents(), ['150', '100', '50']);
      assert.deepEqual(await page.locator('#rankings-heading .metric-heading-line').allTextContents(), ['RS', 'Avg Match', 'Avg Tips', 'Avg AUTO']);
      assert.deepEqual(errors, []);
      await context.close();
    });

    /** Load times after a standings update, then fail only the standings endpoint. */
    await check('Schedule hydration does not stamp rankings; ranking failure clears only its timestamp', async () =>
    {
      const { context, page, errors } = await freshPage(browser);
      const state = await mockApi(page, fixtures(4, false));
      await page.goto(PAGE_URL);
      await configure(page);
      await waitForSchedule(page);
      await waitForRankings(page);
      const scheduleFirst = await page.locator('#schedule-updated-at').textContent();
      const rankingsFirst = await page.locator('#rankings-updated-at').textContent();
      await untilClock(page, async () => state.requests.some((request) => /\/matches\/\d+\/$/.test(request.url)) &&
        (await page.locator('#schedule-updated-at').textContent() !== scheduleFirst), 60000);
      assert.equal(await page.locator('#rankings-updated-at').textContent(), rankingsFirst);
      state.mode = 'ranking-failure';
      await untilClock(page, () => page.locator('#rankings-updated-at').evaluate((node) => node.hidden), 240000);
      assert.equal(await page.locator('#rankings-viewport').isVisible(), false);
      assert.equal(await page.locator('#rankings-footer').isVisible(), false);
      assert.equal(await page.locator('#schedule-footer').isVisible(), true);
      assert.equal(await page.locator('#schedule-viewport').isVisible(), true, JSON.stringify({
        schedule: await page.locator('#schedule-empty').innerText(),
        status: await page.locator('#help-last-error').textContent(),
        requests: state.requests.map((row) => row.url)
      }));
      await assertTimestamp(page, 'schedule');
      assert.deepEqual(errors, []);
      await context.close();
    });

    /** Switch profiles on cached data and inspect the same settings after reload. */
    await check('Game profile changes use cached rows, preserve timestamps and persist across reload', async () =>
    {
      const { context, page, errors } = await freshPage(browser);
      const state = await mockApi(page, fixtures(4));
      await page.goto(PAGE_URL);
      await configure(page);
      await waitForSchedule(page);
      await waitForRankings(page);
      await page.locator('#settings-button').click();
      assert.equal(await page.locator('#game-profile-input').inputValue(), 'biobuzz');
      assert.deepEqual(await page.locator('#game-profile-input option').evaluateAll((options) => options.map((option) => option.value)), ['biobuzz', 'generic']);
      const scheduleTable = await page.locator('#schedule-track table').first().elementHandle();
      const scheduleStamp = await page.locator('#schedule-updated-at').textContent();
      const rankingStamp = await page.locator('#rankings-updated-at').textContent();
      const count = state.requests.length;
      const gateBefore = await page.evaluate(() => JSON.parse(localStorage.getItem('ftc-pit-request-gate-v1:http://ftc.test')));
      await page.locator('#game-profile-input').selectOption('generic');
      await page.locator('#settings-form button[type="submit"]').click();
      await settle(page);
      assert.equal(await page.locator('#schedule-viewport').isVisible(), true);
      assert.equal(await page.locator('#rankings-viewport').isVisible(), true);
      assert.equal(await scheduleTable.evaluate((table) => table.isConnected), true);
      const metrics = await page.locator('#rankings-track [data-key="10001"]').first().innerText();
      assert.deepEqual(await page.locator('#rankings-track table:first-child [data-key="10001"] td:last-child .team-name').allTextContents(), ['150', '100']);
      assert.deepEqual(await page.locator('#rankings-heading .metric-heading-line').allTextContents(), ['RP', 'Tie-break 1', 'Tie-break 2']);
      assert.doesNotMatch(metrics, /Tie-break 1|Tie-break 2/i);
      assert.doesNotMatch(metrics, /Avg Match|Avg Tips/i);
      assert.doesNotMatch(await page.locator('#rankings-note').innerText(), /BIOBUZZ/i);
      assert.doesNotMatch(await page.locator('#rankings-footer').innerText(), /BIOBUZZ|Generic FTC/i);
      assert.equal(await page.locator('#schedule-updated-at').textContent(), scheduleStamp);
      assert.equal(await page.locator('#rankings-updated-at').textContent(), rankingStamp);
      assert.equal(state.requests.length, count, 'A presentation profile change does not reconnect.');
      assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('ftc-pit-request-gate-v1:http://ftc.test'))), gateBefore);
      await page.locator('#help-button').click();
      assert.match(await page.locator('#game-help').innerText(), /Tie-break 1/);
      assert.doesNotMatch(await page.locator('#game-help').innerText(), /BIOBUZZ|Avg Match|Avg Tips/i);
      await page.locator('#close-help').click();
      assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('ftc-pit-display-v1')).gameProfile), 'generic');
      await page.reload();
      await waitForSchedule(page);
      await waitForRankings(page);
      await page.locator('#settings-button').click();
      assert.equal(await page.locator('#game-profile-input').inputValue(), 'generic');
      assert.equal(state.calls.get(`/api/v1/events/${EVENT_CODE}/`), 2, 'Only the actual page reload requests event metadata again.');
      assert.deepEqual(errors, []);
      await context.close();
    });

    /** Seed storage with an old or unknown profile ID before the page starts. */
    await check('Unknown stored profiles fall back to generic while older preferences keep the default', async () =>
    {
      const { context, page, errors } = await freshPage(browser);

      await page.addInitScript(() =>
      {
        if (!localStorage.getItem('ftc-pit-display-v1'))
        {
          localStorage.setItem('ftc-pit-display-v1', JSON.stringify({ gameProfile: 'unavailable-future-game' }));
        }
      });

      await page.goto(PAGE_URL);
      await page.locator('#settings-button').click();
      assert.equal(await page.locator('#game-profile-input').inputValue(), 'generic');
      await page.locator('#cancel-settings').click();
      await page.locator('#help-button').click();
      assert.doesNotMatch(await page.locator('#game-help').innerText(), /BIOBUZZ|Avg Match|Avg Tips/i);
      await page.locator('#close-help').click();
      await page.evaluate(() => localStorage.setItem('ftc-pit-display-v1', JSON.stringify({})));
      await page.reload();
      await page.locator('#settings-button').click();
      assert.equal(await page.locator('#game-profile-input').inputValue(), 'biobuzz');
      assert.deepEqual(errors, []);
      await context.close();
    });

    /** Inject a test profile into a copy of the HTML and inspect metric labels and values. */
    await check('A configuration-only future profile exposes an additional API metric automatically', async () =>
    {
      const { context, page, errors } = await freshPage(browser);
      const original = fs.readFileSync(path.resolve(__dirname, '..', 'pit-display.html'), 'utf8');
      //Only the test response is augmented; the delivered HTML and its real profile registry are unchanged.
      const augmented = original.replace('profiles: {', `profiles: {
        futureqa: {
          name: 'Future QA', season: '2028–29',
          rankingPoints: { field: 'rankingPoints', label: 'Ranking value', description: 'Future ranking metric.' },
          tieBreakers: [{ field: 'tbp3', label: 'Third metric', description: 'Future third tie-breaker.' }],
          rankingNotes: 'Future rules apply.',
          documentation: { url: 'https://example.invalid/future-rules', label: 'Future rules' }
        },`);
      assert.notEqual(augmented, original);

      await page.route('http://display.test/', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: augmented }));

      const data = fixtures(4);
      data.rankings[0].tbp3 = '987';
      delete data.rankings[1].tbp3;
      data.rankings[2].tbp3 = 0;
      const state = await mockApi(page, data);
      await page.goto('http://display.test/');
      await configure(page);
      await waitForSchedule(page);
      await waitForRankings(page);
      const count = state.requests.length;
      const scheduleStamp = await page.locator('#schedule-updated-at').getAttribute('datetime');
      const rankingsStamp = await page.locator('#rankings-updated-at').getAttribute('datetime');
      await page.locator('#settings-button').click();
      assert.equal(await page.locator('#game-profile-input option[value="futureqa"]').count(), 1);
      assert.match(await page.locator('#game-profile-input option[value="futureqa"]').textContent(), /Future QA/);
      await page.locator('#game-profile-input').selectOption('futureqa');
      await page.locator('#schedule-scope').selectOption('all');
      await page.locator('#settings-form button[type="submit"]').click();
      await settle(page);
      assert.deepEqual(await page.locator('#rankings-track table:first-child [data-key="10001"] td:last-child .team-name').allTextContents(), ['987']);
      assert.match(await page.locator('#rankings-heading').innerText(), /Ranking value/i);
      assert.deepEqual(await page.locator('#rankings-track [data-key="10002"] td:last-child .team-name').first().locator('..').locator('.team-name').allTextContents(), ['—']);

      for (const size of [{ width: 1920, height: 1080 }, { width: 375, height: 667 }])
      {
        await page.setViewportSize(size);
        await advanceClock(page, 100, true);
        await assertMetricHeading(page, ['Ranking value', 'Third metric']);
        await assertMetricValues(page, '10001', ['987']);
        await assertMetricValues(page, '10002', ['—']);
        await assertMetricValues(page, '10003', ['0']);
      }

      assert.equal(await page.locator('#rankings-note').textContent(), '');
      assert.doesNotMatch(await page.locator('#rankings-footer').innerText(), /Future QA|2028|Third metric|Ranking value/);
      assert.equal(await page.locator('#rankings-footer').isVisible(), true);
      assert.equal(await page.locator('#schedule-updated-at').getAttribute('datetime'), scheduleStamp);
      assert.equal(await page.locator('#rankings-updated-at').getAttribute('datetime'), rankingsStamp);
      assert.ok((await page.locator('#schedule-track .match-label').allTextContents()).includes('Q1'));
      await page.locator('#help-button').click();
      assert.match(await page.locator('#game-help').innerText(), /Future QA/);
      assert.match(await page.locator('#game-help').innerText(), /Third metric: Future third tie-breaker/);
      assert.equal(await page.locator('#game-help a').getAttribute('href'), 'https://example.invalid/future-rules');
      assert.equal(state.requests.length, count);
      assert.deepEqual(errors, []);
      await context.close();
    });

    /** Measure real slot positions for blank, short, and five-digit team numbers. */
    await check('Alliances fit the two team slots and an optional second playoff pick', async () =>
    {
      /** Pad a team number with figure spaces for the expected visual slot width. */
      const padding = (value) => String(value ?? '').padStart(5, '\u2007');

      for (const scenario of [{ phase: 'qual', fields: 1 }, { phase: 'qual', fields: 2 }, { phase: 'playoff', fields: 2 }])
      {
        const { context, page, errors } = await freshPage(browser);
        const data = fixtures(6);
        data.matches[1].red = { team1: 1, team2: 99999 };
        data.matches[1].blue = { team1: 12, team2: 123 };
        data.matches[2].red = { team1: 1234, team2: 12345 };
        data.matches[3].red = { team2: 34567 };
        data.matches[3].blue = { team1: 23456 };
        data.matches[4].red = { team1: 11111, team2: 22222, team3: 33333 };
        data.matches[4].blue = {};
        data.playoffs[1].red = { captain: 1, pick1: 99999, pick2: 54321 };
        data.playoffs[1].blue = { captain: -1, pick1: 12345, pick2: -1 };
        const state = await mockApi(page, data);
        state.fieldCount = scenario.fields;
        await page.goto(PAGE_URL);
        await configure(page, { phase: scenario.phase });
        await waitForSchedule(page, scenario.phase === 'qual' ? 'Q2' : 'M2');
        const expected = scenario.phase === 'qual' ? [
          ['Q2', 'red', [1, 99999]], ['Q2', 'blue', [12, 123]], ['Q3', 'red', [1234, 12345]],
          ['Q4', 'red', [null, 34567]], ['Q4', 'blue', [23456, null]],
          ['Q5', 'red', [11111, 22222]], ['Q5', 'blue', [null, null]]
        ] : [['M2', 'red', [1, 99999, 54321]], ['M2', 'blue', [null, 12345]]];

        for (const [match, colour, values] of expected)
        {
          const slots = page.locator(`#schedule-track [data-key="${scenario.phase}:${match}"] .${colour}-cell .alliance-team`).first().locator('..').locator('.alliance-team');
          assert.equal(await slots.count(), values.length);
          assert.deepEqual(await slots.allTextContents(), values.map(padding));

          for (let index = 0; index < values.length; index++)
          {
            if (values[index] === null)
            {
              assert.equal(await slots.nth(index).getAttribute('aria-hidden'), 'true');
            }
            else
            {
              assert.equal(await slots.nth(index).getAttribute('aria-label'), `Team ${values[index]}`, 'Accessible team labels use the original unpadded number.');
            }
          }
        }

        if ((scenario.phase === 'qual') && (scenario.fields === 1))
        {
          const teamOne = await page.locator('#schedule-track [data-key="qual:Q2"] .red-cell .alliance-team').first().textContent();
          console.log(`Observed team 1 slot: ${Array.from(teamOne, (character) => `U+${character.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`).join(' ')}`);
        }

        for (const viewport of [{ width: 1920, height: 1080 }, { width: 375, height: 667 }])
        {
          await page.setViewportSize(viewport);
          await advanceClock(page, 100, true);
          const geometry = await page.locator('#schedule-track table').first().evaluate((table) =>
          {
            return Array.from(table.querySelectorAll('.red-cell, .blue-cell'), (cell) =>
            {
              const boundary = cell.getBoundingClientRect();
              return { colour: cell.classList.contains('red-cell') ? 'red' : 'blue', left: boundary.left, right: boundary.right,
                slots: Array.from(cell.querySelectorAll('.alliance-team'), (slot) =>
                {
                  const box = slot.getBoundingClientRect();
                  const style = getComputedStyle(slot);
                  return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width,
                    numeric: style.fontVariantNumeric, family: style.fontFamily, text: slot.textContent };
                }) };
            });
          });
          const widths = [];
          const positions = new Map();

          for (const cell of geometry)
          {
            const [first, second, third] = cell.slots;

            if (third)
            {
              assert.ok((third.left >= cell.left - 1) && (third.right <= cell.right + 1));
              assert.ok((third.left >= second.right - 1) || (third.top >= first.bottom - 1), 'The second playoff pick fits without covering another team.');
            }

            assert.ok(first.right <= second.left + 1, `Slots must not overlap at ${viewport.width}px: ${JSON.stringify(cell)}`);
            assert.ok((first.left >= cell.left - 1) && (second.right <= cell.right + 1), `Slots must fit their alliance cell at ${viewport.width}px: ${JSON.stringify(cell)}`);
            assert.ok(Math.abs(first.top - second.top) < 1, 'Both alliance teams stay on the same line.');
            cell.slots.forEach((slot) =>
            {
              assert.equal(slot.text.length, 5);
              assert.ok(slot.numeric.includes('tabular-nums') || /mono|consolas|courier/i.test(slot.family));
              widths.push(slot.width);
            });

            if (!positions.has(cell.colour))
            {
              positions.set(cell.colour, [first.left, second.left]);
            }
            else
            {
              positions.get(cell.colour).forEach((left, index) => assert.ok(Math.abs(left - cell.slots[index].left) < 1));
            }
          }

          assert.ok(Math.max(...widths) - Math.min(...widths) < 1, 'Every numeric slot has the same five-character width.');
          const columns = scenario.fields === 1 ? 4 : 5;
          assert.match(await page.locator('#schedule-heading th').nth(columns - 2).getAttribute('class'), /red-heading/);
          assert.match(await page.locator('#schedule-heading th').nth(columns - 1).getAttribute('class'), /blue-heading/);
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));

          if ((scenario.phase === 'qual') && (scenario.fields === 2))
          {
            await page.screenshot({ path: path.join(SCREENSHOT_DIRECTORY, `qa-alliance-slots-${viewport.width}.png`) });
          }
        }

        assert.deepEqual(errors, []);
        await context.close();
      }
    });

    /** Vary the server's field count while keeping all visible matches on one field. */
    await check('Field column follows event metadata rather than visible match fields', async () =>
    {
      for (const scenario of [{ fieldCount: '1', columns: 4 }, { fieldCount: 2, columns: 5 }, { fieldCount: undefined, columns: 5 }])
      {
        const { context, page, errors } = await freshPage(browser);
        const data = fixtures(4);
        data.matches.forEach((match) =>
        {
          match.field = 1;
        });
        const state = await mockApi(page, data);
        state.fieldCount = scenario.fieldCount;
        await page.goto(PAGE_URL);
        await configure(page);
        await waitForSchedule(page);
        const headers = await page.locator('#schedule-heading th').allTextContents();
        assert.equal(headers.length, scenario.columns, `Expected ${scenario.columns} columns with fieldCount=${scenario.fieldCount}.`);
        assert.equal(headers.some((value) => value.toLowerCase() === 'field'), scenario.columns === 5);
        const row = page.locator('#schedule-track table').first().locator('tbody tr').first();
        assert.equal(await row.locator('th, td').count(), scenario.columns);
        assert.match(await row.locator('th, td').nth(scenario.columns - 2).getAttribute('class'), /red-cell/);
        assert.match(await row.locator('th, td').nth(scenario.columns - 1).getAttribute('class'), /blue-cell/);
        assert.match(await page.locator('#schedule-heading th').nth(scenario.columns - 2).getAttribute('class'), /red-heading/);
        assert.match(await page.locator('#schedule-heading th').nth(scenario.columns - 1).getAttribute('class'), /blue-heading/);
        assert.deepEqual(errors, []);
        await context.close();
      }
    });

    /** Trace request start times across event discovery, reconnect, and a full reload. */
    await check('Default pacing survives discovery, reconnect and reload without bursts', async () =>
    {
      const { context, page } = await freshPage(browser);
      const state = await mockApi(page, fixtures(4));
      await page.goto(PAGE_URL);
      await page.locator('#settings-button').click();
      assert.equal(await page.locator('#query-interval-input').inputValue(), '15');
      assert.equal(await page.locator('#query-interval-input').getAttribute('min'), '10');
      assert.equal(await page.evaluate(() => typeof navigator.locks?.request), 'function', 'Exercise native Web Locks on file://.');
      await configure(page, { queryInterval: 15 });
      await untilClock(page, async () => (await audit(page)).length === 1);
      await page.locator('#settings-button').click();
      await page.locator('#load-events').click();
      await configure(page, { queryInterval: 15 });
      const first = (await audit(page))[0].at;
      const now = await page.evaluate(() => Date.now());
      await advanceClock(page, Math.max(0, first + 14000 - now));
      assert.equal(state.requests.length, 1, 'Manual discovery and reconnect share one server request gate.');
      await untilClock(page, async () => (await audit(page)).length >= 4, 120000);
      const log = await audit(page);
      assertSpacing(log, 15000);
      assert.equal(await page.evaluate(() => window.__qaMaxActive), 1);
      const last = log.at(-1).at;
      const count = state.requests.length;
      await page.reload();
      await settle(page);
      const reloadedNow = await page.evaluate(() => Date.now());
      await advanceClock(page, Math.max(0, last + 14000 - reloadedNow));
      assert.equal(state.requests.length, count, 'Reload preserves the server’s next allowed request time.');
      await untilClock(page, () => state.requests.length > count, 30000);
      assert.ok((await audit(page))[0].at - last >= 15000);
      await context.close();
    });

    for (const scenario of [
      { name: 'Missing Retry-After waits five minutes', header: null, delay: 300000 },
      { name: 'Long Retry-After is fully honored', header: '600', delay: 600000 }
    ])
    {
      await check(scenario.name, async () =>
      {
        const { context, page } = await freshPage(browser);
        const state = await mockApi(page, fixtures(4));
        state.mode = 'rate-limit';
        state.retryAfter = scenario.header;
        await page.goto(PAGE_URL);
        await configure(page);
        await page.waitForFunction(() => /limit/i.test(document.getElementById('help-last-error').textContent));
        const first = (await audit(page))[0].at;
        const now = await page.evaluate(() => Date.now());
        await advanceClock(page, Math.max(0, first + scenario.delay - 1000 - now));
        assert.equal(state.requests.length, 1, 'Cooldown suppresses every API request.');
        await untilClock(page, async () => (await audit(page)).length > 1, 20000);
        assert.ok((await audit(page))[1].at - first >= scenario.delay);
        await context.close();
      });
    }

    /** Advance through increasing failure delays and compare actual request times. */
    await check('Network failures back off by thirty, sixty, one hundred twenty and three hundred seconds', async () =>
    {
      const { context, page } = await freshPage(browser);
      const state = await mockApi(page, fixtures(4));
      state.mode = 'offline';
      await page.goto(PAGE_URL);
      await configure(page);
      await untilClock(page, async () => (await audit(page)).length >= 5, 650000);
      const log = await audit(page);
      [30000, 60000, 120000, 300000].forEach((minimum, index) =>
      {
        assert.ok(log[index + 1].at - log[index].at >= minimum, `Failure ${index + 1} waits at least ${minimum}ms.`);
      });
      assert.equal(await page.locator('#schedule-viewport').isVisible(), false);
      assert.equal(await page.locator('#rankings-viewport').isVisible(), false);
      await context.close();
    });

    /** Deny a browser lock request and measure spacing across its fallback path. */
    await check('Unavailable Web Locks fall back without losing request pacing', async () =>
    {
      const { context, page, errors } = await freshPage(browser);

      await page.addInitScript(() => Object.defineProperty(navigator, 'locks', { configurable: true, value: {
          /** Reject the lock request to simulate a browser that denies Web Locks. */
          request: () => Promise.reject(new DOMException('Unavailable in this browser context', 'SecurityError'))
        } }));

      await mockApi(page, fixtures(4));
      await page.goto(PAGE_URL);
      await configure(page);
      await waitForSchedule(page);
      await waitForRankings(page);
      assertSpacing(await audit(page), 10000);
      assert.equal(await page.evaluate(() => window.__qaMaxActive), 1);
      assert.deepEqual(errors, []);
      await context.close();
    });

    /** Cache an unavailable detail, then change its match revision before cache expiry. */
    await check('Swagger NO_SUCH_MATCH preserves rows, avoids seasonal retries and invalidates when match state changes', async () =>
    {
      const { context, page } = await freshPage(browser);
      const state = await mockApi(page, fixtures(4, false));
      state.missingDetail = 2;
      await page.goto(PAGE_URL);
      await configure(page);
      await waitForSchedule(page);
      const expected = await page.evaluate((timestamp) => new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(timestamp)), START + 4 * 300000);
      await page.waitForFunction((value) => document.querySelector('[data-key="qual:Q4"] .match-time')?.textContent === value, expected, { timeout: 300000 });
      assert.equal(await page.locator('#schedule-viewport').isVisible(), true);
      assert.equal(await page.locator('[data-key="qual:Q2"] .match-time').first().textContent(), '—');
      const missingCalls = state.requests.filter((row) => /\/matches\/2\/$/.test(row.url)).length;
      await advanceClock(page, 120000);
      assert.equal(state.requests.filter((row) => /\/matches\/2\/$/.test(row.url)).length, missingCalls, 'Unavailable details are cached instead of queried repeatedly.');
      assert.equal(state.requests.filter((row) => /\/api\/\d{4}\/v1\/events\/test1\/matches\/2\/$/.test(row.url)).length, 0,
        'A documented unplayed NO_SUCH_MATCH is not evidence that a different seasonal route exists.');
      await configure(page, { scope: 'all' });
      state.missingDetail = null;
      state.data.matches[1].finished = true;
      state.data.matches[1].matchState = 'COMMITTED';
      const expectedChanged = await page.evaluate((timestamp) => new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(timestamp)), START + 600000);
      await page.waitForFunction((value) => document.querySelector('[data-key="qual:Q2"] .match-time')?.textContent === value, expectedChanged, { timeout: 120000 });
      assert.ok(state.requests.filter((row) => /\/matches\/2\/$/.test(row.url)).length > missingCalls,
        'A changed raw brief invalidates its unplayed-detail cache before five minutes elapse.');
      assert.equal(state.requests.filter((row) => /\/api\/\d{4}\/v1\/events\/test1\/matches\/2\/$/.test(row.url)).length, 0);
      await context.close();
    });
  }
  finally
  {
    if (browser)
    {
      await browser.close();
    }
  }

  if (!assertions.length)
  {
    throw new Error(`PIT_TEST_FILTER ${JSON.stringify(filterText)} matched no browser checks. Clear the filter to run all checks, or use a matching check name.`);
  }

  console.log(`\n${assertions.length} browser checks passed.`);
}

module.exports = { PAGE_URL, SERVER, START, freshPage, mockApi, configure };

if (require.main === module)
{
  /** Print the failure and signal it to npm and CI. */
  main().catch((error) =>
  {
    console.error(error);
    process.exitCode = 1;
  });
}
