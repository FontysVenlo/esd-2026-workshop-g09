/*
 * game-net.js - the game's network layer
 * =======================================
 * Every message between this browser and the game server goes through this file.
 * The game itself (Godot, compiled to WebAssembly) never talks to the server directly:
 * it calls the GameNet functions below, and GameNet hands incoming messages back to it.
 *
 * Transport: one WebSocket to the same host that served this page.
 * Format:    every message is a JSON object with a "type" field, sent as text.
 *
 * ---------------------------------------------------------------------------
 * CLIENT -> SERVER
 * ---------------------------------------------------------------------------
 *   update        { type, x, y, score }      Position (and score) of this player.
 *                                            Sent 20 times per second while something changes.
 *   respawn       { type, x, y, score: 0 }   This player respawned at a new position.
 *   eat_orb       { type, orb_id, amount }   This player ate the orb with id orb_id.
 *   player_eaten  { type, victim_id }        This player ate the player with code victim_id.
 *   got_eaten     { type, eater_id }         This player was eaten by the player with code eater_id.
 *   lab_progress  { type, step }             Cheat Lab: this player finished lab step 1, 2 or 3.
 *
 * ---------------------------------------------------------------------------
 * SERVER -> CLIENT
 * ---------------------------------------------------------------------------
 *   init                { type, playerId, code, orbs }   Sent once after connecting.
 *   state               { type, players, config }        Snapshot of all players, 20 times per second.
 *   orb_moved           { type, orb }                    An orb was eaten and respawned elsewhere.
 *   eaten               { type }                         You were eaten: respawn.
 *   ate_player          { type, gained }                 You ate someone (reported by them).
 *   alert               { type, message }                Server warning (e.g. bot detector).
 *   notice              { type, message }                Big on-screen message ("" clears it).
 *   challenge_complete  { type, challenge, timeMs, place }
 */
