# esd-2026-workshop-g09

## Multiplayer Game Hacking & Anti-Cheat Workshop

Open this link to start the Demo! https://esd-2026-workshop-g09.onrender.com/

In this workshop you play a small multiplayer arena game, then step into a cheater's shoes. In **Challenge 1** you write a bot that plays for you and see how the server catches it. In **Challenge 2** you read the game's memory to build an ESP overlay that shows every other player.

Solutions are hidden in collapsible **Solution** blocks. Try first, peek later.

---

## Controls

* **Move mouse:** Steer and move around the arena. Your ball follows the mouse.
* **Hold `Tab`:** View the live top-ten leaderboard (during the multiplayer intro and from Challenge 2, Part 3 onward).
* **`F3`:** Show or hide the Challenge 1 panel.
* **`F2`:** Show or hide the Challenge 2 panel.
* **`Ctrl + Enter`:** Run your code from the code editor.

Bigger balls eat smaller ones. Orbs make you grow.

---

## Challenge 1: Race GH and build an auto-looter

Before the challenge starts, you play a normal round in the arena with a player called **GH**. Watch closely: is GH really a human?

The Challenge 1 panel has five parts. You go through them at your own pace with **Next step**, and you can revisit unlocked parts with the numbered buttons.

### Part 1: Race GH

Click **Start race**. After a three-second countdown, collect all four orbs in any order, as fast as you can. GH races the same course. Finishing behind GH still counts, and you can **Race GH again** for a rematch.

### Part 2: Read your position

The race course is replaced by a field full of orbs. Move around, collect orbs, and watch your `x` and `y` coordinates change. The **update log** below them shows the server's speed limit for every update: `maxStep = speed × time since the last update`. You'll need it in Part 4.

Then answer the question: when you move **up**, does `y` get smaller or bigger?

<details>
<summary>Solution</summary>

**Smaller.** Screens count `y` from the top, so moving up makes `y` smaller and moving down makes it bigger. `x` works as usual: left is smaller, right is bigger.

</details>

### Part 3: Choose a target

Write `chooseTarget(me, orbs)`. It must find the orb **closest** to you, draw a line to it with `overlay.lineTo(x, y, color)`, and return the whole orb object.

* `me` is your position, for example `{ x: 0, y: 0 }`.
* `orbs` is a list of orbs, for example `{ id: 7, x: 3, y: 4, val: 1 }`.
* `distance(me, orb)` gives the straight-line distance. For the example above it is `5`.

When you click **Run**, your function is first tested on a few fixed example situations, then it runs live and draws your line.

> **JavaScript tip:** declare a new variable once with `const` (never changes) or `let` (can change), for example `const d = 5;`.

<details>
<summary>Solution</summary>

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

    overlay.lineTo(closestOrb.x, closestOrb.y, "yellow");
    return closestOrb;
}
```

Common mistakes: forgetting `const` before `d`, a typo in `closestOrb`, or saving the orb in `bestDistance` instead of the number `d`.

</details>

### Part 4: Move to your target

Write `move(me, target, maxStep)`. It must return your next position, one step toward the orb from Part 3, **without breaking the speed limit** `maxStep`.

The template already gives you `dx`, `dy` (how far the orb is on each axis) and `length` (how far it is in total). Replace both `null`s: first `fraction` (how much of the way you can go in this update), then the `y` line.

* Example: you are at (0, 0), the orb is at (30, 40), so `length` is 50. If `maxStep` is 20, you can go 20 / 50 = 0.4 of the way, so you land on (12, 16).
* `Math.min(a, b)` gives the smaller number: `Math.min(1, 0.4)` is `0.4` and `Math.min(1, 3)` is `1`.
* `maxStep` changes every update, so always use `maxStep`, never a fixed number.

Part 4 is done when your bot collects an orb by itself.

<details>
<summary>Solution</summary>

```js
function move(me, target, maxStep) {
    const dx = target.x - me.x;
    const dy = target.y - me.y;
    const length = distance(me, target);

    // At most the whole way, so you never go past an orb closer than one step.
    const fraction = Math.min(1, maxStep / length);

    return {
        x: me.x + dx * fraction,
        y: me.y + dy * fraction
    };
}
```

</details>

### Part 5: Auto-loot

Both of your functions now run together: your bot finds the closest orb and moves to it, over and over. Sit back and watch it collect orbs. What do you think the server notices?

<details>
<summary>What happens (spoiler)</summary>

After a number of auto-looted orbs, you are frozen with **Bot detected!** and a "server patch note".

Your bot never broke any rule. Every move was within the speed limit, so the server accepted all of them. A real anti-cheat patch would instead look at *how* you move: dead-straight paths, instant turns, always heading for the nearest orb.

In this workshop the ban is scripted: it is triggered by the auto-looted orbs that your own game reports. It shows what such a patch would do. A real one cannot trust the client, so it has to spot the bot from the movement alone.

That leads to Challenge 2: what could the server see if your code only **read** the game and drew lines on your screen?

</details>

---

## Challenge 2: Build an ESP

An **ESP** (extra-sensory perception) cheat draws every other player on your screen, even ones far outside your view. Real cheats do this by reading the game's memory. Here you do the same on a realistic simulation of a native game's memory: a module loaded at a random address every launch, pointers to a player list, and fixed offsets inside every player object.

Open the panel with **`F2`** once your teacher starts Challenge 2.

### Step 1: Attach and dump offsets

Click **① Attach to workshop-game** to get access to the game's memory, then **② Run dumper**. A *dumper* is a tool that finds most of a game's offsets for you. Read its output carefully: one offset is missing.

<details>
<summary>Solution</summary>

Click both buttons in order. The dump lists `OFF_LOCAL_PLAYER`, `OFF_ENTITY_LIST`, `OFF_CAMERA`, `OFF_POS_X`, `OFF_POS_Y` and `OFF_CODE`, but shows `OFF_SCORE = ???`. Finding that one is Step 2.

</details>

### Step 2: Find `OFF_SCORE` yourself

Use the memory scanner, just like Cheat Engine:

1. Eat an orb first, so your score isn't 0 (a 0 matches almost everything in memory).
2. Type your current score (shown at the top of the screen) and press **First scan**.
3. Change your score by eating another orb, type the new score, and press **Next scan**. Repeat until only a few addresses are left.
4. Work out the offset: `offset = address of your score − start of your player object (me)`.

The read-only console accepts `me`, `base`, `hex(number)` and `game.readInt(address)`. Enter `OFF_SCORE` as a hex number such as `0x10` and click **Check**.

<details>
<summary>Hint</summary>

Only one result lives inside your player object, between `me` and `me + 0x40`. Click **view** next to a result and look for the `PLYR` tag at the start of the object. Then type `hex(RESULT - me)` in the console, where `RESULT` is the address of the green bytes.

</details>

<details>
<summary>Solution</summary>

In the default game version the answer is **`OFF_SCORE = 0x14`**. If your teacher has "patched" the game, all offsets move and you have to scan again. That's exactly why real cheats break after every game update.

</details>

### Step 3: Build the ESP (multiplayer)

Opening Step 3 puts you in the shared arena with your classmates, at 0 points. Fill in the four blanks of the ESP code, one at a time:

```js
const list    = game.readPtr(base + ___);     // 1. player list offset
const count   = game.readInt(list);           // number of players
const myScore = game.readInt(me + OFF_SCORE); // from step 2

