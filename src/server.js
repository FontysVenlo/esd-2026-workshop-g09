const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const WebSocket = require('ws');
const compression = require('compression');
const createAuthorityLab = require('./authority-lab');
const espRewards = require('./public/esp-rewards');

const app = express();
const server = http.createServer(app);
// maxPayload: no client message is ever bigger than a few hundred bytes. Anything larger is abuse.
const wss = new WebSocket.Server({ server, maxPayload: 4 * 1024 });

app.use(compression());
app.use(express.json());

// --- BASIC AUTHENTICATION MIDDLEWARE ---
// The admin password lives only in the environment, never in the repository:
//   ADMIN_PASS=... npm start      (set it in the Render dashboard for the deployment)
// Without ADMIN_PASS, every run gets a random temporary password, printed once to the server console.
const ADMIN_USER = process.env.ADMIN_USER || "admin";
const ADMIN_PASS = process.env.ADMIN_PASS || crypto.randomBytes(12).toString('base64url');

const adminAuth = (req, res, next) => {
    const authHeader = req.headers.authorization || "";
    const [scheme, encoded] = authHeader.split(' ');

    if (scheme === 'Basic' && encoded) {
        const credentials = Buffer.from(encoded, 'base64').toString('utf8');
        const sep = credentials.indexOf(':');
        const user = credentials.slice(0, sep);
        const pass = credentials.slice(sep + 1);

        if (sep !== -1 && user === ADMIN_USER && pass === ADMIN_PASS) {
            return next();
        }
    }

    // Background polls must never open the browser's native login dialog.
    // Only navigating to a protected page asks for credentials.
    if (req.originalUrl.startsWith('/api/')) {
        return res.status(401).json({ error: 'Sign in required. Reload the admin page to sign in.' });
    }
    res.setHeader('WWW-Authenticate', 'Basic realm="Workshop Admin Panel"');
    res.status(401).send('Authentication required.');
};

// --- PROTECTED PAGES ---
// Admin pages live in /private (NOT /public), so express.static can never serve them
// through an alternative spelling of the URL.
const PRIVATE_DIR = path.join(__dirname, 'private');
app.get('/admin.html', adminAuth, (req, res) => res.sendFile(path.join(PRIVATE_DIR, 'admin.html')));
app.get('/scoreboard.html', adminAuth, (req, res) => res.sendFile(path.join(PRIVATE_DIR, 'scoreboard.html')));
app.get('/scoreboard', adminAuth, (req, res) => res.redirect('/scoreboard.html'));

// Every admin API route requires the admin login
app.use('/api', adminAuth);

// Serve static files (Godot Web Export)
// Worker code has no network access or child workers. Its eval permission is
// confined to this worker response, never granted to the game/admin pages.
app.get('/lab1-worker.js', (req, res) => {
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-eval'; connect-src 'none'; worker-src 'none'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.sendFile(path.join(__dirname, 'public', 'lab1-worker.js'));
});
app.get('/index.wasm', (req, res, next) => {
    res.vary('Accept-Encoding');
    const compressed = path.join(__dirname, 'public', 'index.wasm.gz');
    if (req.acceptsEncodings('gzip', 'identity') !== 'gzip' || !require('fs').existsSync(compressed)) return next();
    res.type('application/wasm'); res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate'); res.sendFile(compressed);
});
app.use(express.static(path.join(__dirname, 'public'), { setHeaders(res, filename) {
    if (/\.(html|js)$/.test(filename)) res.setHeader('Cache-Control', 'no-cache');
} }));

// --- ADMIN SWITCHBOARD CONFIGURATION (broadcast to every client in each snapshot) ---
let adminConfig = {
    authority: 'client',        // 'client' (Workshop 1 exploit) or 'server'
    prediction: true,           // Client-side prediction toggle
    interpolation: true,        // Entity interpolation toggle
    cheat_access: false,        // Block 3: In-game exploit menu unlock flag
    latency: 0,                 // Artificial lag in ms (0 - 1500+)
    packetLoss: 0,              // Packet loss percentage (0 - 100)
    interestManagement: false,  // Visibility filter (not implemented yet)
    serverClock: false,         // Tick rate validation (not implemented yet)
    botDetector: false,         // Flag regular inputs
    cheatLab: false,            // Part 3: show the Cheat Lab window to students
    gameVersion: 1,             // Cheat Lab memory layout version ("Patch game" raises it)
    dumperVersion: 1            // Newest version the Cheat Lab dumper knows about
};
const CONFIG_KEYS = Object.keys(adminConfig);

// --- CHALLENGE STATE (server-side only, never sent to students) ---
// orbCountMode:
//   'amount' -> each eat_orb adds its "amount" field (trusted in client-authority mode)
//   'count'  -> each eat_orb counts as exactly 1 orb, whatever it claims
// match:
//   'atLeast' -> orbs >= target completes the challenge
//   'exact'   -> orbs === target completes it (overshooting does not count)
let challenge = {
    active: false,
    startedAt: 0,
    endsAt: 0,
    durationSec: 300,
    target: 9999,
    orbCountMode: 'amount',
    match: 'atLeast',
    finishers: []               // [{ code, timeMs }]
};

const KILL_RESPAWN_FREEZE_MS = 3000;

// --- CHEAT LAB: dumper lags behind a game patch (like real dumpers after an update) ---
let dumperReadyAt = 0;

