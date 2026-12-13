# Challenge 1: Race GH and build an auto-looter

Run `npm start` from `src`. The prestart step creates a cached gzip copy of the
WebAssembly engine (about 10 MB instead of 38 MB); it is regenerated only when
its source changes. `npm test` prepares the same asset before running tests.
No Godot re-export is needed. The generated gzip is ignored by Git.

Open `/admin.html`. Default login: `admin` / `123456`. It stays the same across server restarts.
`ADMIN_USER` and `ADMIN_PASS` can override these defaults. Use HOST=127.0.0.1 for a
local rehearsal. Use the existing HTTPS deployment for classroom access.

## Lecturer sequence

Open the scoreboard in Projector mode and choose **Start game with automated GH**
in the admin panel. Everyone starts at zero and respawns normally. Hold **Tab**
in the game to see the top ten players with their scores, kills and deaths.
GH uses automatic targeting from the first second. It can
predict where smaller players are heading, plan two pickups ahead and compare
24 escape directions when threatened. Its maximum speed stays
at 200 units per second. It earns its own points. The scoreboard ranks kills,
then orbs, then score.

Ask the class which player looks automated. At five minutes the scoreboard
shows GH's final rank and everyone enters the first 1v1 panel. To begin early,
select **Full lesson (Parts 1–5)** and click **Start selected step**.
Choose **Off** to return to ordinary play. In the 1v1, the race ghost follows a
fixed route and grows at each gate. Students start their own countdown.

For an offline rehearsal, run `node benchmark-gh.js 60 12 216740` from
`src`. The arguments specify rounds per group, opponents and seed. The three
groups use the same starting positions. Scripted opponents steer toward orbs,
or also chase and dodge. GH uses automatic targeting throughout.
This measures strategy against scripts without network latency. It does not
predict a class win rate.

## Five student parts

Start **Full lesson** once. Students advance individually with Next step and can
revisit unlocked parts with the numbered buttons. F3 hides or shows the panel.
Drag the title bar to move it and the lower-right corner to resize it.

1. **Race GH**. Start a three-second countdown and collect all four orbs in
   any order. Each orb counts once. GH follows its usual route.
   Finishing behind GH still counts. The server replaces the course with 96
   respawning orbs and the client removes GH. Choose **Race GH again** for
   an optional rematch. Finish it or switch to any unlocked part to resume
   your previous field with your score and code intact.
2. **Read your position**. Move the mouse outside the panel to steer. Collect
   orbs and watch the coordinates. Select x for left/right. The y coordinate
   controls up/down. No new countdown or race is needed.
3. **Choose a target**. Write `chooseTarget(me, orbs)`. Use `distance(me, orb)`
   to find the nearest orb. If the player is at (0, 0) and the orb is
   `{ id: 7, x: 3, y: 4, val: 1 }`, the distance is 5. Keep the number
   in `bestDistance` and the object in `closestOrb`. Draw a line to the
   object's coordinates and return the object. Run checks the live result.
   Students still steer while their lines update.
4. **Move to your target**. Part 3 supplies the orb. The helper
   `stepToward(me, target)` calculates the horizontal and vertical changes
   for one step. Students use the completed x line as a model for the y line.
   Run stops after the server records a pickup by the bot.
5. **Auto-loot**. Both functions start together. Let students enjoy the result.
   The 30th auto-looted orb freezes that player and brings up **Bot detected!**
   beside a short server patch note. Students can still read the ESP prompt.

The patch note is part of the classroom simulation. The server counts pickups
it confirms during Part 5 auto-looting. Manual pickups, Part 4 tests and time
spent waiting do not count. Stopping and restarting the bot preserves the count.
The trigger is scripted for teaching and does not infer human behaviour.

