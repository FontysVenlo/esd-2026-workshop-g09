'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawn } = require('node:child_process');

test('Challenge 2 starts and ends in place without changing other classroom settings', async () => {
    const html = fs.readFileSync(path.join(__dirname, '../private/admin.html'), 'utf8');
    const elements = Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)]
        .map(([,id]) => [id, { replaceChildren(first) { this.value = first?.value; } }]));
    const requests = [];
    let active = false;
    const context = {
        window: { CheatLabLayout: () => ({}) }, setInterval() {},
        Option: function(text,value) { this.value=value; },
        document: { getElementById: id => elements[id] },
        async adminFetch(url, options) {
            if (options?.method === 'POST') {
                const body = JSON.parse(options.body);
                requests.push([url,body]);
                if (url === '/api/lab/debug-play') return Response.json({code:'B2'});
                active = body.cheatLab;
            }
            if (url === '/api/challenge1') return Response.json({stage:'off', stages:[], players:[], round:1});
            if (url === '/api/lab') return Response.json({cheatLab:active, joined:active ? 2 : 0, connected:5,
                round:42, myTabs:[{id:'one',code:'A1'},{id:'two',code:'B2'}]});
            return Response.json({});
        }
    };
    const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)[1];
    vm.runInNewContext(script,context);
    await context.refreshLab();
    assert.equal(elements.startEsp.hidden,false);
    assert.equal(elements.startEsp.disabled,false);
    assert.equal(elements.debugEsp.disabled,true);
    await context.setEsp(true);
    assert.equal(elements.startEsp.hidden,true);
    assert.equal(elements.stopEsp.hidden,false);
    assert.match(elements.espStatus.textContent,/2 of 5 in multiplayer/);
    assert.equal(elements.debugEsp.disabled,false);
    assert.equal(elements.debugTab.hidden,false);
    elements.debugTab.value='two';
    await context.debugEspPlay();
    assert.match(elements.debugStatus.textContent,/B2/);
    await context.setEsp(false);
    assert.equal(elements.startEsp.hidden,false);
    assert.equal(elements.debugEsp.disabled,true);
    assert.deepEqual(requests,[['/api/config',{cheatLab:true}],
        ['/api/lab/debug-play',{round:42,playerId:'two'}],['/api/config',{cheatLab:false}]]);
});

test('expired admin login pauses network polling and offers one explicit sign-in button', async () => {
    let requests = 0, reloads = 0;
    const nodes = [];
    const document = {
        getElementById: id => nodes.find(n => n.id === id),
        createTextNode: text => text,
        createElement: tag => ({ tag, children: [], style: {}, append(...children) { this.children.push(...children); }, setAttribute() {}, addEventListener(event, fn) { this[event] = fn; } }),
        body: { prepend: node => nodes.push(node) }
    };
    const window = { location: { reload() { reloads++; } } };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/admin-session.js'), 'utf8'), {
        window, document,
        fetch: async () => { requests++; return new Response('{"error":"Sign in required"}', { status: 401 }); }
    });
    assert.equal((await window.adminFetch('/api/config')).status, 401);
    for (let i = 0; i < 10; i++) assert.equal((await window.adminFetch('/api/scoreboard')).status, 401);
    assert.equal(requests, 1); assert.equal(nodes.length, 1); assert.equal(reloads, 0);
    nodes[0].children.find(node => node.tag === 'button').click();
    assert.equal(reloads, 1);
});

test('without ADMIN_PASS there is no fixed default; each run prints its own temporary password', async t => {
    const seen = [];
    for (let restart = 0; restart < 2; restart++) {
        const env = { ...process.env, HOST: '127.0.0.1', PORT: '0' };
        delete env.ADMIN_USER; delete env.ADMIN_PASS;
        const child = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), env, stdio: ['ignore', 'pipe', 'pipe'] });
        t.after(() => child.kill());
        const [port, pass] = await new Promise((resolve, reject) => {
            let output = '';
            child.stdout.on('data', data => {
                output += data;
                const port = output.match(/Workshop server running at http:\/\/localhost:(\d+)/);
                const pass = output.match(/Temporary admin password for this run: (\S+)/);
                if (port && pass) resolve([port[1], pass[1]]);
            });
            child.once('error', reject);
            child.once('exit', code => reject(new Error('Server exited: ' + code)));
        });
        assert.ok(pass.length >= 12);
        seen.push(pass);
        const auth = credentials => ({ headers: { Authorization: 'Basic ' + Buffer.from(credentials).toString('base64') } });
        const base = 'http://127.0.0.1:' + port;
        const denied = await fetch(base + '/api/config');
        assert.equal(denied.status, 401);
        assert.equal(denied.headers.get('www-authenticate'), null);
        const wrong = await fetch(base + '/api/scoreboard', auth('admin:wrong'));
        assert.equal(wrong.status, 401); assert.equal(wrong.headers.get('www-authenticate'), null);
        const page = await fetch(base + '/admin.html');
        assert.equal(page.status, 401); assert.match(page.headers.get('www-authenticate'), /Basic/);
        const signedIn = await fetch(base + '/api/config', auth('admin:' + pass));
        assert.equal(signedIn.status, 200);
        child.kill();
    }
    assert.notEqual(seen[0], seen[1], 'every run gets a new password');
});