// --- ABUSE LIMITS (keep the workshop alive when someone writes a loop in DevTools) ---
const MAX_PLAYERS = 40;             // more connections are refused
const MSG_RATE = 60;                // messages per second per player (normal play sends ~20)
const MSG_BURST = 120;
const ORB_RATE = 15;                // eat_orb messages per second per player
const ORB_BURST = 30;
const SEND_BUFFER_LIMIT = 256 * 1024; // skip snapshots for clients that can't keep up

function makeBucket(rate, burst) {
    return { rate, burst, tokens: burst, last: Date.now() };
}

function takeToken(bucket) {
    const now = Date.now();
    bucket.tokens = Math.min(bucket.burst, bucket.tokens + (now - bucket.last) / 1000 * bucket.rate);
    bucket.last = now;
    if (bucket.tokens < 1) return false;
    bucket.tokens -= 1;
    return true;
}

// Returns a finite number clamped to [min, max], or undefined for anything else
function cleanNumber(value, min, max) {
    const n = Number(value);
    if (typeof value === 'boolean' || value === null || value === '' || !Number.isFinite(n)) return undefined;
    return Math.min(max, Math.max(min, n));
}

const WORLD_LIMIT = 5000;           // arena is 4000x4000, a bit of slack
const SCORE_LIMIT = 10000;          // same clamp as the client (player.gd set_score)

// --- UNIQUE 2-CHARACTER CODE POOL SYSTEM ---
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const NUMBERS = "0123456789";

function createCodePool() {
    const pool = [];

    for (let l of LETTERS) {
        for (let n of NUMBERS) {
            pool.push(`${l}${n}`);
        }
    }

    for (let n of NUMBERS) {
        for (let l of LETTERS) {
            pool.push(`${n}${l}`);
        }
    }

    for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
    }

    return pool;
}

const availableCodes = createCodePool();

// Master game state tracking all connected players & their WebSocket references
let players = {};
const playerSockets = {};

// --- SHARED SERVER-SYNCED EXP ORBS ---
const {createGH, stepGH, rankPlayers, resolveContact} = require('./intro-gh');
let introGH = null, introResult = null;
// Archive only GH, never student trajectories. Keep this across Challenge 1.
let ghArchive = null;
function sampleGH(now) {
    if (!introGH || !ghArchive || now < ghArchive.next || ghArchive.path.length >= 301) return;
    ghArchive.next = now + 1000;
    ghArchive.path.push([Math.round(introGH.x), Math.round(introGH.y)]);
}

function sendArchive(p) {
    sendTo(p.id, {type:'lab_archive', round:espRound, record:ghArchive?.record || null,
        path:ghArchive?.path || []});
}
let nextStandingsAt = 0, espRound = Date.now();
const MAX_ORBS = 80;
let orbs = [];

function createRandomOrb(id) {
    return {
        id: id,
        x: Math.round((Math.random() - 0.5) * 3800),
        y: Math.round((Math.random() - 0.5) * 3800),
        val: 1
    };
}

for (let i = 0; i < MAX_ORBS; i++) {
    orbs.push(createRandomOrb(i));
}

// --- PLAYER HELPERS ---
function randomSpawn() {
    return {
        x: Math.round((Math.random() - 0.5) * 2000),
        y: Math.round((Math.random() - 0.5) * 2000)
    };
}

function isFrozen(p) {
    return p.frozen || Date.now() < p.frozenUntil;
}

function sendTo(playerId, payload) {
    const ws = playerSockets[playerId];
    if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(payload));
    }
}

// Shows (or clears, with an empty message) the big on-screen notice in the student's game
function notify(playerId, message) {
    sendTo(playerId, { type: 'notice', message: message });
}

function respawnPlayer(p) {
    p.espHalf = 0;
    const spawn = randomSpawn();
    p.x = spawn.x;
    p.y = spawn.y;
    p.target_x = spawn.x;
    p.target_y = spawn.y;
}

// Moves the eaten/killed player and tells their client to respawn() (which resets its own score to 0)
function sendRespawn(p) {
    sendTo(p.id, { type: 'eaten' });
}

// Only the victim needs this event. Use the connection ID because display
// codes return to the pool when someone leaves.
function markLastKiller(victim, killer) {
    if (adminConfig.cheatLab) {
        sendTo(victim.id, {type:'esp_last_killer', round:espRound, killerId:killer?.id ?? null});
    }
}

function checkChallenge(p) {
    if (!challenge.active || p.completedAt) return;

    const done = challenge.match === 'exact'
        ? p.orbs === challenge.target
        : p.orbs >= challenge.target;
    if (!done) return;

    p.completedAt = Date.now();
    const timeMs = p.completedAt - challenge.startedAt;
    challenge.finishers.push({ code: p.code, timeMs: timeMs });

    p.frozen = true;
    p.frozenReason = 'challenge';

    const secs = (timeMs / 1000).toFixed(1);
    console.log(`[CHALLENGE] Player ${p.code} completed challenge 1 in ${secs}s with ${p.orbs} orbs`);
    sendTo(p.id, {
        type: 'challenge_complete',
        challenge: 1,
        timeMs: timeMs,
        place: challenge.finishers.length
    });
    notify(p.id, `CHALLENGE 1 COMPLETE!\n${p.orbs} orbs in ${secs}s (#${challenge.finishers.length})\nYour player is frozen - wait for the lecturer.`);
}

