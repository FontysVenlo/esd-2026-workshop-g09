'use strict';

// Challenge 1 is an isolated teaching environment. No submitted JavaScript runs
// here. Each participant owns one arena; permitted edits never reach another.
const crypto = require('crypto');
const {openField, fieldMove} = require('./loot-field');
const RaceCourse = require('./public/race-course');
const STAGES = ['off', 'observe', 'bot', 'speed', 'explore', 'enforce'];
const TITLES = ['Off', '1. Race GH and build a bot', '2. Skip to coding (panel 3)', '3. Make it faster', '4. Edit the messages', '5. Test the server fix'];
const NORMAL_SPEED = RaceCourse.normalSpeed;
const LAB_SPEED = 1600;
const LIMIT = 1900;
const SESSION_TTL = 30 * 60 * 1000;
const COOKIE = 'esd_lab1';
const numeric = n => typeof n === 'number' && Number.isFinite(n);
const clamp = (n, a, b) => Math.max(a, Math.min(b, n));

module.exports = function createLab({ app, getPlayers, getOrbs = () => [], onStage = () => {}, getIntro = () => null, send, now = Date.now }) {
    let stage = 'off', round = 0;
    const sessions = new Map();
    const events = [];

    function sessionToken(req) {
        const found = (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith(COOKIE + '='));
        return found ? found.slice(COOKIE.length + 1) : '';
    }
    function audit(p, kind, detail) {
        const entry = { at: now(), code: p.code, kind, detail, round };
        events.push(entry);
        if (events.length > 300) events.shift();
        if (p.lab1) {
            p.lab1.counts[kind] = (p.lab1.counts[kind] || 0) + 1;
            p.lab1.lastEvent = entry;
        }
    }
    function makeOrbs(layout = 0) { return RaceCourse.checkpoints(layout); }
    function freshState(layout = 0, previous = null) {
        return { round, layout, attempt: (previous?.attempt || 0) + 1,
            orbs: makeOrbs(layout), next: 0, pickups: 0, botPickups: 0,
            field: false, completed: previous?.completed || false,
            completedAt: previous?.completedAt || null, history: previous?.history || [],
            raceAt: null, finishMs: null, won: false, counts: {}, lastEvent: null,
            normalCredit: 0, labCredit: 0, creditAt: now(), seq: previous?.seq ?? -1,
            lessonStartedAt: previous?.lessonStartedAt ?? now(), resetAt: now(), lastSnapshot: -Infinity,
            claimed: null, reportedControl: 'manual' };
    }
    function resetPlayer(p, practice = false) {
        const previous = practice ? p.lab1 : null;
        const layout = previous?.layout || 0;
        p.lab1 = freshState(layout, previous);
        p.x = p.y = p.target_x = p.target_y = 0;
        p.score = p.orbs = p.kills = p.deaths = 0;
        p.completedAt = null;
        p.frozen = false; p.frozenUntil = 0; p.frozenReason = null;
        if (stage === 'bot') openField(p, now());
        send(p.id, { type: 'init', playerId: p.id, code: p.code, orbs: stage === 'off' ? getOrbs() : p.lab1.orbs });
        send(p.id, { type: 'eaten' });
        send(p.id, { type: 'notice', message: '' });
        course(p);
    }
    function course(p) {
        const s = p.lab1;
        send(p.id, { type: 'lab1_course', round, attempt: s.attempt, layout: s.layout,
            lessonStartedAt: s.lessonStartedAt,
            checkpoints: s.field ? [] : makeOrbs(s.layout), ghostMs: RaceCourse.duration(s.layout) });
    }
    // A rematch borrows the canvas. Keep the student's field, score and bot
    // progress intact, even if they leave the race before the fourth pickup.
    function resumeField(p) {
        const race = p.lab1;
        const saved = race.savedField;
        p.lab1 = saved.state;
        const s = p.lab1;
        s.attempt = race.attempt + 1;
        s.seq = race.seq;
        s.creditAt = now();
        s.lastSnapshot = -Infinity;
        if (race.finishMs !== null) {
            s.finishMs = race.finishMs;
            s.won = race.won;
        }
        p.x = p.target_x = saved.x;
        p.y = p.target_y = saved.y;
        p.score = saved.score;
        p.orbs = saved.orbs;
        send(p.id, {type:'init', playerId:p.id, code:p.code, orbs:s.orbs});
        course(p);
    }
    function publicStatus(p) {
        const s = p.lab1;
        if (!s) return null;
        return { stage, round, attempt: s.attempt, layout: s.layout, next: s.next,
            pickups: s.pickups, botPickups: s.botPickups, autoPickups:s.autoPickups, goal: s.field ? null : 4, field:s.field,
            completed: s.completed, completedAt: s.completedAt,
            nextSequence: s.seq + 1, elapsed: s.raceAt === null ? 0 : s.finishMs ?? now() - s.raceAt,
            ready: !s.field && s.raceAt === null, racing: !s.field && s.raceAt !== null && now() >= s.raceAt && s.finishMs === null, finishMs: s.finishMs, won: s.won,
            counts: s.counts, reportedControl: s.reportedControl };
    }
    function setStage(next) {
        if (!STAGES.includes(next)) throw new Error('Unknown Challenge 1 stage');
        stage = next; round++;
        // Legacy ESP and Challenge 1 do not share an arena or progress ledger.
        onStage(stage); // Capture the shared standings before resetting anyone.
        for (const p of Object.values(getPlayers())) resetPlayer(p);
        // A new round resets disconnected participants too, when they return.
        return summary();
    }
    function summary() {
        return { stage, round, intro: getIntro(), stages: STAGES.map((id, i) => ({ id, title: TITLES[i] })),
            players: Object.values(getPlayers()).map(p => ({ id: p.id, code: p.code, ...publicStatus(p),
                score: p.score, frozen: p.frozen, frozenReason:p.frozenReason, claimed: p.lab1?.claimed })), events: events.slice(-100) };
    }
    function feedback(p, message) {
        if (p.lab1 && now() - (p.lab1.feedbackAt || 0) < 1000) return;
        if (p.lab1) p.lab1.feedbackAt = now();
        send(p.id, { type: 'lab1_feedback', message });
    }
    function complete(p) {
        const s = p.lab1;
        if (s.completed) return;
        s.completed = true; s.completedAt = now();
        audit(p, 'completed', TITLES[STAGES.indexOf(stage)]);
        feedback(p, 'Step finished! You can keep playing. Your teacher will start the next step.');
    }
    function handle(p, data) {
        const s = p.lab1;
        if (!s || s.round !== round) return;
        if (p.frozen || now() < p.frozenUntil) return;
        if (['lab1_start','lab1_restart','lab1_rematch','lab1_return'].includes(data.type)) {
            if (Object.keys(data).some(k => !['type', 'round', 'attempt', 'seq'].includes(k)) || data.round !== round || data.attempt !== s.attempt ||
                !Number.isSafeInteger(data.seq) || data.seq <= s.seq ) return;
            if (data.type === 'lab1_return') {
                if (!s.savedField) return;
                s.seq = data.seq;
                return resumeField(p);
            }
            const first = s.raceAt === null;
            if (s.field) {
                if (stage !== 'observe' || s.finishMs === null || data.type !== 'lab1_rematch') return;
            } else if (first ? data.type !== 'lab1_start' : data.type !== 'lab1_restart' || now() - s.resetAt < 1000) return;
            s.seq = data.seq;
            const savedField = s.field ? {state:s, x:p.x, y:p.y, score:p.score, orbs:p.orbs} : s.savedField;
            if (!first) resetPlayer(p, true);
            const race = p.lab1;
            race.savedField = savedField;
            race.raceAt = now() + 3000;
            race.creditAt = race.raceAt;
            race.lastSnapshot = -Infinity;
            return;
        }
        if (data.type !== 'lab1_update') {
            // Legacy mutation messages cannot bypass this environment.
            audit(p, 'blocked', 'Only movement messages for your own player are allowed.');
            return;
        }
        if (!s.field && (s.raceAt === null || now() < s.raceAt)) return;
        const allowed = ['type', 'round', 'attempt', 'seq', 'x', 'y', 'score', 'control'];
        if (Object.keys(data).some(k => !allowed.includes(k)) || data.round !== round || data.attempt !== s.attempt ||
            !Number.isSafeInteger(data.seq) || data.seq <= s.seq ||
            !numeric(data.x) || !numeric(data.y) || !numeric(data.score) ||
            !Number.isInteger(data.score) || data.score < 0 || data.score > 10000 ||
            Math.abs(data.x) > LIMIT || Math.abs(data.y) > LIMIT ||
            (!['manual', 'bot'].includes(data.control) && !(s.field && data.control === 'auto'))) {
            audit(p, 'blocked', 'Invalid fields, stale round/sequence or values outside the lab bounds.');
            feedback(p, 'Message not sent: x and y must be numbers from -1900 to 1900. Score must be a whole number from 0 to 10000.');
            return;
        }
        s.seq = data.seq;
        s.reportedControl = data.control; // Client report, never proof of automation.
        s.claimed = { x: data.x, y: data.y, score: data.score };
        const elapsed = clamp((now() - s.creditAt) / 1000, 0, 0.25);
        s.creditAt = now();
        s.normalCredit = Math.min(NORMAL_SPEED * 0.25, s.normalCredit + NORMAL_SPEED * elapsed);
        s.labCredit = Math.min(LAB_SPEED * 0.25, s.labCredit + LAB_SPEED * elapsed);
        const dx = data.x - p.x, dy = data.y - p.y;
        const distance = Math.hypot(dx, dy);
        const speedViolation = distance > s.normalCredit + 0.5;
        const permissive = stage === 'speed' || stage === 'explore';
        const budget = permissive ? s.labCredit : s.normalCredit;
        const travelled = Math.min(distance, budget);
        if (speedViolation) audit(p, permissive ? 'speedAccepted' : 'speedLimited',
            `${Math.round(distance)} units claimed; ${Math.round(travelled)} applied. Normal speed: 200 units/s.`);
        const oldX = p.x, oldY = p.y;
        if (distance > 0) { p.x += dx / distance * travelled; p.y += dy / distance * travelled; }
        p.target_x = p.x; p.target_y = p.y;
        s.normalCredit = Math.max(0, s.normalCredit - travelled);
        s.labCredit = Math.max(0, s.labCredit - travelled);
        if (s.field) {
            if (fieldMove(p, oldX, oldY, send)) {
                p.frozen = true;
                p.frozenReason = 'bot';
                s.completed = true;
                s.completedAt = now();
                audit(p, 'bot', 'Part 5 complete. Player frozen after '+s.autoPickups+' auto-looted orbs.');
            }
            return;
        }
        // Late score echoes after a pickup are not evidence of an attempted cheat.
        if (data.score > p.score) {
            if (stage === 'explore') {
                audit(p, 'scoreAccepted', `Claimed score ${data.score} accepted in this lab only.`);
                p.score = data.score;
            } else {
                audit(p, 'scoreRejected', `Claimed ${data.score}; server score remains ${p.score}.`);
            }
        }
        // The opening race counts each orb once, in any order. The optional
        // timed exercises still use the fixed route followed by their controller.
        if (s.finishMs === null) {
            const vx = p.x - oldX, vy = p.y - oldY, length2 = vx * vx + vy * vy;
            const candidates = stage === 'observe' ? s.orbs : [s.orbs[s.next]];
            for (const orb of candidates) {
                if (orb.taken) continue;
                const t = length2 ? clamp(((orb.x - oldX) * vx + (orb.y - oldY) * vy) / length2, 0, 1) : 0;
                if (Math.hypot(orb.x - oldX - t * vx, orb.y - oldY - t * vy) > RaceCourse.pickupRadius(s.next)) continue;
                orb.taken = true;
                s.next++; s.pickups++; p.orbs++;
                if (data.control === 'bot') s.botPickups++;
                p.score = Math.min(10000, p.score + 1);
                orb.x = orb.y = 100000;
                send(p.id, { type: 'orb_moved', orb });
                if (s.next === s.orbs.length) {
                    s.finishMs = s.raceAt === null ? 0 : now() - s.raceAt;
                    s.won = s.finishMs < RaceCourse.duration(s.layout);
                    s.history.push({ layout: s.layout, ms: s.finishMs, won: s.won });
                    if (s.history.length > 8) s.history.shift();
                    audit(p, 'finish', `${s.finishMs} ms; ghost ${RaceCourse.duration(s.layout)} ms`);
                    if (stage === 'observe') {
                        if (s.savedField) return resumeField(p);
                        openField(p, now());
                        send(p.id, {type:'init', playerId:p.id, code:p.code, orbs:s.orbs});
                        course(p);
                        return;
                    }
                }
            }
        }
        const finished = s.finishMs !== null;
        const done = stage === 'speed' ? finished && s.won && !!s.counts.speedAccepted
            : stage === 'explore' ? finished && s.won && !!(s.counts.speedAccepted || s.counts.scoreAccepted)
            : stage === 'enforce' ? finished && !!(s.counts.speedLimited || s.counts.scoreRejected) : false;
        if (done) complete(p);
    }

    app.get('/lab1/session', (req, res) => {
        const time = now();
        for (const [token, record] of sessions) if (!record.connected && time - record.seen > SESSION_TTL) sessions.delete(token);
        let token = sessionToken(req), record = sessions.get(token);
        if (!record) {
            if (sessions.size >= 80) return res.status(429).json({ error: 'Workshop participant limit reached.' });
            token = crypto.randomBytes(24).toString('hex');
            record = { seen: time, connected: false, saved: null };
            sessions.set(token, record);
        }
        record.seen = time;
        // Browser-assigned token, not a participant-editable name or player code.
        res.setHeader('Set-Cookie', `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=1800${req.secure ? '; Secure' : ''}`);
        res.setHeader('Cache-Control', 'no-store');
        res.json({ ready: true });
    });
    app.get('/api/challenge1', (req, res) => res.json(summary()));
    app.post('/api/challenge1/stage', (req, res) => {
        if (!STAGES.includes(req.body?.stage)) return res.status(400).json({ error: 'Unknown stage' });
        res.json(setStage(req.body.stage));
    });
    app.post('/api/challenge1/reset', (req, res) => res.json(setStage(stage)));

    return {
        get active() { return stage !== 'off'; },
        get stage() { return stage; }, setStage, resetPlayer, handle, summary,
        get round() { return round; },
        shouldSnapshot(p) {
            if (now() - p.lab1.lastSnapshot < 100) return false;
            p.lab1.lastSnapshot = now(); return true;
        },
        canAttach(req) {
            const record = sessions.get(sessionToken(req));
            return !!record;
        },
        browserPlayers(req) {
            return Array.from(sessions.get(sessionToken(req))?.active || []);
        },
        attach(p, req) {
            const record = sessions.get(sessionToken(req));
            if (!record) return false;
            // Tabs get independent copies. A reload may overlap its old socket;
            // that must not lock either player out or share mutable arena state.
            const source = record.current || record.saved;
            const keys = ['lab1', 'x', 'y', 'score', 'orbs', 'frozen', 'frozenUntil', 'frozenReason'];
            record.active ||= new Set();
            record.active.add(p); record.current = p;
            record.connected = true; record.seen = now(); p.labSession = record;
            if (stage !== 'off' && source?.lab1?.round === round) {
                const restored = structuredClone(Object.fromEntries(keys.map(k => [k, source[k]])));
                Object.assign(p, restored);
                p.target_x = p.x; p.target_y = p.y;
                p.lab1.lastSnapshot = -Infinity;
                course(p);
            } else if (stage !== 'off') resetPlayer(p);
            return true;
        },
        detach(p) {
            if (!p?.labSession) return;
            const record = p.labSession;
            record.active?.delete(p);
            if (record.current === p) {
                record.saved = structuredClone(Object.fromEntries(['lab1', 'x', 'y', 'score', 'orbs', 'frozen', 'frozenUntil', 'frozenReason'].map(k => [k, p[k]])));
                record.current = Array.from(record.active || []).at(-1) || null;
            }
            record.connected = !!record.active?.size; record.seen = now();
        },
        snapshot(p, config) {
            const s = p.lab1;
            return { type: 'state', players: { [p.id]: { x: Math.round(p.x * 10) / 10,
                y: Math.round(p.y * 10) / 10, score: p.score, frozen: p.frozen || now() < p.frozenUntil } },
                config: { authority: 'server', prediction: false, interpolation: true, cheat_access: false, cheatLab: false },
                lab1: { stage, round, attempt: s.attempt, layout: s.layout, next: s.next,
                    field:s.field, rematch:!!s.savedField, botPickups:s.botPickups, autoPickups:s.autoPickups, flagged:p.frozenReason === 'bot',
                    completed: s.completed, nextSequence: s.seq + 1,
                    elapsed: s.raceAt === null ? 0 : s.finishMs ?? now() - s.raceAt,
                    ready: !s.field && s.raceAt === null, racing: !s.field && s.raceAt !== null && now() >= s.raceAt && s.finishMs === null,
                    finishMs: s.finishMs, won: s.won,
                    evidence: [s.counts.speedAccepted || 0, s.counts.speedLimited || 0,
                        s.counts.scoreAccepted || 0, s.counts.scoreRejected || 0] } };
        }
    };
};
