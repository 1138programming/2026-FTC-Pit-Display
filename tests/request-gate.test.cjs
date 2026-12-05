'use strict';

//Run with node --test tests/request-gate.test.cjs. No browser, dependencies or real-time waits are needed.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const HTML = fs.readFileSync(path.resolve(__dirname, '..', 'pit-display.html'), 'utf8');
const SOURCE_START = HTML.indexOf('    class ApiError extends Error');
const SOURCE_END = HTML.indexOf('    const REQUEST_GATES = new Map();', SOURCE_START);
assert.ok((SOURCE_START >= 0) && (SOURCE_END > SOURCE_START), 'Production gate source markers exist');
const CONSTANTS = ['MIN_QUERY_INTERVAL_SECONDS', 'DEFAULTS', 'RATE_BACKOFF_MS', 'NETWORK_BACKOFF_MS', 'safeText', 'positiveTime', 'boundedNumber']
  .map(/** Extract the exact production constant used by the request gate. */ (name) =>
  {
    const match = HTML.match(new RegExp(`^    const ${name} = .+$`, 'm'));
    assert.ok(match, `Production constant ${name} exists`);
    return match[0];
  }).join('\n');
const GATE_SOURCE = `${CONSTANTS}\n${HTML.slice(SOURCE_START, SOURCE_END)}\nglobalThis.testApi = { RequestGate, ApiError };`;
const START = 1700000000000;
const SERVER = 'http://ftc.test';

/** Build fresh in-memory storage with the string values a browser would keep. */
function memoryStorage()
{
  const values = new Map();
  return {
    /** Return null for a key the test has never stored. */
    getItem: (key) => values.get(key) ?? null,

    /** Store the value as text, as localStorage would. */
    setItem: (key, value) => values.set(key, String(value))
  };
}

/** Build a clock that runs timers and promise callbacks without real-time delays. */
function fakeClock()
{
  let now = START;
  let nextId = 1;
  const timers = new Map();
  const clock = {
    /** Read the current virtual time in Unix milliseconds. */
    now: () => now,

    /** Schedule a callback and return the ID used to cancel it. */
    setTimeout(callback, milliseconds)
    {
      const id = nextId++;
      timers.set(id, { at: now + Math.max(0, Number(milliseconds) || 0), callback });
      return id;
    },

    /** Cancel the scheduled callback for this timer ID. */
    clearTimeout: (id) => timers.delete(id),

    /** Let pending promise continuations finish between timer ticks. */
    async flush()
    {
      for (let i = 0; i < 30; i++)
      {
        await Promise.resolve();
      }
    },

    /** Run all due timers in order until the virtual clock reaches its target. */
    async advance(milliseconds)
    {
      const target = now + milliseconds;
      await clock.flush();

      while (true)
      {
        const due = [...timers].filter(([, timer]) => timer.at <= target).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];

        if (!due)
        {
          break;
        }

        now = due[1].at;
        timers.delete(due[0]);
        due[1].callback();
        await clock.flush();
      }

      now = target;
      await clock.flush();
    },

    /** Resolve once the requested virtual delay has passed. */
    sleep(milliseconds)
    {
      return new Promise((resolve) => clock.setTimeout(resolve, milliseconds));
    }
  };
  return clock;
}

/** Load the display's real request gate in an isolated VM with test storage, time, and optional Web Locks. */
function setup({ clock = fakeClock(), storage = memoryStorage(), locks } = {})
{
  const context = vm.createContext({
    Date: { now: clock.now }, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    localStorage: storage, navigator: locks ? { locks } : {}, DOMException
  });
  vm.runInContext(GATE_SOURCE, context, { filename: 'production-request-gate.js' });
  return { ...context.testApi, clock, storage };
}

/** Observe a request immediately and save its result so rejected test calls stay handled. */
function observe(promise)
{
  const result = { status: 'pending' };
  result.done = promise.then((value) =>
  {
    result.status = 'fulfilled';
    result.value = value;
  }, (error) =>
  {
    result.status = 'rejected';
    result.error = error;
  });
  return result;
}