// --- ADMIN PLAYER ACTIONS ---
const playerActions = {
    kill(p) {
        p.score = 0;
        p.deaths += 1;
        respawnPlayer(p);
        // Short server-enforced freeze so the next (possibly forged) packet can't instantly undo the kill
        p.frozenUntil = Date.now() + KILL_RESPAWN_FREEZE_MS;
        if (!p.frozen) p.frozenReason = 'killed';
        sendRespawn(p);
        if (!p.frozen) notify(p.id, 'You were killed by an admin.');
        setTimeout(() => {
            if (players[p.id] && !players[p.id].frozen) notify(p.id, '');
        }, KILL_RESPAWN_FREEZE_MS);
    },
    freeze(p) {
        p.frozen = true;
        p.frozenReason = 'admin';
        notify(p.id, 'FROZEN by admin.');
    },
    unfreeze(p) {
        p.frozen = false;
        p.frozenUntil = 0;
        p.frozenReason = null;
        notify(p.id, '');
    },
    reset(p) {
        if (lab1.active) { lab1.resetPlayer(p); return; }
        p.score = 0;
        p.orbs = 0;
        p.kills = 0;
        p.deaths = 0;
        markLastKiller(p, null);
        p.completedAt = null;
        p.frozen = false;
        p.frozenUntil = 0;
        p.frozenReason = null;
        respawnPlayer(p);
        sendRespawn(p);
        notify(p.id, '');
    },
    kick(p) {
        const ws = playerSockets[p.id];
        if (ws) ws.close(4000, 'Kicked by admin');
    }
};

// --- INBOUND NETWORK / DDoS LAG SIMULATOR (Client -> Server) ---
function processWithNetworkLag(callback) {
    // 1. Inbound Packet Loss (drops player updates before server sees them)
    if (adminConfig.packetLoss > 0 && Math.random() < (adminConfig.packetLoss / 100)) {
        return;
    }

    // 2. Inbound Latency + Jitter (spikes unpredictably when latency > 250ms to mimic DDoS)
    const baseLatency = Number(adminConfig.latency) || 0;
    if (baseLatency > 0) {
        const jitter = baseLatency > 250 ? Math.random() * (baseLatency * 0.5) : 0;
        setTimeout(callback, baseLatency + jitter);
    } else {
        callback();
    }
}

// --- WEBSOCKET CONNECTION HANDLING ---
const lab1 = createAuthorityLab({ app, getPlayers: () => players, getOrbs: () => orbs, send: sendTo,
    getIntro: () => introGH && ({score:introGH.score, kills:introGH.kills, automated:introGH.automated,
        remaining:Math.max(0, Math.ceil((introGH.endsAt - Date.now())/1000))}),
    onStage: stage => {
        if (introGH) {
            ghArchive.record = {code:'GH', source:'Multiplayer intro', score:introGH.score,
                kills:introGH.kills, deaths:introGH.deaths};
            const standings = [...Object.values(players), introGH].sort(rankPlayers);
            introResult = {rank:standings.indexOf(introGH)+1, total:standings.length,
                kills:introGH.kills, orbs:introGH.orbs, score:introGH.score};
        } else introResult = null;
        introGH = null;
        adminConfig.cheatLab = false;
        nextStandingsAt = 0;
        challenge.active = false;
        if (stage !== 'off') adminConfig.authority = stage === 'enforce' ? 'server' : 'client';
    }
});

// Parts 1 and 2 use the same canvas with a personal copy of the orb field.
// Orb replacements swap array entries, so the orb objects can be shared.
function inMatch(p) {
    return !adminConfig.cheatLab || p.labStep >= 2;
}

function resetEsp(p, starting = false) {
    p.labStep = 0;
    p.ghostBadge = false;
    p.espLevel = 0;
    p.espHalf = 0;
    p.practiceOrbs = adminConfig.cheatLab ? orbs.slice() : null;
    if (adminConfig.cheatLab && !starting) sendTo(p.id, {type:'init', playerId:p.id, code:p.code, orbs});
}

function startSharedGame(esp = false) {
    // End personal arenas, clear freezes and reset the clients' orb fields.
    lab1.setStage('off');
    adminConfig.cheatLab = esp;
    introResult = null;
    challenge.finishers = [];
    const now = Date.now();
    for (const p of Object.values(players)) {
        respawnPlayer(p);
        p.lastEatenTime = now;
        resetEsp(p, true);
    }
    return now;
}

app.post('/api/challenge1/intro', (req,res) => {
    if (req.body?.join === true && !introGH) {
        const now = startSharedGame();
        introGH = createGH(randomSpawn(), now);
        introGH.automated = true;
        ghArchive = {path:[], next:now};
        sampleGH(now);
    } else if (req.body?.join === false) {
        introGH = null;
        ghArchive = null;
    } else return res.status(409).json({error:'Check the current round.'});
    res.json(lab1.summary());
});

function replaceOrb(orb) {
    const replacement = createRandomOrb(orb.id);
    orbs[orb.id] = replacement;
    const msg = JSON.stringify({ type:'orb_moved', orb:replacement });
    for (const client of wss.clients) {
        if (!players[client.playerId] || !inMatch(players[client.playerId])) continue;
        if (client.readyState === WebSocket.OPEN && client.bufferedAmount <= SEND_BUFFER_LIMIT) client.send(msg);
    }
}

