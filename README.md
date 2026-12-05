# FTC Live pit display

This is an independent, read-only pit display for FIRST Tech Challenge events. It reads the schedule and standings from the event's FTC Live server.

Between matches, teams work on their robots in the pit. Use this shared screen to find your team's next match, field, alliance color, and partner. Follow the event queuers when they call you to the field. [FIRST Field Operations Guide](https://ftc-resources.firstinspires.org/ftc/archive/2027/event/field-ops-guide)

## For teams at the screen

- Look for your team number under **Red** or **Blue**. Read across that row for the match and field. **TBD** means field staff will choose the field. A dash means the display has no start time yet. Times can change.
- An asterisk beside a team means it plays that qualification match as a *surrogate*. That match does not count toward its rank. When a playoff alliance has three teams, the screen lists the roster. Check with your alliance and field staff about who plays. [BIOBUZZ tournament rules](https://ftc-resources.firstinspires.org/ftc/archive/2027/game/manual-13) · [Championship rules](https://ftc-resources.firstinspires.org/ftc/archive/2027/game/manual-15)
- The **Rankings** card shows qualification standings, even during playoffs. **RS** is the average ranking points per match for BIOBUZZ. Each card has its own update time. **Live** means the screen can reach FTC Live. For the state of a match, read its row.
- In **Automatic**, the screen follows the event stage from FTC Live. During practice it can show matches FTC Live has loaded. The full practice schedule may be unavailable. Later it can show qualifications, alliance picks, playoff matches, and awards as they become public. League meets have no playoffs or judged awards. [League rules](https://ftc-resources.firstinspires.org/ftc/archive/2027/game/manual-14)

## For event volunteers

### Set up the display

Ask the scorekeeper for the scoring server's address, the event code, and any approved API key. Connect the display computer to the network they specify. The only file you need is `pit-display.html`.

1. Copy the file to the display computer. If you download the project with **Code → Download ZIP** on GitHub, extract it first.
2. Open the file in Chrome or Edge, or open the local web address your event staff gave you. You should see a schedule card, a rankings card, and a gear button.
3. Open **Settings** (the gear). Enter the **FTC Live server URL**. Copy the whole base address, including the port if one is listed. Enter the API key if you have one.
4. Type the **Event code**, or choose **Load events** and select your event. At a divided event, use your division's code. Ask the scorekeeper which code to use for finals.
5. Choose the **Game / season**. Leave **Display view** on **Automatic** for normal use. Select **Save settings**.
6. Check the event name and compare one published match with the scorekeeper's schedule. The list may appear before its start times. To fill a TV, open Settings, choose **Enter fullscreen**, and close Settings. On Windows, you can also press **F11**.

Most settings stay in this browser. The API key stays in this tab and works only with the server you entered it for. **Enter the key again after a reload, in a new tab, or when you change the server's host, port, or protocol (HTTP or HTTPS).** The server and browser must both allow the page to connect. For help finding the scoring computer's address, see the [FTC Live Setup Guide](https://ftc-resources.firstinspires.org/ftc/event/scoring-setup).

We checked the FTC Live BIOBUZZ 8.1.0 package and tested the display in Chrome and Edge with sample replies. [Server compatibility guide](docs/compatibility.md)

An operator controls this screen through **Settings** on the display computer. The page reads the API and stays outside FTC Live's managed display list. **Load events** only lists event codes. The scoring server can still see API activity, including requests that use an approved key.

### Run the screen

| Control | When to use it |
|---|---|
| Display view | Use **Automatic** to follow the event. Choose a named view to stay on it. A view can be empty until the scorekeeper publishes its data. |
| Matches to display | The default hides finished and cancelled matches. Choose **Full schedule** to see them. |
| Game / season | Pick the event's game for the right ranking labels. Use **Generic FTC** for a game without its own profile. |
| Refresh interval | The page waits this long after each round of updates. The default is 60 seconds. |
| Query interval | Each request waits its turn, even when you load events. The default is 15 seconds. Ask the scorekeeper before you lower it. Several screens may share one limit. |
| Scroll speed | The default is 20 pixels per second. For automatic scrolling, close open dialogs and move the pointer and keyboard focus off the card. Use the wheel, touch, or keyboard to scroll by hand. |
| Event time zone | Enter a zone such as `America/Los_Angeles` if the times are wrong. Without an override the page uses the event's zone if supplied, then the computer's zone. |

Wide screens show the cards side by side. Narrow screens stack them. When the computer is set to reduce motion, scroll the cards by hand.

### Connection problems

Open **Help** beside the gear and read the last issue. Compare what you see with the scorekeeper's copy of FTC Live.

| What you see | What to do |
|---|---|
| Both cards are empty | Check the network, server address, port, event code, and API key. Check that FTC Live has published a schedule or standings for that code. |
| The browser blocks access | Ask event staff to check browser access to the local network and which page addresses FTC Live allows. They may give you a local web address to open. |
| Access denied | Ask the scorekeeper to confirm that your key is approved. Enter it again in Settings. |
| Only one card has data | Read Help. Check the selected view. Standings, alliance picks, and award recipients may be published at different times. |
| An archived tournament shows matches | In **Automatic**, the screen looks for awards, then playoff matches, then qualifications. Choose **Full schedule** to see finished matches. Check **Help** if a list failed to load. |
| No remaining matches | Choose **Full schedule** to see matches already marked finished. |
| Too many requests | Leave the page open. It waits for the server's delay, or five minutes if the server gives no usable delay. Ask about a longer query interval if several screens share the server. |
| Times are missing | Wait for the match details to load. Some times may still be private or unset. Check the latest schedule with event staff. |
| The screen cannot read the server's reply | Share the message in Help and the server version with the student maintainers. [Server compatibility guide](docs/compatibility.md) |

## Screenshots

Both screens show the same sample event. Q13 is under review on field 1 while Q14 is in progress on field 2. In Q15, the asterisk marks team 22416 as a surrogate.

**Widescreen (1920 × 1080)**

![Widescreen pit display showing the match schedule and rankings side by side](docs/images/demo-widescreen.png)

**[Portrait (1080 × 1920)](docs/images/demo-portrait.png)**

<img src="docs/images/demo-portrait.png" alt="Portrait pit display with the match schedule above the rankings" width="360">

[See the alliance, playoff, and awards screenshots.](docs/images/after-qualifications/README.md)

## For student maintainers

New to the project? [Make your first edit](docs/developer-guide.md#make-your-first-edit). To change how a match gets from FTC Live to a team’s screen, [follow one refresh through the code](docs/developer-guide.md#follow-a-match-to-the-screen).

This project uses the [MIT License](LICENSE.md).
