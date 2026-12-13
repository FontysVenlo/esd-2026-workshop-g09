'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

test('lab rendering interpolates while subscribers retain actual server snapshots', async () => {
    let frame, socket, time = 0;
    class Socket {
        static OPEN = 1;
        constructor() { socket = this; this.readyState = 1; }
    }
    const window = { RaceCourse: require('../public/race-course'), location: { protocol: 'http:', host: 'localhost' } };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/game-net.js'), 'utf8'), {
        window, WebSocket: Socket, fetch: async () => ({ ok: true }), console,
        setTimeout, performance: { now: () => time }, requestAnimationFrame: fn => { frame = fn; }
    });
    const rendered = [], received = [];
    window.GameNet.start(text => rendered.push(JSON.parse(text)));
    window.GameNet.onMessage(msg => received.push(msg));
    await new Promise(resolve => setImmediate(resolve));
    function state(x, round = 1, frozen = false, field = false) {
        socket.onmessage({ data: JSON.stringify({ type: 'state',
            config: { interpolation: true, prediction: false },
            players: { a: { x, y: 0, frozen } }, lab1: { stage: 'observe', round, attempt: 1, elapsed: 0, racing: false, field } }) });
    }
    socket.onmessage({data:JSON.stringify({type:'lab1_course',round:1,attempt:1,layout:0})});
    state(0); frame(0);
    assert.ok(rendered.at(-1).players.__ghost);
    assert.equal(received.at(-1).players.__ghost, undefined);
    time = 50; state(10); frame(100);
    assert.equal(rendered.at(-1).players.a.x, 5);
    assert.equal(received.at(-1).players.a.x, 10);
    assert.equal(rendered.at(-1).config.interpolation, false);
    frame(150); assert.equal(rendered.at(-1).players.a.x, 10);
    state(10,1,false,true); frame(160);
    assert.deepEqual(Object.keys(rendered.at(-1).players),['a']);
    time = 100; state(100, 2); frame(100);
    assert.equal(rendered.at(-1).players.a.x, 100);
    time = 150; state(120, 2, true); frame(150);
    assert.equal(rendered.at(-1).players.a.x, 120);
});