wss.on('connection', (ws, req) => {
    // Session identity supports reconnects; the global player cap bounds tabs.
    const origin = req.headers.origin;
    if (origin && origin !== `http://${req.headers.host}` && origin !== `https://${req.headers.host}`) {
        ws.close(1008, 'Origin not allowed'); return;
    }
    if (!lab1.canAttach(req)) {
        ws.close(4009, 'Connection expired. Reconnecting...'); return;
    }
    if (Object.keys(players).length >= MAX_PLAYERS) {
        ws.close(1013, 'Server full');
        return;
    }
    ws.on('error', (err) => console.error('[WS] socket error:', err.message));

    const msgBucket = makeBucket(MSG_RATE, MSG_BURST);
    const orbBucket = makeBucket(ORB_RATE, ORB_BURST);
    let dropped = 0;
    let lastFloodNotice = 0;

    const playerId = Math.random().toString(36).substring(2, 9);
    const assignedCode = availableCodes.length > 0 ? availableCodes.pop() : "??";
    const spawn = randomSpawn();

    ws.playerId = playerId;
    playerSockets[playerId] = ws;
    players[playerId] = {
        id: playerId,
        code: assignedCode,
        x: spawn.x,
        y: spawn.y,
        target_x: spawn.x,
        target_y: spawn.y,
        score: 0,
        // --- Scoreboard stats ---
        orbs: 0,
        kills: 0,
        deaths: 0,
        joinedAt: Date.now(),
        completedAt: null,
        // --- Admin freeze state ---
        frozen: false,          // permanent until an admin unfreezes
        frozenUntil: 0,         // temporary freeze (after an admin kill)
        frozenReason: null,     // 'admin' | 'challenge' | 'killed'
        // --- Bot detector state ---
        lastInputTime: Date.now(),
        lastEatenTime: 0,
        prevAngle: null,
        rigidStreak: 0,
        lastBotAlert: 0,
        // --- Cheat Lab progress (highest step finished, 0-3) ---
        labStep: 0, espLevel: 0, espHalf: 0,
        practiceOrbs: adminConfig.cheatLab ? orbs.slice() : null
    };

    lab1.attach(players[playerId], req);
    console.log(`[Connect] Player joined: ${playerId} (Code: ${assignedCode})`);

    ws.send(JSON.stringify({
        type: 'init',
        playerId: playerId,
        code: assignedCode,
        orbs: lab1.active ? players[playerId].lab1.orbs : orbs
    }));

    ws.on('message', (message) => {
        // --- FLOOD PROTECTION: drop messages above the per-player rate ---
        if (!takeToken(msgBucket)) {
            dropped += 1;
            if (Date.now() - lastFloodNotice > 5000) {
                lastFloodNotice = Date.now();
                console.log(`[FLOOD] Player ${players[playerId] && players[playerId].code} is sending too fast (${dropped} dropped)`);
                sendTo(playerId, { type: 'alert', message: 'Flood detected: you are sending too many messages. Extra messages are ignored.' });
            }
            return;
        }
        try {
            const data = JSON.parse(message);
            if (!data || typeof data !== 'object' || Array.isArray(data)) return;
            // Dedicated, per-participant teaching arena. No legacy mutation path
            // (score, respawn, PvP, fake pickups or ESP progress) can escape it.
            if (lab1.active) {
                lab1.handle(players[playerId], data);
                return;
            }
            if (data.type === 'lab1_update') return;
            if (data.type === 'esp_upgrade') {
                const p = players[playerId];
                if (adminConfig.cheatLab && p && p.labStep >= 2 && data.round === espRound &&
                    data.level === p.espLevel + 1 && espRewards.valid(data.level, data.values)) {
                    p.espLevel++;
                }
                return;
            }
            if (data.type === 'eat_orb' && !takeToken(orbBucket)) return;

            // --- CHEAT LAB progress (not affected by freeze or lag) ---
            if (data.type === 'lab_progress') {
                const step = Math.trunc(Number(data.step));
                const p = players[playerId];
                if (!adminConfig.cheatLab || !p || data.round !== espRound) return;
                if (step === p.labStep + 1 && step <= 3) {
                    p.labStep = step;
                    if (step === 2) {
                        // Enter Part 3 once, without carrying practice points into the match.
                        p.score = p.orbs = p.espHalf = p.kills = p.deaths = 0;
                        p.practiceOrbs = null;
                        nextStandingsAt = 0;
                        sendTo(p.id, {type:'init', playerId:p.id, code:p.code, orbs});
                    }
                    if (step === 3) sendArchive(p);
                    console.log(`[LAB] Player ${p.code} finished step ${step}`);
                }
                // Cosmetic discovery only, never a gameplay or scoring privilege.
                if (p.labStep === 3 && data.round === espRound && data.discovery === 'archive') p.ghostBadge = true;
                return;
            }

            // Only accept clean numbers from here on (keeps NaN / huge strings out of the broadcast)
            const x = cleanNumber(data.x, -WORLD_LIMIT, WORLD_LIMIT);
            const y = cleanNumber(data.y, -WORLD_LIMIT, WORLD_LIMIT);
            const score = cleanNumber(data.score, 0, SCORE_LIMIT);

            // Wrap incoming client traffic in Block 2 latency & packet loss
            const sentRound = lab1.round, sentLesson = espRound;
            const sentJoined = inMatch(players[playerId]);
            processWithNetworkLag(() => {
                if (lab1.active || sentRound !== lab1.round || sentLesson !== espRound) return;
                const player = players[playerId];
                if (!player || sentJoined !== inMatch(player)) return;

                // --- ADMIN FREEZE: the server ignores everything a frozen player sends ---
                // Exception: after an admin kill, accept the client's own respawn position.
                if (isFrozen(player)) {
                    if (data.type === 'respawn' && player.frozenReason === 'killed' && !player.frozen) {
                        if (x !== undefined) player.x = player.target_x = x;
                        if (y !== undefined) player.y = player.target_y = y;
                    }
                    return;
                }

                // Godot handles the local score or respawn immediately on contact.
                if (introGH && ((data.type === 'got_eaten' && data.eater_id === 'GH') ||
                    (data.type === 'player_eaten' && data.victim_id === 'GH'))) {
                    resolveContact(introGH, player, Date.now(), {
                        spawn:randomSpawn, reward:()=>{}, respawn:respawnPlayer
                    });
                    return;
                }
                if (data.type === 'update') {
                    // In ESP the Godot client sends its mouse destination. The tick
                    // moves this player at the speed earned in the current lesson.
                    if (adminConfig.cheatLab) {
                        if (x !== undefined) player.target_x = Math.max(-2000,Math.min(2000,x));
                        if (y !== undefined) player.target_y = Math.max(-2000,Math.min(2000,y));
                        return;
                    }
                    // --- BLOCK 4: RIGID INPUT BOT DETECTOR ---
                    // Must run BEFORE updating player.x / player.y so we compare old vs. new coordinates
                    if (adminConfig.botDetector && x !== undefined && y !== undefined) {
                        const dx = x - player.x;
                        const dy = y - player.y;
                        const dist = Math.sqrt(dx * dx + dy * dy);

                        if (dist > 2) {
                            const angle = Math.atan2(dy, dx);
                            if (player.prevAngle !== null && Math.abs(angle - player.prevAngle) < 0.0001) {
                                player.rigidStreak += 1;
                            } else {
                                player.rigidStreak = 0;
                            }
                            player.prevAngle = angle;

                            if (player.rigidStreak >= 15 && Date.now() - player.lastBotAlert > 5000) {
                                player.lastBotAlert = Date.now();
                                console.log(`[BOT DETECTOR] Flagged Player ${player.code} (${playerId}) â€” Zero-variance robotic pathing!`);
                                ws.send(JSON.stringify({
                                    type: 'alert',
                                    message: `[BOT DETECTOR] Player ${player.code} flagged for robotic straight-line movement!`
                                }));
                            }
                        }
                    } else {
                        player.rigidStreak = 0;
                        player.prevAngle = null;
                    }

                    if (x !== undefined) {
                        player.x = x;
                        player.target_x = x;
                    }
                    if (y !== undefined) {
                        player.y = y;
                        player.target_y = y;
                    }

                    // SCORE AUTHORITY SWITCH
                    if (adminConfig.authority === 'client') {
                        // EXPLOITABLE: Server blindly trusts whatever score the client sends
                        if (score !== undefined) player.score = Math.trunc(score);
                    }
                }
                else if (data.type === 'respawn') {
                    player.score = 0;
                    player.espHalf = 0;
                    if (x !== undefined) player.x = player.target_x = x;
                    if (y !== undefined) player.y = player.target_y = y;
                }
                else if (data.type === 'player_eaten') {
                    // Larger player reports eating a smaller player
                    const victim = Object.values(players).find(p => p.code === String(data.victim_id).slice(0, 4));
                    if (victim && inMatch(player) && inMatch(victim) && !isFrozen(victim) && Date.now() - (victim.lastEatenTime || 0) > 1000) {
                        if ((!adminConfig.cheatLab && adminConfig.authority === 'client') || player.score > victim.score) {
                            victim.lastEatenTime = Date.now();
                            const gained = Math.max(1, victim.score);
                            player.score += gained;
                            player.kills += 1;
                            victim.score = 0;
                            victim.deaths += 1;
                            markLastKiller(victim, player);
                            respawnPlayer(victim);

                            // Notify the victim's client directly so it triggers respawn()
                            sendRespawn(victim);
                        }
                    }
                }
                else if (data.type === 'got_eaten') {
                    // Smaller player reports getting eaten (handles inactive/throttled eater browser tabs)
                    const eater = Object.values(players).find(p => p.code === String(data.eater_id).slice(0, 4));
                    if (eater && inMatch(player) && inMatch(eater) && !isFrozen(eater) && Date.now() - (player.lastEatenTime || 0) > 1000) {
                        if ((!adminConfig.cheatLab && adminConfig.authority === 'client') || eater.score > player.score) {
                            player.lastEatenTime = Date.now();
                            const gained = Math.max(1, player.score);
                            eater.score += gained;
                            eater.kills += 1;
                            player.score = 0;
                            player.deaths += 1;
                            markLastKiller(player, eater);
                            respawnPlayer(player);

                            // Notify eater so client-authoritative mode doesn't overwrite the reward
                            sendTo(eater.id, { type: 'ate_player', gained: gained });
                        }
                    }
                }
                else if (data.type === 'eat_orb') {
                    if (adminConfig.cheatLab) {
                        const field = player.practiceOrbs || orbs;
                        const orb = Number.isInteger(data.orb_id) && field[data.orb_id];
                        if (!orb) return;
                        // Allow for the player's radius and interpolation behind the server.
                        const reach = 120 + 32 * Math.sqrt(player.score / 25);
                        if (Math.hypot(orb.x-player.x,orb.y-player.y)>reach) {
                            sendTo(player.id,{type:'orb_moved',orb});
                            return;
                        }
                        player.orbs++;
                        player.score = Math.min(SCORE_LIMIT, player.score + espRewards.orbPoints(player,orb.val));
                        if (player.practiceOrbs) {
                            field[orb.id] = createRandomOrb(orb.id);
                            sendTo(player.id, {type:'orb_moved', orb:field[orb.id]});
                        } else replaceOrb(orb);
                        return;
                    }
                    // --- ORB COUNT (scoreboard + challenge 1) ---
                    let orbGain = 1;
                    if (challenge.orbCountMode === 'amount' && adminConfig.authority === 'client') {
                        // EXPLOITABLE: trust the client's claimed amount
                        const claimed = cleanNumber(data.amount, -SCORE_LIMIT * 10, SCORE_LIMIT * 10);
                        orbGain = claimed !== undefined ? Math.trunc(claimed) : 1;
                    }
                    player.orbs += orbGain;

                    if (adminConfig.authority === 'server') {
                        const gain = Math.min(Math.max(Number(data.amount) || 1, 1), 5);
                        player.score += gain;
                    }

                    if (data.orb_id !== undefined) {
                        const orbId = Number(data.orb_id);
                        const idx = orbs.findIndex(o => o.id === orbId);
                        if (idx !== -1) {
                            replaceOrb(orbs[idx]);
                        }
                    }

                    checkChallenge(player);
                }
            });
        } catch (err) {
            console.error('Invalid message format', err);
        }
    });

    ws.on('close', () => {
        const player = players[playerId];
        lab1.detach(player);
        if (player && player.code !== "??") {
            availableCodes.push(player.code);
        }
        delete players[playerId];
        delete playerSockets[playerId];
        console.log(`[Disconnect] Player left: ${playerId}`);
    });
});

