# Maintain the FTC pit display

Start with the first edit below. Use the later sections when you need to change a season, trace a bug, or hand a release to an event volunteer. For instructions to use the screen at an event, see the [operator guide](../README.md).

## Make your first edit

The app is one file, [pit-display.html](../pit-display.html). Its HTML names the controls, its CSS lays out the cards, and its JavaScript reads FTC Live and fills the tables. This project has no backend. The scorekeeper runs FTC Live on a separate computer.

1. Clone the repo with Git. Open the project **folder** in VS Code so it can find the test tasks. Install the Node.js version in [.nvmrc](../.nvmrc). Open **Terminal → New Terminal** in the folder that contains `package.json`. Run `node --version` and check that its number matches `.nvmrc`. If it shows an older version, restart VS Code after you switch Node versions and check again.
2. Install the locked test tools and their matching browser. On Windows, use the commands below. On Linux, add `-- --with-deps` to the browser install command.
3. Run the tests once. Check that both the Node tests and the browser checks pass before you change anything.

```sh
npm ci
npm run browser:install
npm test
```

4. In `pit-display.html`, find **Team theme** at the top of the CSS. Set `--team-accent` to `#74419c` and save. In VS Code, open **Run and Debug**, choose **Open pit display in Edge** or **Open pit display in Chrome**, and press **F5**. Look for a purple stripe under the event name. Open **Help** to try a control. Both work without an event.
5. Undo the practice edit if you do not want to keep it. Run **Tasks: Run Test Task → Test pit display** or `npm test`. Copy just the HTML file when you share the app. Keep the MIT license comment inside it.

### Try a match without an event

After setup, the browser tests work offline. Playwright opens the same HTML file as a volunteer would. A test answers the browser's requests with sample data and moves the test clock ahead between updates.

Run this example from PowerShell in the repo folder. It checks that a match list, rankings, and times load. It also checks that a team name containing markup stays plain text.

```powershell
$env:PIT_TEST_FILTER = 'Read-only API loads'
npm run test:browser
Remove-Item Env:PIT_TEST_FILTER
```

Open `output/playwright/qa-populated-1920.png` to see the result. In [the browser tests](../tests/pit-display.test.cjs), find the check named **Read-only API loads** and compare its sample teams with the picture. To repeat this with FTC Live and a practice event on an isolated network, use the [compatibility guide](compatibility.md).

## Make a common change

| Change | Where to start | Check your work |
|---|---|---|
| Wording in Settings or Help | Search for the visible phrase inside the HTML file. | Reload, open the dialog, and read it as an event volunteer. |
| What a setting does | `submitSettings` calls `readSettingsForm` to check the entries. `applySettings` decides whether to reconnect. `loadEventChoices` reads the address in the open form when the volunteer clicks **Load events**. | Try saving and cancelling. Saving a new event starts fresh requests. Changing only the time zone redraws the cards and keeps their update times. |
| Your team's look | In **Team theme**, set `--display-font` to a font installed on the display PC. Use `--panel-background` and `--row-stripe` for the card and alternate rows. | Read text from across the room. Keep enough contrast for team numbers and preserve the red and blue alliance labels. |
| Spacing | Change `--panel-gap` for the space between cards or `--row-padding` for row height. Wide screens share header and footer rows. | Run the browser tests. Check a wide and a portrait screenshot, long names, scrolling, and keyboard focus. |
| A card title or empty message | Find the view in `PRIMARY_VIEWS`. For a message about remaining matches, look in `renderSchedule`. | Try **Full schedule** and **Remaining matches** with a finished match. Also try an empty list. |
| A new season | Find `GAME_CONFIG`. Add a profile with its own stable ID, name, season, ranking labels, notes, and manual link. | Compare the columns with the season manual and with one published ranking row. Test missing values and saved settings. |
| A server change | Start at `FtcLiveApi`, then read the installed server's API docs. | Add a sample of each changed public response to the tests. Check both success and missing-data cases. [Compatibility guide](compatibility.md) |

### Write clear JavaScript

- Write one statement per line. In classes, functions, and methods, put the opening brace on its own line, then indent the body below it. Do the same for callbacks that use braces.
- Use braces around the body of each `if`, `else`, and loop, even for one line. Put the opening brace on its own line below the branch or loop. You can chain branches with `else if`.
- Separate each control block from the statements around it with a blank line. This applies next to a variable, a function call, or another block. Keep each `if`/`else if`/`else` chain together. Keep `catch` and `finally` with their `try`.
- Leave a blank line around each function definition. Keep its comment with the function. Put parentheses around arrow function parameters, even a single one like `(row)`. An arrow callback can return a single expression without braces, as the filter below does.
- Wrap each comparison used with `&&` or `||` in parentheses. A simple flag can stand on its own, as in `!row.finished`. When you mix `&&` and `||`, also group the checks that belong together.
- Add a short JSDoc comment above each function. Describe what it does. For functions with inputs or a result, name what goes in and what comes back. Include units for values such as a delay in milliseconds.