/** Check the second request just before and at the minimum start time. */
test('query spacing clamps below 10 seconds and defaults to 15 seconds', async () =>
{
  for (const [requested, expected] of [[1, 10000], [10, 10000], [undefined, 15000], [15, 15000]])
  {
    const { RequestGate, clock } = setup();
    const gate = new RequestGate(SERVER);
    const starts = [];

    /** Record when the gate lets a simulated request start. */
    const operation = () =>
    {
      starts.push(clock.now());
      return 'ok';
    };

    const first = observe(gate.run(operation, undefined, requested));
    const second = observe(gate.run(operation, undefined, requested));
    await clock.flush();
    assert.equal(first.status, 'fulfilled');
    await clock.advance(expected - 1);
    assert.equal(second.status, 'pending');
    assert.equal(starts.length, 1);
    await clock.advance(1);
    assert.equal(second.status, 'fulfilled');
    assert.equal(starts[1] - starts[0], expected);
  }
});

/** Run three jobs with different lengths and measure the peak active count. */
test('one-flight queue prevents overlap even when an operation outlasts its interval', async () =>
{
  const { RequestGate, clock } = setup();
  const gate = new RequestGate(SERVER);
  const starts = [];
  let active = 0;
  let maximumActive = 0;

  /** Make a request that stays active for a chosen delay so the test can detect overlap. */
  const operation = (duration) => async () =>
  {
    starts.push(clock.now());
    maximumActive = Math.max(maximumActive, ++active);
    await clock.sleep(duration);
    active--;
  };

  const jobs = [observe(gate.run(operation(20000), undefined, 10)), observe(gate.run(operation(1000), undefined, 10)), observe(gate.run(operation(0), undefined, 10))];
  await clock.advance(30000);
  assert.equal(maximumActive, 1);
  assert.deepEqual(starts, [START, START + 20000, START + 30000]);
  assert.ok(jobs.every((job) => job.status === 'fulfilled'));
});

/** Queue another request before the first returns 429, then retry at the time boundary. */
test('429 cooldown blocks already queued operations without additional request starts', async () =>
{
  const { RequestGate, ApiError, clock } = setup();
  const gate = new RequestGate(SERVER);
  let calls = 0;
  const first = observe(gate.run(() =>
  {
    calls++;
    throw new ApiError('limited', 'rate', 300000);
  }, undefined, 10));
  const queued = observe(gate.run(() =>
  {
    calls++;
  }, undefined, 10));
  await clock.flush();
  assert.equal(calls, 1);
  assert.equal(first.error.retryMs, 300000);
  assert.equal(queued.error.kind, 'rate');
  await clock.advance(299999);
  const early = observe(gate.run(() =>
  {
    calls++;
  }, undefined, 10));
  await clock.flush();
  assert.equal(early.status, 'rejected');
  assert.equal(calls, 1);
  await clock.advance(1);
  const recovered = observe(gate.run(() => ++calls, undefined, 10));
  await clock.flush();
  assert.equal(recovered.status, 'fulfilled');
  assert.equal(calls, 2);
});

/** Write a later cooldown into shared storage while the current tab waits. */
test('a cooldown extended by another tab is rechecked after a spacing wait', async () =>
{
  const { RequestGate, clock, storage } = setup();
  const gate = new RequestGate(SERVER);
  let calls = 0;
  observe(gate.run(() => ++calls, undefined, 15));
  const queued = observe(gate.run(() => ++calls, undefined, 15));
  await clock.advance(5000);
  const state = JSON.parse(storage.getItem(gate.storageKey));
  storage.setItem(gate.storageKey, JSON.stringify({ ...state, blockedUntil: clock.now() + 300000, kind: 'rate', message: 'Other tab received 429' }));
  await clock.advance(10000);
  assert.equal(queued.status, 'rejected');
  assert.equal(queued.error.kind, 'rate');
  assert.equal(queued.error.retryMs, 290000);
  assert.equal(calls, 1);
});

/** Fail requests until the retry delay caps out and check that a success resets it. */
test('network failures back off 30/60/120/300 seconds and success resets the sequence', async () =>
{
  const { RequestGate, ApiError, clock } = setup();
  const gate = new RequestGate(SERVER);

  for (const delay of [30000, 60000, 120000, 300000, 300000])
  {
    const failed = observe(gate.run(() =>
    {
      throw new ApiError('CORS or network unavailable', 'network');
    }, undefined, 10));
    await clock.flush();
    assert.equal(failed.status, 'rejected');
    assert.equal(failed.error.retryMs, delay);
    await clock.advance(delay);
  }

  const success = observe(gate.run(() => 'connected', undefined, 10));
  await clock.flush();
  assert.equal(success.status, 'fulfilled');
  await clock.advance(10000);
  const failedAgain = observe(gate.run(() =>
  {
    throw new ApiError('timeout', 'timeout');
  }, undefined, 10));
  await clock.flush();
  assert.equal(failedAgain.error.retryMs, 30000);
});

