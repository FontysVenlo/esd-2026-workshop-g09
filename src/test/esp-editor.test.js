'use strict';
// The Challenge 2 bonus editor accepts a small, safe JavaScript-like language.
// These cases are the ways students naturally write each answer.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path'), vm = require('vm');

const ctx = {}; ctx.window = ctx; ctx.globalThis = ctx; vm.createContext(ctx);
const load = f => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
vm.runInContext(load('workshop-expressions.js'), ctx);
vm.runInContext(load('esp-rewards.js'), ctx);
vm.runInContext(load('esp-workshop.js').replace('root.createEspWorkshop=create;',
    'root.createEspWorkshop=create; root.__check=check; root.__levels=levels;'), ctx);
const check = (level, body) => ctx.__check(ctx.__levels[level], body);

test('common student styles pass', () => {
    const ok = [
        [0, ['player.code === me.code', "'#' + player.code"]],
        [1, ['player.score - me.score', 'gap > 0']],
        [2, 'return Math.round(Math.sqrt((player.x-me.x)**2 + (player.y-me.y)**2));'],
        [2, 'return Math.round(Math.sqrt(Math.pow(player.x-me.x,2)+Math.pow(player.y-me.y,2)));'],
        [3, 'if (me.score > player.score) {\n  return "green";\n} else if (me.score < player.score) {\n  return "red";\n} else {\n  return "white";\n}'],
        [3, 'if (me.score > player.score) return "green";\nelse if (me.score < player.score) return "red";\nelse return "white";'],
        [3, 'return me.score > player.score ? "green" : me.score < player.score ? "red" : "white";'],
        [5, 'if (me.lastKiller == null || me.lastKiller.code != player.code) { return false; }\nreturn true;'],
        [5, 'return me.lastKiller?.code === player.code;'],
        [6, 'const d = player.score - me.score;\nreturn d * Math.sign(d);'],
        [7, 'return {\n  x: (player.x + 2000) / 4000 * 160,\n  y: (player.y + 2000) / 4000 * 160\n};'],
    ];
    for (const [level, body] of ok) assert.doesNotThrow(() => check(level, body), JSON.stringify(body));
});

test('wrong logic and unsupported syntax get clear messages', () => {
    assert.throws(() => check(3, 'if (me.score < player.score) {\n  return "green";\n} else {\n  return "red";\n}'), /expected "\w+" but got "\w+"/);
    assert.throws(() => check(0, ['player.code === me.code', '`#${player.code}`']), /Template strings/);
    assert.throws(() => check(2, 'for (let i = 0; i < 3; i++) { }\nreturn 1;'), /for isn’t supported/);
    assert.throws(() => check(0, ['[1,2][0] == 1', '"#" + player.code']), /Arrays and \[ \]/);
    assert.throws(() => check(3, 'if me.score > player.score { return "green"; }\nreturn "white";'), /braces/);
});
