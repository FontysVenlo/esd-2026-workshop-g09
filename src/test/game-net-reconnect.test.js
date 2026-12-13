'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

test('repeated game startup opens one connection; session rejection retries and clears its notice', async () => {
    const sockets = [], timers = [], messages = [];
    let resolveSession, requests = 0;
    class Socket {
        static OPEN = 1;
        constructor() { sockets.push(this); this.readyState = 1; }
    }
    const window = { location: { protocol: 'http:', host: 'localhost' } };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/game-net.js'), 'utf8'), {
        window, WebSocket: Socket,
        fetch: () => { requests++; return new Promise(resolve => { resolveSession = resolve; }); },
        setTimeout: (fn, delay) => { timers.push({ fn, delay }); return timers.length; },
        requestAnimationFrame() {}, performance: { now: () => 0 }, console
    });
    const handler = text => messages.push(JSON.parse(text));
    window.GameNet.start(handler); window.GameNet.start(handler);
    assert.equal(requests, 1); assert.equal(sockets.length, 0);
    resolveSession({ ok: true }); await new Promise(resolve => setImmediate(resolve));
    assert.equal(sockets.length, 1);
    sockets[0].onclose({ code: 4009, reason: 'Old rejection message' });
    assert.equal(timers.length, 1);
    assert.match(messages.at(-1).message, /Reconnecting/);
    assert.doesNotMatch(messages.at(-1).message, /Close extra|session first/);
    timers[0].fn(); resolveSession({ ok: true });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(sockets.length, 2);
    sockets[1].onmessage({ data: JSON.stringify({ type: 'state', players: {}, config: {} }) });
    assert.ok(messages.some(m => m.type === 'notice' && m.message === ''));
    assert.equal(window.GameNet.isConnected(), true);
});

test('connection failure schedules only one retry and uses a short message', async () => {
    const timers = [], messages = [];
    const window = { location: { protocol: 'http:', host: 'localhost' } };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/game-net.js'), 'utf8'), {
        window, WebSocket: class {}, fetch: async () => { throw new Error('offline'); },
        setTimeout: (fn, delay) => { timers.push({ fn, delay }); return 1; },
        requestAnimationFrame() {}, performance: { now: () => 0 }, console
    });
    window.GameNet.start(text => messages.push(JSON.parse(text)));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(timers.length, 1); assert.equal(timers[0].delay, 2000);
    assert.equal(messages.at(-1).message, 'Cannot reach the game server. Reconnecting...');
});