/** Share storage between separate VM instances to simulate a browser reload. */
test('new gate instances preserve spacing and cooldown from shared storage', async () =>
{
  const clock = fakeClock();
  const storage = memoryStorage();
  const initial = setup({ clock, storage });
  const firstGate = new initial.RequestGate(SERVER);
  observe(firstGate.run(() => 'ok', undefined, 15));
  await clock.flush();
  const reloaded = setup({ clock, storage });
  const nextGate = new reloaded.RequestGate(SERVER);
  const starts = [];
  const next = observe(nextGate.run(() =>
  {
    starts.push(clock.now());
  }, undefined, 15));
  await clock.advance(14999);
  assert.equal(next.status, 'pending');
  await clock.advance(1);
  assert.deepEqual(starts, [START + 15000]);
  await clock.advance(15000);
  const limited = observe(nextGate.run(() =>
  {
    throw new reloaded.ApiError('limited', 'rate', 300000);
  }, undefined, 15));
  await clock.flush();
  assert.equal(limited.error.retryMs, 300000);
  const afterReload = setup({ clock, storage });
  const blocked = observe(new afterReload.RequestGate(SERVER).run(() =>
  {
    assert.fail('No request during persisted cooldown');
  }, undefined, 15));
  await clock.flush();
  assert.equal(blocked.error.kind, 'rate');
  assert.equal(blocked.error.retryMs, 300000);
});

/** Abort before a request starts and during its spacing wait, then reuse the queue. */
test('aborting a queued or spacing-waiting request skips its operation and keeps queue usable', async () =>
{
  const { RequestGate, clock } = setup();
  const gate = new RequestGate(SERVER);
  let calls = 0;
  const first = observe(gate.run(async () =>
  {
    calls++;
    await clock.sleep(1000);
  }, undefined, 15));
  const queuedAbort = new AbortController();
  const skipped = observe(gate.run(() =>
  {
    assert.fail('Aborted queued operation ran');
  }, queuedAbort.signal, 15));
  queuedAbort.abort();
  await clock.advance(1000);
  assert.equal(first.status, 'fulfilled');
  assert.equal(skipped.error.name, 'AbortError');
  const waitingAbort = new AbortController();
  const waiting = observe(gate.run(() =>
  {
    assert.fail('Aborted waiting operation ran');
  }, waitingAbort.signal, 15));
  await clock.flush();
  waitingAbort.abort();
  await clock.flush();
  assert.equal(waiting.error.name, 'AbortError');
  const last = observe(gate.run(() => ++calls, undefined, 15));
  await clock.advance(14000);
  assert.equal(last.status, 'fulfilled');
  assert.equal(calls, 2);
  assert.equal(gate.failures, 0);
});

/** Distinguish denied browser lock access from intentional caller cancellation. */
test('unavailable-origin Web Locks fall back while AbortError stays cancelled', async () =>
{
  for (const errorName of ['SecurityError', 'NotSupportedError'])
  {
    let lockCalls = 0;
    const { RequestGate, clock } = setup({ locks: {
        /** Count the attempted lock and reject it with the chosen browser error. */
        request()
        {
          lockCalls++;
          return Promise.reject(new DOMException('Unavailable', errorName));
        }
      } });
    let operationCalls = 0;
    const result = observe(new RequestGate(SERVER).run(() => ++operationCalls, undefined, 15));
    await clock.flush();
    assert.equal(result.status, 'fulfilled');
    assert.equal(lockCalls, 1);
    assert.equal(operationCalls, 1);
  }

  const { RequestGate, clock } = setup({ locks: {
      /** Model a lock wait that the caller has cancelled. */
      request()
      {
        return Promise.reject(new DOMException('Cancelled', 'AbortError'));
      }
    } });
  const cancelled = observe(new RequestGate(SERVER).run(() => assert.fail('Lock cancellation must not fall back'), undefined, 15));
  await clock.flush();
  assert.equal(cancelled.error.name, 'AbortError');
});