(function () {
    'use strict';

    const RECONNECT_DELAY_MS = 2000;

    let socket = null, connecting = false, retryTimer = null, connectionNotice = false;
    let messageHandler = null;   // set by the game via GameNet.start()
    let pending = [];            // messages that arrived before the game was ready
    const listeners = [];        // extra readers (e.g. cheatlab.js), get every message parsed
    let labActive = false;
    let lastInit = null, lastState = null, lastCourse = null;
    let renderFrom = null, renderTo = null, renderAt = 0, renderRound = -1;
    // Workshop inputs are absolute positions. Keep the latest sent step until
    // the server acknowledges its sequence. Earlier echoes must not rewind it.
    const stepMs = 50;
    let motion = null;
    function between(from, to, alpha) {
        return {x:from.x+(to.x-from.x)*alpha, y:from.y+(to.y-from.y)*alpha};
    }
    function visibleStep(time) {
        return between(motion.from, motion.to, Math.max(0, Math.min(1, (time-motion.at)/stepMs)));
    }
    function predict(msg) {
        const lab = renderTo?.lab1;
        const player = renderTo?.players[lastInit?.playerId];
        if (!player || player.frozen || !['observe','bot'].includes(lab.stage) ||
            !(lab.racing || lab.field) || msg.round!==lab.round || msg.attempt!==lab.attempt) return;
        // Bound the visual lead during a stalled connection. Score, pickups
        // and completion always come from server snapshots.
        if (Math.hypot(msg.x-player.x,msg.y-player.y)>100) return;
        const at=performance.now();
        const from=motion ? visibleStep(at) : player;
        motion={from, to:{x:msg.x,y:msg.y}, at, seq:msg.seq};
    }
    function reconcile(state,reset) {
        const lab=state.lab1, player=state.players[lastInit?.playerId];
        if (reset || !player || player.frozen || !(lab.racing || lab.field)) {
            motion=null;
        } else if (motion && lab.nextSequence>motion.seq) {
            // Ease small server corrections into the displayed path.
            if (Math.hypot(player.x-motion.to.x,player.y-motion.to.y)>0.1) {
                const at=performance.now();
                motion={from:visibleStep(at),to:player,at,seq:lab.nextSequence-1};
            } else motion.to=player;
        }
    }
    // Only the rendered local position is predicted. Subscribers receive raw packets.
    function renderFrame(time) {
        if (labActive && renderTo && messageHandler) {
            const alpha = Math.min(1, Math.max(0, (time - renderAt) / (renderTo.lab1?.snapshotMs || 100)));
            const players = {};
            for (const [id, player] of Object.entries(renderTo.players)) {
                const from = renderFrom?.players[id] || player;
                const pos=motion && id===lastInit?.playerId ? visibleStep(time) : between(from,player,alpha);
                players[id] = { ...player, ...pos };
            }
            if (!renderTo.lab1.field && lastCourse && renderTo.lab1.round === lastCourse.round && renderTo.lab1.attempt === lastCourse.attempt && window.RaceCourse) {
                const elapsed = renderTo.lab1.elapsed + (renderTo.lab1.racing ? Math.max(0,time-renderAt) : 0);
                players.__ghost = { ...window.RaceCourse.ghost(lastCourse.layout, elapsed), code: 'GH', score: window.RaceCourse.ghostScore(lastCourse.layout, elapsed), frozen: true };
            }
            messageHandler(JSON.stringify({ type: 'state', players,
                config: { ...renderTo.config, interpolation: false } }));
        }
        requestAnimationFrame(renderFrame);
    }
    requestAnimationFrame(renderFrame);

    function serverUrl() {
        const protocol = window.location.protocol === 'https:' ? 'wss://' : 'ws://';
        return protocol + window.location.host;
    }

    function retry(message, delay = RECONNECT_DELAY_MS) {
        connectionNotice = true;
        receive(JSON.stringify({ type: 'notice', message }));
        if (retryTimer !== null) return;
        retryTimer = setTimeout(() => { retryTimer = null; connect(); }, delay);
    }
    async function connect() {
        // Godot can call start more than once while loading. Only one handshake
        // may run, including while its session HTTP request is still in flight.
        if (connecting || socket) return;
        connecting = true;
        try {
            const response = await fetch('/lab1/session', { credentials: 'same-origin', cache: 'no-store' });
            if (!response.ok) throw new Error('Session unavailable');
            const ws = new WebSocket(serverUrl());
            socket = ws;
            ws.onopen = () => console.log('[GameNet] Connected');
            ws.onmessage = event => { if (socket === ws) receive(event.data); };
            ws.onerror = () => {}; // onclose handles recovery without duplicate retries.
            ws.onclose = event => {
                if (socket !== ws) return;
                socket = null; renderTo = null; motion = null;
                if (event.code === 1008) {
                    receive(JSON.stringify({ type: 'notice', message: 'Connection blocked. Open the game using the workshop link from your teacher.' }));
                    return;
                }
                retry(event.code === 1013 ? 'The workshop is full. Trying again shortly...' : 'Connection lost. Reconnecting...',
                    event.code === 1013 ? 10000 : RECONNECT_DELAY_MS);
            };
        } catch (_) {
            retry('Cannot reach the game server. Reconnecting...');
        } finally { connecting = false; }
    }

    // Every incoming message passes through here on its way to the game.
    function receive(text) {
        let parsed;
        try { parsed = JSON.parse(text); } catch (e) { return; }
        // The server resolves GH collisions once. Godot skips local eating for frozen replicas.
        if (parsed.type === 'gh_reward' && window.player) {
            window.player.score = parsed.score;
            return;
        }
        if (parsed.type === 'init') lastInit = parsed;
        if (parsed.type === 'lab1_course') lastCourse = parsed;
        if (parsed.type === 'state') {
            if (connectionNotice) {
                connectionNotice = false;
                receive(JSON.stringify({ type: 'notice', message: '' }));
            }
            lastState = parsed;
            labActive = !!parsed.lab1 && parsed.lab1.stage !== 'off';
        }
        if (messageHandler) {
            if (parsed.type === 'state' && labActive) {
                const changedRound = renderRound !== parsed.lab1.round + ':' + parsed.lab1.attempt ||
                    renderTo?.lab1.field !== parsed.lab1.field;
                reconcile(parsed,changedRound);
                renderFrom = changedRound ? parsed : renderTo || parsed;
                renderTo = parsed;
                renderRound = parsed.lab1.round + ':' + parsed.lab1.attempt;
                renderAt = performance.now();
                // Freeze and round resets take effect immediately.
                if (changedRound || Object.values(parsed.players).some(p => p.frozen)) renderFrom = parsed;
            } else {
                if (parsed.type === 'init' || parsed.type === 'state') { renderTo = null; motion = null; }
                messageHandler(text);
            }
        } else {
            pending.push(text);
        }
        if (listeners.length) {
            listeners.forEach(fn => { try { fn(parsed); } catch (e) { console.error('[GameNet] listener error', e); } });
        }
    }

    // Every outgoing message passes through here.
    function send(message) {
        if (labActive && !['lab1_update', 'lab1_start', 'lab1_restart', 'lab1_rematch', 'lab1_return'].includes(message.type)) return false;
        if (!socket || socket.readyState !== WebSocket.OPEN) {
            return false;
        }
        if (socket.bufferedAmount > 8192) return false;
        socket.send(JSON.stringify(message));
        return true;
    }

    const GameNet = {
        // Called once by the game when it has loaded. handler(text) receives every server message.
        start(handler) {
            messageHandler = handler;
            pending.forEach(text => messageHandler(text));
            pending = [];
            if (!socket) connect();
        },

        isConnected() {
            return !!socket && socket.readyState === WebSocket.OPEN;
        },

        sendPositionUpdate(x, y, score) {
            return send({ type: 'update', x: x, y: y, score: score });
        },

        sendRespawn(x, y) {
            return send({ type: 'respawn', x: x, y: y, score: 0 });
        },

        sendOrbEaten(orbId, amount) {
            const message = { type: 'eat_orb', amount: amount };
            if (orbId >= 0) message.orb_id = orbId;
            return send(message);
        },

        sendPlayerEaten(victimCode) {
            return send({ type: 'player_eaten', victim_id: victimCode });
        },

        sendGotEaten(eaterCode) {
            return send({ type: 'got_eaten', eater_id: eaterCode });
        },

        sendLabProgress(step, round, discovery) {
            return send({ type: 'lab_progress', step, round, discovery });
        },
        sendEspUpgrade(round, level, values) {
            return send({ type: 'esp_upgrade', round, level, values });
        },

        // The next input should build on the last successful send, even when
        // several client ticks fit into one server round trip.
        workshopPosition() {
            return motion && {x:motion.to.x, y:motion.to.y};
        },
        sendWorkshopUpdate(message) {
            if (!send(message)) return false;
            if (message.type==='lab1_update') predict(message);
            else motion=null;
            return true;
        },

        // Lets other scripts (the Cheat Lab) read every server message, already parsed.
        onMessage(fn) {
            listeners.push(fn);
            if (lastInit) fn(lastInit);
            if (lastCourse) fn(lastCourse);
            if (lastState) fn(lastState);
        }
    };

    window.GameNet = GameNet;
})();
