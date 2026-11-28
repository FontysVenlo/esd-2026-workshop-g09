const express = require('express');
const http = require('http');
const path = require('path');
const WebSocket = require('ws');
const compression = require('compression');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

app.use(compression());
app.use(express.json());

// --- BASIC AUTHENTICATION MIDDLEWARE ---
// Override with environment variables before the workshop, e.g.
//   ADMIN_USER=admin ADMIN_PASS=something-else npm start
const ADMIN_USER = process.env.ADMIN_USER || "admin";
const ADMIN_PASS = process.env.ADMIN_PASS || "workshop2026!";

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
app.use(express.static(path.join(__dirname, 'public')));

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
    botDetector: false          // Flag regular inputs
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
        p.score = 0;
        p.orbs = 0;
        p.kills = 0;
        p.deaths = 0;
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
wss.on('connection', (ws) => {
    const playerId = Math.random().toString(36).substring(2, 9);
    const assignedCode = availableCodes.length > 0 ? availableCodes.pop() : "??";
    const spawn = randomSpawn();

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
        lastBotAlert: 0
    };

    console.log(`[Connect] Player joined: ${playerId} (Code: ${assignedCode})`);

    ws.send(JSON.stringify({
        type: 'init',
        playerId: playerId,
        code: assignedCode,
        orbs: orbs
    }));

    ws.on('message', (message) => {
        try {
            const data = JSON.parse(message);

            // Wrap incoming client traffic in Block 2 latency & packet loss
            processWithNetworkLag(() => {
                const player = players[playerId];
                if (!player) return;

                // --- ADMIN FREEZE: the server ignores everything a frozen player sends ---
                // Exception: after an admin kill, accept the client's own respawn position.
                if (isFrozen(player)) {
                    if (data.type === 'respawn' && player.frozenReason === 'killed' && !player.frozen) {
                        if (data.x !== undefined) player.x = player.target_x = data.x;
                        if (data.y !== undefined) player.y = player.target_y = data.y;
                    }
                    return;
                }

                if (data.type === 'update') {
                    // --- BLOCK 4: RIGID INPUT BOT DETECTOR ---
                    // Must run BEFORE updating player.x / player.y so we compare old vs. new coordinates
                    if (adminConfig.botDetector && data.x !== undefined && data.y !== undefined) {
                        const dx = data.x - player.x;
                        const dy = data.y - player.y;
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
                                console.log(`[BOT DETECTOR] Flagged Player ${player.code} (${playerId}) — Zero-variance robotic pathing!`);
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

                    if (data.x !== undefined) {
                        player.x = data.x;
                        player.target_x = data.x;
                    }
                    if (data.y !== undefined) {
                        player.y = data.y;
                        player.target_y = data.y;
                    }

                    // SCORE AUTHORITY SWITCH
                    if (adminConfig.authority === 'client') {
                        // EXPLOITABLE: Server blindly trusts whatever score the client sends
                        if (data.score !== undefined) player.score = data.score;
                    }
                }
                else if (data.type === 'respawn') {
                    player.score = 0;
                    if (data.x !== undefined) player.x = data.x;
                    if (data.y !== undefined) player.y = data.y;
                }
                else if (data.type === 'player_eaten') {
                    // Larger player reports eating a smaller player
                    const victim = Object.values(players).find(p => p.code === data.victim_id);
                    if (victim && !isFrozen(victim) && Date.now() - (victim.lastEatenTime || 0) > 1000) {
                        if (adminConfig.authority === 'client' || player.score > victim.score) {
                            victim.lastEatenTime = Date.now();
                            const gained = Math.max(1, victim.score);
                            player.score += gained;
                            player.kills += 1;
                            victim.score = 0;
                            victim.deaths += 1;
                            respawnPlayer(victim);

                            // Notify the victim's client directly so it triggers respawn()
                            sendRespawn(victim);
                        }
                    }
                }
                else if (data.type === 'got_eaten') {
                    // Smaller player reports getting eaten (handles inactive/throttled eater browser tabs)
                    const eater = Object.values(players).find(p => p.code === data.eater_id);
                    if (eater && !isFrozen(eater) && Date.now() - (player.lastEatenTime || 0) > 1000) {
                        if (adminConfig.authority === 'client' || eater.score > player.score) {
                            player.lastEatenTime = Date.now();
                            const gained = Math.max(1, player.score);
                            eater.score += gained;
                            eater.kills += 1;
                            player.score = 0;
                            player.deaths += 1;
                            respawnPlayer(player);

                            // Notify eater so client-authoritative mode doesn't overwrite the reward
                            sendTo(eater.id, { type: 'ate_player', gained: gained });
                        }
                    }
                }
                else if (data.type === 'eat_orb') {
                    // --- ORB COUNT (scoreboard + challenge 1) ---
                    let orbGain = 1;
                    if (challenge.orbCountMode === 'amount' && adminConfig.authority === 'client') {
                        // EXPLOITABLE: trust the client's claimed amount
                        const claimed = Math.trunc(Number(data.amount));
                        orbGain = Number.isFinite(claimed) ? claimed : 1;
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
                            orbs[idx] = createRandomOrb(orbId);
                            const msg = JSON.stringify({ type: 'orb_moved', orb: orbs[idx] });
                            wss.clients.forEach((client) => {
                                if (client.readyState === WebSocket.OPEN) {
                                    client.send(msg);
                                }
                            });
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
    // End the challenge when its timer runs out
    if (challenge.active && Date.now() >= challenge.endsAt) {
        challenge.active = false;
        console.log(`[CHALLENGE] Time is up. ${challenge.finishers.length} finisher(s).`);
    }

    // Process server-side player movement if authority is set to "server"
    if (adminConfig.authority === 'server') {
        const speed = 200 * 0.05; // 200 px/sec * 0.05s tick interval = 10 px per tick

        for (let id in players) {
            const p = players[id];
            if (isFrozen(p)) continue;
            const dx = p.target_x - p.x;
            const dy = p.target_y - p.y;
            const dist = Math.sqrt(dx * dx + dy * dy);

            if (dist > 5) {
                p.x += (dx / dist) * speed;
                p.y += (dy / dist) * speed;
            }
        }
    }

    const publicPlayers = {};
    for (const id in players) {
        const p = players[id];
        publicPlayers[id] = {
            id: p.id,
            code: p.code,
            x: Math.round(p.x),
            y: Math.round(p.y),
            score: p.score,
            frozen: isFrozen(p)
        };
    }

    const payload = JSON.stringify({
        type: 'state',
        players: publicPlayers,
        config: adminConfig
    });

    // Broadcast state to all clients
    wss.clients.forEach((client) => {
        if (client.readyState === WebSocket.OPEN) {
            // Simulate Outbound Packet Loss
            if (adminConfig.packetLoss > 0 && Math.random() < (adminConfig.packetLoss / 100)) {
                return;
            }

            // Simulate Outbound Latency
            if (adminConfig.latency > 0) {
                setTimeout(() => {
                    if (client.readyState === WebSocket.OPEN) {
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
    // Only accept known keys so the config can't be polluted with arbitrary fields
    for (const key of CONFIG_KEYS) {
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
        joinedAt: p.joinedAt
    }));

    // Rank by kills, then orbs, then score
    list.sort((a, b) => (b.kills - a.kills) || (b.orbs - a.orbs) || (b.score - a.score));

    res.json({
        serverTime: Date.now(),
        playerCount: list.length,
        authority: adminConfig.authority,
        players: list,
        challenge: challengeSummary()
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

// Start server
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`Workshop server running at http://localhost:${PORT}`);
    console.log(`Admin switchboard: http://localhost:${PORT}/admin.html`);
    console.log(`Scoreboard:        http://localhost:${PORT}/scoreboard.html`);
});
