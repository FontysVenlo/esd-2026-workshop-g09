/*
 * game-net.js — the game's network layer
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

    let socket = null;
    let messageHandler = null;   // set by the game via GameNet.start()
    let pending = [];            // messages that arrived before the game was ready

    function serverUrl() {
        const protocol = window.location.protocol === 'https:' ? 'wss://' : 'ws://';
        return protocol + window.location.host;
    }

    function connect() {
        socket = new WebSocket(serverUrl());

        socket.onopen = () => {
            console.log('[GameNet] Connected to', socket.url);
        };

        socket.onmessage = (event) => {
            receive(event.data);
        };

        socket.onclose = () => {
            console.log(`[GameNet] Disconnected. Reconnecting in ${RECONNECT_DELAY_MS / 1000}s...`);
            setTimeout(connect, RECONNECT_DELAY_MS);
        };
    }

    // Every incoming message passes through here on its way to the game.
    function receive(text) {
        if (messageHandler) {
            messageHandler(text);
        } else {
            pending.push(text);
        }
    }

    // Every outgoing message passes through here.
    function send(message) {
        if (!socket || socket.readyState !== WebSocket.OPEN) {
            return false;
        }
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
        }
    };

    window.GameNet = GameNet;
})();
