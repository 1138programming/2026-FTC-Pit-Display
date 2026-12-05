# FTC Live 8.1.0 compatibility

Use this guide to check a display when FIRST releases a new server. Start with a team's next match. Compare the team number, partner, alliance color, and field with the published schedule. Change the schedule and watch the same screen update.

## What we checked

We checked the Windows BIOBUZZ 8.1.0 package and its public API. The supplied installer has a valid FIRST signature. Its SHA-256 is `9e35e3bee171a49ca73527c8fc5d6583cfec924cc215384101f69fdd38887fc4`. The package defines 27 API paths. The display reads ten of them. The table below covers the event and match states that the package can publish.

The browser checks use made-up event data with the same public fields. Chrome 157 and Edge 158 on Windows opened the HTML from disk and from a local web address. Each browser read a schedule and standings both with and without a test key. We also checked a denied key preflight and rate-limit replies with and without a visible retry time. The FTC installer and server stayed closed throughout. A live venue check still needs the event network, server, and display computer.

The automated tests also make an archived tournament's awards list fail. They check that the next available list shows its own update time and that awards return when the list recovers. A missing event, denied access, or a rate limit stops the search. One test holds the old event's reply while the operator switches events. When the reply arrives, the display skips the old rankings and keeps polling the new event. [Browser checks](../tests/pit-display.test.cjs)

Version 8.1.0 allows cross-origin API reads and accepts the raw key in the `Authorization` header. Its rate-limit reply has no `Retry-After` header. After the first match loads, the normal quota is 30 requests in five minutes. An approved key raises that to 120. The page keeps the same pacing with a key. Each extra display can use part of the event's allowance.

## Follow the event

The scorekeeper's actions can change the schedule in either direction. To check a change, read the event's new status, inspect its published lists, and compare the screen with the expected view. Allow time for the next poll. [FIRST scorekeeper guide, match flow](https://ftc-resources.firstinspires.org/ftc/archive/2027/event/scoring-setup#page=25)

| Scorekeeper action | What FTC Live can publish | What to check on the screen |
|---|---|---|
| Create or set up the event | A **Future** code can appear in discovery before its details are available. Once active, the event can report **Setup** and an empty schedule. | Wait for the scorekeeper to activate the event. An empty list never proves that qualifications ended. |
| Load a practice match | **Practice** and a list of matches loaded on the fields. The public API has no full practice schedule. | The card identifies loaded matches. A loaded robot may still be waiting for the start. |
| Release or change the qualification schedule | **Qualifications** and the published team assignments. The match detail can supply the scheduled time in milliseconds. | Check red and blue, surrogate marks, changed times, and field assignments. A missing time shows a dash. Teams follow the queuers for actual field calls. |
| Start or reset alliance selection | The event can still report **Qualifications** during the draft. **Alliance Selection** is also a public status. Picks may stay private until playoffs. | Keep the published stage. Wait for a public roster before listing picks. A reset can reopen qualifications. |
| Generate playoffs, replay a tie, or add a final | **Playoffs** and the matches that can already be scheduled. Other rounds depend on earlier results. A finals field of zero leaves the physical field open. | Watch for new and withdrawn rows. A field of zero shows **TBD** when the field column is visible. Check the roster when a third team is listed. |
| Present an award during a playoff break | Recipients appear as awards are presented. More matches may follow. | Show public recipients in the awards view. In Automatic, an unfinished published round takes priority. |
| Archive an event | FTC Live reports **Archived**. An awards break can happen earlier. | Automatic shows presented awards at a tournament. With no awards to show, it tries the playoff schedule. With neither list available, it shows qualifications when available. A league meet keeps its qualification view. |

### Follow one match

Read `matchState` and `finished` from a match brief. The brief's `time` records a change to the schedule or a commit. Use the detail's `scheduledTime` for an appointment.

| Action | Public match state | Pit meaning |
|---|---|---|
| Schedule or load | `UNPLAYED` | Scheduled in a schedule view, or Loaded in the practice view. Loading a match alone does not start it. |
| Start autonomous play or hand over to drivers | `AUTO`, `TELEOP` | In progress. Separate fields can be at different stages. |
| End play, then submit the score | `REVIEW`, `SUBMITTED` | Under review, then score submitted. The result may still change. |
| Commit the score | `COMMITTED` and `finished: true` | Finished. It leaves the remaining list. Posting the result to the audience is a separate action. |
| Abort, replay, or edit | A match can return to `UNPLAYED` or `SUBMITTED`. | Use the latest snapshot and refresh changed details. A replay can put a finished match back on screen. |
| Withdraw a playoff fixture | `CANCELLED` or the row disappears | A cancelled row leaves the remaining list. A withdrawn row disappears on the next successful refresh. |

### Check the event format

- **League meet.** It can end after qualifications. At a league tournament, the published rank can include earlier meets. Verify the screen follows that rank and preserves qualification standings during playoffs. [BIOBUZZ league rules](https://ftc-resources.firstinspires.org/ftc/archive/2027/game/manual-14)
- **BIOBUZZ qualifier.** Check ranking score, average match points without fouls, average tips, and average AUTO points against the server. Include a surrogate, a disqualification, and teams tied on an early tiebreaker. A surrogate still plays its assigned match. [BIOBUZZ tournament rules, §13.6](https://ftc-resources.firstinspires.org/ftc/archive/2027/game/manual-13)
- **Division event.** Open each division by its own code. Then open the parent code for inter-division finals and event awards. The parent can have a published bracket without any qualification matches of its own. Check that rows from the previous code clear. [FTC Live dual-division setup](https://ftc-resources.firstinspires.org/ftc/archive/2027/event/scoring-setup#page=53)
- **Playoff format.** Try an incomplete alliance, brackets of different sizes, and an extra final. At FIRST Championship a playoff roster can have three teams and a match uses two robots. If a match row lists three teams, check the note below the card. It identifies a roster and directs teams to field staff to confirm who plays. The six-division Championship format still needs its own event check. [BIOBUZZ playoff rules](https://ftc-resources.firstinspires.org/ftc/archive/2027/game/manual-13) · [Championship rules, §15.3](https://ftc-resources.firstinspires.org/ftc/archive/2027/game/manual-15)

## Repeat the check on an event computer

1. With the scorekeeper, use a disposable offline event. Open that server's `/swagger-docs/` page. Record the server version, event code, browser version, and whether the page opens from a file or a web address. [FIRST API guide](https://github.com/FIRST-Tech-Challenge/scorekeeper/wiki/API-Documentation)
2. Check event discovery and the event details in API v1. For the selected code, compare the qualification list, numbered match detail, loaded matches, rankings, and alliance roster. For API v2, compare the playoff list, named playoff detail, and presented awards. Leave the endpoint's trailing slash in place.
3. Start Automatic midway through an event. Walk through the two tables above, then try a manual view. Move between divisions, reset a stage, and reload after a round changes. Check the event title, rows, standings, and each card's last update.
4. Try the HTML with the site's usual browser permissions. If a key is required, use a scorekeeper-approved key. Check that an unrelated site or missing permission cannot silently pass as a working connection. The display waits five minutes after a visible HTTP 429 with no readable retry time. Use a fixture to test this delay without loading the event server.
5. Record the trigger, public response, and what the team saw for each case. Mark stages the event did not exercise. When a new version changes a public response, add a small fixture to the [browser checks](../tests/pit-display.test.cjs) and rerun the [release checks](developer-guide.md).