// --- GAME TICK LOOP (20 Hz / Every 50ms) ---
setInterval(() => {
    if (introGH && Date.now() >= introGH.endsAt) lab1.setStage('observe');
    if (lab1.active) {
        for (const id of Object.keys(players)) {
            if (!lab1.shouldSnapshot(players[id])) continue;
            const ws = playerSockets[id];
            if (ws?.readyState === WebSocket.OPEN && ws.bufferedAmount <= 16 * 1024) {
                ws.send(JSON.stringify(lab1.snapshot(players[id], adminConfig)));
            }
        }
        return;
    }
    // End the challenge when its timer runs out
    if (challenge.active && Date.now() >= challenge.endsAt) {
        challenge.active = false;
        console.log(`[CHALLENGE] Time is up. ${challenge.finishers.length} finisher(s).`);
    }

    // Cheat Lab: the dumper catches up with a game patch after a delay
    if (adminConfig.dumperVersion < adminConfig.gameVersion && Date.now() >= dumperReadyAt) {
        adminConfig.dumperVersion = adminConfig.gameVersion;
        console.log(`[LAB] Dumper updated to v${adminConfig.dumperVersion}`);
    }

    // Process server-side player movement if authority is set to "server"
    if (adminConfig.cheatLab || adminConfig.authority === 'server') {

        for (let id in players) {
            const p = players[id];
            if (isFrozen(p)) continue;
            const dx = p.target_x - p.x;
            const dy = p.target_y - p.y;
            const dist = Math.sqrt(dx * dx + dy * dy);

            if (dist > 5) {
                const factor = adminConfig.cheatLab ? espRewards.speed(p.espLevel) : 1;
                const speed = Math.min(dist,200 * factor * 0.05);
                p.x += (dx / dist) * speed;
                p.y += (dy / dist) * speed;
            }
        }
    }

    const publicPlayers = {}, soloPlayers = {};
    if (introGH) {
        stepGH(introGH, Object.values(players), orbs, Date.now(), {
            spawn: randomSpawn, collect: replaceOrb,
            respawn: p => { respawnPlayer(p); sendRespawn(p); },
            reward: p => sendTo(p.id, {type:'gh_reward',score:p.score})
        });
        sampleGH(Date.now());
        publicPlayers.__ghost = { id:'__ghost', code:'GH', x:Math.round(introGH.x),
            y:Math.round(introGH.y), score:introGH.score, frozen:false };
    }
    for (const id in players) {
        const p = players[id];
        const group = inMatch(p) ? publicPlayers : soloPlayers;
        group[id] = {
            id: p.id,
            code: p.code,
            x: Math.round(p.x),
            y: Math.round(p.y),
            score: p.score,
            espLevel: adminConfig.cheatLab ? p.espLevel : undefined,
            frozen: isFrozen(p)
        };
    }

    // Share only the projector's top ten and public stats, four times a second.
    const match = introGH ? 'intro' : adminConfig.cheatLab ? 'esp' : undefined;
    let standings;
    if (match && Date.now() >= nextStandingsAt) {
        nextStandingsAt = Date.now() + 250;
        const entrants = Object.values(players).filter(inMatch);
        if (introGH) entrants.push(introGH);
        standings = entrants.sort(rankPlayers).slice(0, 10)
            .map(({code, score, kills, deaths, ghostBadge}) => ({code, score, kills, deaths,
                ghostBadge:adminConfig.cheatLab && ghostBadge || undefined}));
    }
    const round = lab1.round, lesson = espRound;
    const shared = {
        type: 'state',
        match, standings, espRound: adminConfig.cheatLab ? espRound : undefined,
        players: publicPlayers,
        config: adminConfig.cheatLab ? {...adminConfig,authority:'server',prediction:false} : adminConfig
    };
    const sharedPayload = JSON.stringify(shared);

    // Broadcast state to all clients
    wss.clients.forEach((client) => {
        if (client.readyState === WebSocket.OPEN) {
            // A client that can't keep up (slow tab / network) skips snapshots instead of piling up memory
            if (client.bufferedAmount > SEND_BUFFER_LIMIT) return;

            // Simulate Outbound Packet Loss
            if (adminConfig.packetLoss > 0 && Math.random() < (adminConfig.packetLoss / 100)) {
                return;
            }

            const solo = soloPlayers[client.playerId];
            const payload = solo ? JSON.stringify({...shared, players:{[solo.id]:solo}, standings:undefined}) : sharedPayload;
            // Simulate Outbound Latency
            if (adminConfig.latency > 0) {
                setTimeout(() => {
                    if (round === lab1.round && lesson === espRound && client.readyState === WebSocket.OPEN &&
                        (!solo || !inMatch(players[client.playerId]))) {
                        client.send(payload);
                    }
                }, adminConfig.latency);
            } else {
                client.send(payload);
            }
        }
    });
}, 50);