Ask the class what the server observes when the bot moves. Then ask what it
could observe if the code only reads game data and draws on the screen.
Click **Start Challenge 2** in the admin panel. This opens the lesson in every
game tab, clears freezes, resets scores and removes GH. Late arrivals start in
Part 1. The admin panel shows how many students have joined multiplayer.
**Unfreeze all players** also releases flagged students without resetting the class.

Parts 1 and 2 use individual orb fields so students can change their own score.
Opening Part 3 joins the shared human-only match at zero points in the same tab.
Hold **Tab** outside text fields for the top ten. Each student completes
**List → Entry → Score → Line** at their own pace. Each
correct answer unlocks the next step. A refresh in the same tab keeps the
completed answers until a new lesson, reset or patch.

Choose **Try it live** to see the congratulations panel. **Play with ESP** draws
white lines to classmates. Lines and tags stay white
through the first three bonuses. **Play without ESP** hides the entire overlay. Use **F2** to reopen
the panel and hold **Tab** outside text fields for the top ten. The teacher's
completion indicator counts live ESP use with at least one other player.

### Optional ESP workshop

For debugging, keep a game tab open in the same browser as the admin dashboard.
Start Challenge 2, then click **Debug · Skip to Part 3 play** on the dashboard.
If you have several game tabs, select your player code first. Only that tab
joins the live match and opens the congratulations panel. Students keep their progress.

Choose **More challenge?** for one optional task at a time.

- ★ Fill two expressions per task. Hide your own ID, show classmates as `#B2`,
  then add their score and signed lead to the same tag on the line.
- ★★ Compute distance for the midpoint of the visible line. In bonus 4, color
  the line and tag green when you can eat the other player, red when they can
  eat you and white for ties. Then give everyone tied for the highest score a crown.
  In bonus 6, make the ID of the last opponent who ate you bold. The marker
  follows that player across respawns until another player eats you or they leave.
- ★★★ Write the function bodies for the closest score and the minimap.

**Run** checks the answer against sample players and applies every earned upgrade
together. **Play** returns to the game at any time. Drafts and working answers
stay in the tab for the current lesson. The editor supports up to eight local
variables, arithmetic, comparisons, named math functions, assignment to
`let` variables, braced `if/else` blocks and early returns.
Expand **API & live values** to explore the fields.

Each optional level adds 10% of base movement speed and 0.5× base orb points.
At level eight you move at 1.8× speed and earn 5× orb points. Fractional points
carry over to the next pickup. Kills and the orb counter keep their usual values.
Bonuses persist through respawns and hiding the overlay. A new lesson, reset or
patch clears them. Repeating an exercise never awards another level.

During Challenge 2 the server controls movement and scoring and disables local
prediction. Other modes keep the teacher's settings. The server checks the
returned sample results in order and never receives student code. The examples
are public, so treat completion as a classroom activity, not proof of authorship.

For a rehearsal, open [the local preview](src/test/esp-preview.html) directly
in a browser from the repository. It uses sample data and never joins a match.

<details>
<summary>Teacher notes and hidden discovery</summary>

- For the ID use `player.code === me.code` and `"#" + player.code`.
- For the score use `player.score - me.score` and `gap > 0`.
- For distance use `return round(hypot(player.x - me.x, player.y - me.y));`.
- For the line color use `return me.score > player.score ? "green" : me.score < player.score ? "red" : "white";`.
- For the crown use `return player.score === top;`.
- For **Who ate me?** use `return me.lastKiller?.code === player.code;`.
  The local preview uses C3 as the last killer. In a live game `me.lastKiller`
  starts as `null`. Only the victim receives the event.
- For the rival use `return abs(player.score - me.score);`.
- For the map use `return {x: 80 + player.x / 25, y: 80 + player.y / 25};`.
- Inspect `history`, then `history.GH` for the ghost badge and route replay.
  The server keeps up to 301 position samples of the intro bot in memory.
  If there was no intro, students see the labelled Challenge 1 race route.
  The badge is cosmetic and self-reported. GH never joins the ESP match.

</details>

### Teaching controls

