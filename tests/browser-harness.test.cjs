'use strict';

//Exercise the actual CLI without a Playwright installation or Chromium process.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, after } = require('node:test');

const HARNESS = path.resolve(__dirname, 'pit-display.test.cjs');
const TEMP_DIRECTORY = fs.mkdtempSync(path.join(os.tmpdir(), 'ftc-browser-harness-'));
const REJECT_DEPENDENCY = path.join(TEMP_DIRECTORY, 'reject-dependency.cjs');
const STUB_BROWSER = path.join(TEMP_DIRECTORY, 'stub-browser.cjs');
fs.writeFileSync(REJECT_DEPENDENCY, "throw new Error('PLAYWRIGHT_DEPENDENCY_WAS_LOADED');\n");
fs.writeFileSync(STUB_BROWSER, "module.exports = { chromium: { launch() { throw new Error('MATCHED_FILTER_REACHED_LAUNCH'); } } };\n");
/** Remove the temporary mock modules after the CLI cases exit. */
after(() =>
{
  fs.unlinkSync(REJECT_DEPENDENCY);
  fs.unlinkSync(STUB_BROWSER);
  fs.rmdirSync(TEMP_DIRECTORY);
});

/**
 * Run the browser test CLI in a fresh process with a selected filter and mock driver.
 * @param {string} filter Pattern used to select a test.
 * @param {string} playwrightModule Absolute path to the test driver.
 * @returns {{status: number|null, output: string}} Process exit code and combined output.
 */
function runHarness(filter, playwrightModule)
{
  const result = spawnSync(process.execPath, [HARNESS], {
    env: { ...process.env, PIT_TEST_FILTER: filter, PLAYWRIGHT_MODULE: playwrightModule },
    encoding: 'utf8', timeout: 10000
  });
  assert.ifError(result.error);
  return { status: result.status, output: result.stdout + result.stderr };
}

/** Import helpers with an invalid CLI filter to catch accidental test startup. */
test('a helper import leaves the browser and test runner idle', () =>
{
  const result = spawnSync(process.execPath, ['-e', 'require(process.argv[1])', HARNESS], {
    env: { ...process.env, PIT_TEST_FILTER: '[', PLAYWRIGHT_MODULE: REJECT_DEPENDENCY },
    encoding: 'utf8', timeout: 10000
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
});

/** Point the CLI at a module that fails on import and choose a filter with no matches. */
test('an unmatched filter fails usefully without loading Playwright', () =>
{
  const result = runHarness('^NO_SUCH_BROWSER_CHECK$', REJECT_DEPENDENCY);
  assert.equal(result.status, 1);
  assert.match(result.output, /PIT_TEST_FILTER.*NO_SUCH_BROWSER_CHECK.*matched no browser checks/);
  assert.match(result.output, /Clear the filter/);
  assert.doesNotMatch(result.output, /PLAYWRIGHT_DEPENDENCY_WAS_LOADED|0 browser checks passed/);
});

/** Pass a broken regular expression and inspect the diagnostic before a browser can start. */
test('an invalid filter fails usefully before loading Playwright', () =>
{
  const result = runHarness('[', REJECT_DEPENDENCY);
  assert.equal(result.status, 1);
  assert.match(result.output, /Invalid PIT_TEST_FILTER/);
  assert.doesNotMatch(result.output, /PLAYWRIGHT_DEPENDENCY_WAS_LOADED/);
});

/** Use mixed letter case and check that the deliberately failing browser stub was called. */
test('a matching filter remains case-insensitive and reaches browser launch', () =>
{
  const result = runHarness('^nO sErVeR mEaNs nO dAtA', STUB_BROWSER);
  assert.equal(result.status, 1, 'The stub deliberately fails instead of launching Chromium.');
  assert.match(result.output, /MATCHED_FILTER_REACHED_LAUNCH/);
  assert.doesNotMatch(result.output, /matched no browser checks|Invalid PIT_TEST_FILTER/);
});