// --- ADMIN API ENDPOINTS (all behind adminAuth, see app.use('/api', adminAuth) above) ---
app.post('/api/config', (req, res) => {
    if (typeof req.body.cheatLab === 'boolean' && req.body.cheatLab !== adminConfig.cheatLab) {
        startSharedGame(req.body.cheatLab);
        espRound++;
    } else if (lab1.active && req.body.authority === 'server' && lab1.stage !== 'enforce') {
        lab1.setStage('enforce');
    }
    // Only accept known keys so the config can't be polluted with arbitrary fields
    for (const key of CONFIG_KEYS) {
        if (key === 'cheatLab') continue;
        if (key === 'gameVersion' || key === 'dumperVersion') continue; // use /api/lab/* for these
        if (req.body[key] !== undefined) adminConfig[key] = req.body[key];
    }
    console.log('[Admin Update]', adminConfig);
    res.json({ success: true, adminConfig });
});

app.get('/api/config', (req, res) => {
    res.json(adminConfig);
});

// Trigger a temporary 5-second DDoS congestion spike
app.post('/api/ddos', (req, res) => {
    const prevLatency = adminConfig.latency;
    const prevLoss = adminConfig.packetLoss;

    adminConfig.latency = 1200;
    adminConfig.packetLoss = 60;
    console.log('[DDoS SIM] Heavy congestion spike started (1200ms latency, 60% loss)');

    setTimeout(() => {
        adminConfig.latency = prevLatency;
        adminConfig.packetLoss = prevLoss;
        console.log('[DDoS SIM] Congestion spike cleared.');
    }, 5000);

    res.json({ success: true, message: '5s DDoS spike triggered' });
});