**Skip to coding** starts directly in Part 3 with the live orb field. Both
coding checks still apply. The three optional teacher exercises are separate
from the five student parts. They retain their own checkpoint courses and
message editor. They are unnecessary for the transition to ESP.

Editing code stops the current run. Each function is saved separately in the
student's tab. Progress is scoped to the current lesson and survives refresh.
Starting another activity resets progress while keeping the functions.
Source code stays in the student's browser.

### Lecturer example

```js
function chooseTarget(me, orbs) {
    let closestOrb = null;
    let bestDistance = Infinity;
    for (const orb of orbs) {
        const d = distance(me, orb);
        if (d < bestDistance) {
            bestDistance = d;
            closestOrb = orb;
        }
    }
    if (closestOrb) overlay.lineTo(closestOrb.x, closestOrb.y, 'yellow');
    return closestOrb;
}

function move(me, target) {
    const step = stepToward(me, target);
    return {
        x: me.x + step.dx,
        y: me.y + step.dy
    };
}
```

## Hosting boundaries

Only the participant's own arena is sent during Challenge 1; there is no PvP.
Student code runs in a timed Worker whose response CSP disallows network requests,
imports and child workers. The server never executes submitted JavaScript. Workers
are not hard memory quotas; a student can still damage their own browser with bad
code. Worker output is validated in both the Worker and main page before sending.

The five student parts send up to 20 movement updates per second and receive
up to 10 snapshots per second. The browser draws each step locally and corrects
it when the server acknowledges that input. The server counts pickups and
decides when a race finishes. The optional teacher exercises use the original
ordered course and server positions. Course
data is sent only at setup/reconnect/restart; taken-orb deltas are event messages.
The five-part lesson sends the full orb field on entry and reconnect. Individual
orb pickups update positions using the existing game events.

The engine gzip is about 10.1 MB per uncached download. It supports validators
(304 on unchanged reloads), correct wasm content type, Accept-Encoding negotiation,
and identity fallback. Updated JS/HTML revalidate rather than keeping stale code.
Budget both initial downloads and ongoing WebSocket egress in the Render dashboard.

Existing server limits remain: 40 players, 4 KB inbound WebSocket payload, 60
messages/second per socket with a bounded burst. Challenge snapshots skip clients
with more than 16 KB queued output. The browser skips sends above 8 KB queued.
Session pool: 80 records; disconnected sessions expire after 30 minutes. Arena,
score, round, attempt and monotonic sequence are validated on the server. Server-time
movement credit prevents bursts manufacturing travel time. Audit logs cap at 300
events, API responses at 100 events, race histories at 8 entries, feedback at one
message/second and personal resets at one/second. These limits are outside the
teaching acceptance policy, so a permissive race remains winnable.

The intro uses one shared server bot. Personal race ghosts run in the browser. No extra sockets, packages or containers are needed.
Assets are compressed once at startup, rather than once per download. Free-tier
capacity still needs a bounded rehearsal on the actual deployment.

## Verification

Run `npm test` from `src`. The tests cover the handoff from the race to
free movement, ordered panel unlocks, coloured target lines, function reuse,
live pickups, individual freezes, reconnection, teacher controls and the
optional exercises. Tests cover the 30th pickup, reconnect and teacher release.
Rehearse the lesson on the classroom network to check latency.

## Connection recovery

Startup is guarded against concurrent calls while the session request is in flight.
A lost or expired connection retries automatically; its notice clears once game
state arrives. Overlapping reloads and same-browser tabs no longer reject each
other. Each connection receives an independent copy of the race state, with no
mutable checkpoint or progress objects shared between players. Reconnection can
restore the most recent active session state before the old socket has closed.
The 40-player connection cap and other traffic bounds still apply.

Admin background requests return a plain 401 without a browser login challenge.
After a failed login check, polling pauses and a Sign in again button reloads the
page only when clicked. The native login prompt appears on protected page navigation.