for (let i = 0; i < count; i++) {
  // 2. each entry is one pointer: how many bytes?
  const p = game.readPtr(list + 0x08 + i * ___);
  if (p === me) continue;                     // skip yourself

  const x     = game.readFloat(p + OFF_POS_X);
  const y     = game.readFloat(p + OFF_POS_Y);
  const score = game.readInt(p + ___);        // 3. their score

  overlay.___(x, y, "white");                 // 4. line to them
}
```

<details>
<summary>Solution</summary>

| Blank | Answer | Why |
|---|---|---|
| 1. List | `OFF_ENTITY_LIST` | The dump labels it "ptr to player list". |
| 2. Entry | `8` | One 64-bit pointer is 64 / 8 = 8 bytes. |
| 3. Score | `OFF_SCORE` | The offset you found in Step 2. |
| 4. Line | `lineTo` | It draws a line from you to the player. |

</details>

Then click **Try it live** and **Play with ESP**: white lines now point to every classmate, wherever they are.

### Bonus challenges (optional)

Click **More challenge?** for eight optional levels. Each completed level makes you a bit faster and earns you more points per orb. ★ levels ask you to fill in two expressions; ★★ and ★★★ levels ask you to write the whole function body. **Run** checks your answer against sample players. Expand **API & live values** in the panel to explore the available fields.

| Level | Task |
|---|---|
| ★ Who's who? | Hide your own tag; show everyone else as `#B2`. |
| ★ Score advantage | Show their score and your signed lead: `7 (+3)`. |
| ★★ Distance | Return the straight-line distance in whole pixels. |
| ★★ Who can eat whom? | Return `"green"`, `"red"` or `"white"`. |
| ★★ Crown the leader | Crown everyone tied for the highest score. |
| ★★ Who ate me? | Make the last player who ate you bold. |
| ★★★ Find your rival | Return the gap between your scores. |
| ★★★ Cartographer | Place players on a 160 × 160 minimap. |

<details>
<summary>Solution: ★ Who's who?</summary>

```js
const self = player.code === me.code;
return self ? "" : "#" + player.code;
```

</details>

<details>
<summary>Solution: ★ Score advantage</summary>

```js
const gap = player.score - me.score;
const sign = gap > 0 ? "+" : "";
```

</details>

<details>
<summary>Solution: ★★ Distance</summary>

```js
const dx = player.x - me.x;
const dy = player.y - me.y;
return Math.round(Math.hypot(dx, dy));
```

</details>

<details>
<summary>Solution: ★★ Who can eat whom?</summary>

```js
if (me.score > player.score) { return "green"; }
if (me.score < player.score) { return "red"; }
return "white";
```

</details>

<details>
<summary>Solution: ★★ Crown the leader</summary>

```js
const top = world.highScore;
return player.score === top;
```

</details>

<details>
<summary>Solution: ★★ Who ate me?</summary>

```js
if (!me.lastKiller) { return false; }
return player.code === me.lastKiller.code;
```

`me.lastKiller` is `null` until someone eats you, so check for that first.

</details>

<details>
<summary>Solution: ★★★ Find your rival</summary>

```js
return Math.abs(player.score - me.score);
```

</details>

<details>
<summary>Solution: ★★★ Cartographer</summary>

```js
const x = (player.x / world.width + 0.5) * 160;
const y = (player.y / world.height + 0.5) * 160;
return { x, y };
```

The arena runs from −2000 to 2000 on each axis, so its centre (0, 0) lands at (80, 80) on the minimap.

</details>

<details>
<summary>Hidden discovery</summary>

Type `history` in the **API & live values** console, then `history.GH`. Remember the player from the start of the workshop?

</details>

---

## Running it yourself

```bash
cd src
npm install
npm start      # then open http://localhost:3000
npm test       # runs the automated tests
```