// --- SCOREBOARD ---
function challengeSummary() {
    return {
        active: challenge.active,
        startedAt: challenge.startedAt,
        endsAt: challenge.endsAt,
        remainingMs: challenge.active ? Math.max(0, challenge.endsAt - Date.now()) : 0,
        durationSec: challenge.durationSec,
        target: challenge.target,
        orbCountMode: challenge.orbCountMode,
        match: challenge.match,
        finishers: challenge.finishers
    };
}

app.get('/api/scoreboard', (req, res) => {
    const list = Object.values(players).map(p => ({
        id: p.id,
        code: p.code,
        kills: p.kills,
        orbs: p.orbs,
        score: p.score,
        deaths: p.deaths,
        frozen: isFrozen(p),
        frozenReason: isFrozen(p) ? p.frozenReason : null,
        completed: !!p.completedAt,
        labStep: p.labStep,
        ghostBadge: adminConfig.cheatLab && !!p.ghostBadge,
        challenge1: p.lab1 ? { completed: p.lab1.completed, pickups: p.lab1.pickups, counts: p.lab1.counts } : null,
        joinedAt: p.joinedAt
    }));

    const playerCount = list.length;
    if (introGH) list.push({...introGH, frozen:false, labStep:0});
    // Rank by kills, then orbs, then score
    list.sort((a,b) => Number(inMatch(b)) - Number(inMatch(a)) || rankPlayers(a,b));

    res.json({
        serverTime: Date.now(),
        playerCount,
        introEndsAt: introGH?.endsAt, introResult,
        cheatLab: adminConfig.cheatLab,
        authority: adminConfig.cheatLab ? 'server' : adminConfig.authority,
        players: list,
        challenge: challengeSummary(),
        challenge1: { active: lab1.active, stage: lab1.stage, round: lab1.round }
    });
});