In this example, the full schedule includes every match. The remaining schedule hides finished and cancelled matches.

```js
const visibleRows = scheduleRows.filter((row) =>
  (settings.scope === 'all') || (!row.finished && (row.state !== 'CANCELLED'))
);

if (visibleRows.length === 0)
{
  emptyPanel('schedule', 'No matches to show', '', 'ok');
}
```

Open the project folder in VS Code to use its brace settings. Run `npm run test:unit` to check these rules in the app and its JavaScript tools and tests.

### Add a season

Map each label to the field FTC Live returns. For BIOBUZZ, `rankingPoints` supplies **RS**. The three tie breakers, `tbp1`, `tbp2`, and `tbp3`, supply **Avg Match**, **Avg Tips**, and **Avg AUTO**. Compare them with the ranking table in the tournament rules. The server supplies the numbers. A profile controls the labels and help text. [BIOBUZZ tournament rules](https://ftc-resources.firstinspires.org/ftc/archive/2027/game/manual-13)

Set `defaultProfile` when new installations should use your season. Preserve saved profile IDs so returning users keep their choice. The generic profile handles unknown IDs. Test both an existing browser profile and a fresh one. When checking league or championship data, compare the screen with that event's published standings and alliance lists. The match formats differ. [League rules](https://ftc-resources.firstinspires.org/ftc/archive/2027/game/manual-14) · [Championship rules](https://ftc-resources.firstinspires.org/ftc/archive/2027/game/manual-15)

## Follow a match to the screen

Suppose a volunteer leaves the display on **Automatic** as an event enters playoffs. Open `pit-display.html` and search for these function names to follow the change.

1. **Read the event.** `startDisplay` calls `connect`. With a server and event selected, `connect` starts the first `poll`. When a poll reads event details, `applyEventInfo` updates the header. A stage change in Automatic sends it to `followEventStage`, which selects the playoff schedule.
2. **Choose what to show.** `refreshCards` starts the main card and the standings. Follow `refreshMainCard` into `showSelectedView`. It asks for the playoff matches and can show published alliance picks while the bracket is pending. A manual choice in Settings takes priority over the event stage.
3. **Build a row.** `renderSchedule` filters matches for the chosen scope. `scheduleMatchRow` builds the row and `matchAllianceCell` fills in each side’s teams and marks surrogates. Use `textContent` for names from the server. `PanelScroller` moves long tables and pauses when a viewer interacts with a card. Its duplicate rows are hidden from screen readers.
4. **Fill a missing time.** `hydrateTimes` requests match details through the same queue. `showMatchTimeUpdate` redraws the schedule when a detail changes. A successful read updates that card’s time. The rankings card keeps the time of its own last successful read.

**When the event is archived.** In Automatic at an archived tournament, `refreshCards` waits for `showArchivedEvent` to finish trying the published lists before it requests rankings. This lets the standings load even when the awards request keeps failing. An archived league meet stays on qualifications.

**When a volunteer switches events.** A reply from the old event may arrive after the new one opens. `isCurrentPoll` checks which connection started the read. `isCurrentSelection` also checks whether the main card still shows the same view and schedule. Keep those checks after a wait and before drawing rows. To test this case, use `Archived Auto retires a pending fallback` as the filter in the [browser test example](#try-a-match-without-an-event). The check holds the old reply, switches events, then verifies that only the new event keeps polling.

### API contract

Use the installed server's `/swagger-docs/` page to check routes, fields, and units. Replace `{code}` with the selected event code. Keep the trailing slash in each GET. For examples of event states and checks against BIOBUZZ 8.1.0, see the [compatibility guide](compatibility.md). FIRST also maintains [API documentation](https://github.com/FIRST-Tech-Challenge/scorekeeper/wiki/API-Documentation).

| GET path | What the app reads |
|---|---|
| `/api/v1/events/` | Event codes for Settings. |
| `/api/v1/events/{code}/` | Event name, stage, format, and field count. |
| `/api/v1/events/{code}/matches/` | Qualification match list with team assignments and match states. |
| `/api/v1/events/{code}/matches/{number}/` | Match details with the scheduled time. |
| `/api/v1/events/{code}/matches/active/` | Matches loaded on the fields. |
| `/api/v1/events/{code}/rankings/` | The standings and their metrics. |
| `/api/v1/events/{code}/elim/alliances/` | Published alliance rosters. |
| `/api/v2/events/{code}/elims/` | Published playoff matches. |
| `/api/v2/events/{code}/elims/{name}/` | Playoff details. Use the lowercase match name. |
| `/api/v2/events/{code}/awards/` | Awards and presented recipients. |

FTC Live 8.1.0 reports seven event stages. In **Automatic**, Future, Setup, and Qualifications normally use the published qualification list. A division-finals event can open directly on its playoff schedule. Practice shows only the matches the server has loaded. Alliance Selection shows the published picks. Playoffs uses the published bracket, with picks while the bracket is pending. A manual view uses the list the volunteer chose.

An archived league meet keeps its qualification schedule. Other archived events try awards, then playoff matches, then qualifications. If one list has a bad reply, the display can show the next usable list with its own update time. **Help** names the source that failed. A denied key, a missing event, or a rate limit stops the search for that round.

Keep the event stage separate from the state of one match. A match can be scheduled, running, under review, submitted, finished, or cancelled. Read start times from `scheduledTime`. The brief's `time` field helps detect revisions. When stage data is missing, let published matches and their completion flags guide the view. A waiting team or an empty list alone cannot tell you a stage has ended. Check each poll for new rounds and presented awards.

### Request scheduling, caching and storage

If a request has yet to start, look in `RequestGate.runWhenReady`. It spaces request starts by 15 seconds by default, with a minimum of 10. Event discovery, match details, and retries all join this queue. Tabs can share the wait through local storage and Web Locks. The refresh timer starts after a poll finishes.

If a request reached FTC Live and failed, look in `FtcLiveApi.throwHttpError`. It uses the HTTP status and any error code to describe the failure. `RequestGate.recordCooldown` records how long other requests to that server must wait. Both **Load events** and **Save settings** check the server’s protocol, host, and port before using the tab’s API key.

| Event | What the code does |
|---|---|
| A request takes more than eight seconds | Stops waiting. If an HTTP error status already arrived, the display keeps that status even if the error message stalls. Otherwise a stalled read reports a timeout. |
| A network or server error occurs | Waits 30, 60, 120, then 300 seconds on repeated failures. A successful call clears this sequence. |
| The server responds with HTTP 429 | Reads `Retry-After` as seconds or an HTTP date. If the header is missing or unreadable, waits five minutes. Honors the wait even when a user cancels the request. |
| A match brief changes | Checks its phase, ID, and revision. Changed briefs can fetch details again. Unchanged details are eligible for another check after five minutes. |
| FTC Live replies with 503 and `NOT_READY` | The alliance list, playoff schedule, or playoff match detail can still be pending. A pending playoff detail waits at least 30 seconds before a retry. An awards 503 uses the usual server cooldown. |
| A tab reloads | Restores preferences and the server's wait when local storage is available. The tab needs a fresh key. |

A saved preference uses the key `ftc-pit-display-v1`. Shared timing data uses `ftc-pit-request-gate-v1:{origin}`. Keep access keys out of saved settings, examples, screenshots, and logs.

## Test and share a release

- `npm run test:unit` checks the request queue, the browser test runner, and the JavaScript style rules. `npm run test:browser` runs the display in headless Chromium. `npm test` runs both. Keep sample data inside the tests so every copy of the HTML opens against the user's chosen server.
- Browser checks cover missing data, changed events, rate limits, and view changes, as well as layout and motion. If a check fails, read its name, inspect the expected and actual values, then run just that check with `PIT_TEST_FILTER`. Clear the filter before the full run.
- The [workflow](../.github/workflows/tests.yml) reads the Node version from `.nvmrc`, installs the locked tools and Chromium, and runs the suite. It retains screenshots for seven days. For a Node update, check `engines.node` and `.nvmrc` together. For a Playwright update, commit the exact version and the new lockfile. Reinstall its matching Chromium before running the suite.
- Keep the page self-contained. Open the copy you plan to give a volunteer. Confirm the dialogs work, check the wide and narrow layouts, and run the [server checks](compatibility.md) before claiming support for a new FTC Live version. Distribute `pit-display.html`.

### Refresh the example screenshots

Run `npm run screenshots` from the repo folder when the layout or sample event changes. In a fresh clone, run `npm ci` and `npm run browser:install` first. On Linux, use `npm run browser:install -- --with-deps`. The command opens the HTML in Chromium and supplies sample event data, so you can take all eight pictures without a scoring server.

To change the sample teams, matches, or awards, edit [the capture script](../tests/capture-demo.cjs). Review both [README images](../README.md#screenshots) and all six [gallery images](images/after-qualifications/README.md). Check the wide and portrait views for each stage. Make sure the rows fit and the team numbers, field, standings, and award recipients match the sample. Commit the changed PNGs under `docs/images/` with the change that produced them.

### Check the reading level

Use the optional [readability script](../tools/readability.py) when you change the guides or the help text. The commands below set up a Python environment in your clone's ignored output folder. Run them in PowerShell. On Linux or macOS, use `output/readability/bin/python` as the environment's Python command.

```powershell
python -m venv output/readability
.\output\readability\Scripts\python -m pip install textstat==0.7.13
.\output\readability\Scripts\python -m nltk.downloader cmudict
.\output\readability\Scripts\python tools/readability.py
```

The script reports US English Flesch–Kincaid grade levels. Aim for grade 9 or lower in the README and 12 or lower elsewhere. It scores Markdown prose, in-page help and hints, JSDoc comments, and Python docstrings in project files. It skips the license, code samples, link targets, and files ignored by Git. Read a section aloud as well. Keep team terms, field names, and commands exact when you break up long sentences.