// Actions on every player at once: kill | freeze | unfreeze | reset
app.post('/api/players/all/:action', (req, res) => {
    const action = req.params.action;
    if (!['kill', 'freeze', 'unfreeze', 'reset'].includes(action)) {
        return res.status(400).json({ success: false, error: `Unknown action '${action}'` });
    }
    const all = Object.values(players);
    all.forEach(p => playerActions[action](p));
    if (action === 'reset') challenge.finishers = [];
    console.log(`[Admin] ${action} ALL (${all.length} players)`);
    res.json({ success: true, affected: all.length });
});

// Actions on one player: kill | freeze | unfreeze | reset | kick
app.post('/api/players/:id/:action', (req, res) => {
    const { id, action } = req.params;
    const p = players[id];
    if (!p) return res.status(404).json({ success: false, error: 'Player not found' });
    if (!playerActions[action]) {
        return res.status(400).json({ success: false, error: `Unknown action '${action}'` });
    }
    playerActions[action](p);
    console.log(`[Admin] ${action} player ${p.code} (${id})`);
    res.json({ success: true });
});

// --- CHALLENGE 1 CONTROLS ---
app.post('/api/challenge/start', (req, res) => {
    if (introGH) return res.status(409).json({error:'End the shared round first.'});
    const body = req.body || {};
    const target = Math.trunc(Number(body.target));
    const durationSec = Math.trunc(Number(body.durationSec));

    challenge.target = Number.isFinite(target) && target > 0 ? target : 9999;
    challenge.durationSec = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 300;
    challenge.orbCountMode = body.orbCountMode === 'count' ? 'count' : 'amount';
    challenge.match = body.match === 'exact' ? 'exact' : 'atLeast';
    challenge.active = true;
    challenge.startedAt = Date.now();
    challenge.endsAt = challenge.startedAt + challenge.durationSec * 1000;
    challenge.finishers = [];

    // Everyone starts from zero orbs and can complete it again
    Object.values(players).forEach(p => {
        p.orbs = 0;
        p.completedAt = null;
    });

    console.log(`[CHALLENGE] Started: ${challenge.target} orbs (${challenge.match}, mode=${challenge.orbCountMode}) in ${challenge.durationSec}s`);
    res.json({ success: true, challenge: challengeSummary() });
});

app.post('/api/challenge/stop', (req, res) => {
    challenge.active = false;
    console.log('[CHALLENGE] Stopped by admin.');
    res.json({ success: true, challenge: challengeSummary() });
});

// --- CHEAT LAB CONTROLS ---
function labSummary(req) {
    return {
        round: espRound,
        myTabs: lab1.browserPlayers(req).map(({id, code}) => ({id, code})),
        connected: Object.keys(players).length,
        joined: adminConfig.cheatLab ? Object.values(players).filter(inMatch).length : 0,
        gameVersion: adminConfig.gameVersion,
        dumperVersion: adminConfig.dumperVersion,
        dumperReadyInMs: Math.max(0, dumperReadyAt - Date.now()),
        cheatLab: adminConfig.cheatLab
    };
}

app.get('/api/lab', (req, res) => res.json(labSummary(req)));

// Only the protected dashboard can request a jump, and only for its own game tabs.
app.post('/api/lab/debug-play', (req, res) => {
    if (!adminConfig.cheatLab || req.body?.round !== espRound) {
        return res.status(409).json({error:'Check the current Challenge 2 round.'});
    }
    const target = lab1.browserPlayers(req).find(p => p.id === req.body.playerId);
    if (!target || playerSockets[target.id]?.readyState !== WebSocket.OPEN) {
        return res.status(404).json({error:'Open the game in this browser and try again.'});
    }
    sendTo(target.id, {type:'esp_debug_play', round:espRound});
    res.json({success:true, code:target.code});
});

// Old teacher bookmarks use the same game as everyone else.
app.get('/esp-test.html', (req, res) => res.redirect('/'));

// "Patch game": every client rebuilds its memory with a new layout; the dumper lags behind
app.post('/api/lab/patch', (req, res) => {
    espRound++;
    const delaySec = cleanNumber((req.body || {}).dumperDelaySec, 0, 1800);
    adminConfig.gameVersion += 1;
    for (const p of Object.values(players)) resetEsp(p);
    dumperReadyAt = Date.now() + (delaySec === undefined ? 180 : delaySec) * 1000;
    console.log(`[LAB] Game patched to v${adminConfig.gameVersion}`);
    res.json({ success: true, lab: labSummary(req) });
});

app.post('/api/lab/release-dumper', (req, res) => {
    dumperReadyAt = 0;
    adminConfig.dumperVersion = adminConfig.gameVersion;
    res.json({ success: true, lab: labSummary(req) });
});

app.post('/api/lab/reset', (req, res) => {
    espRound++;
    adminConfig.gameVersion = 1;
    adminConfig.dumperVersion = 1;
    dumperReadyAt = 0;
    for (const p of Object.values(players)) resetEsp(p);
    res.json({ success: true, lab: labSummary(req) });
});

// Start server
const PORT = process.env.PORT || 3000;
server.listen(PORT, process.env.HOST || '0.0.0.0', () => {
    console.log(`Workshop server running at http://localhost:${server.address().port}`);
    console.log(`Admin switchboard: http://localhost:${PORT}/admin.html`);
    console.log(`Scoreboard:        http://localhost:${PORT}/scoreboard.html`);
    if (!process.env.ADMIN_PASS) console.log(`No ADMIN_PASS set. Temporary admin password for this run: ${ADMIN_PASS}`);
});
