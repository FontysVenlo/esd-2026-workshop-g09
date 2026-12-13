'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const crypto = require('node:crypto');
const WebSocket = require('ws');

test('real HTTP/WebSocket flow: admin stages, isolated state, persistence and enforcement', { timeout: 45000 }, async t => {
    const pass = crypto.randomBytes(12).toString('hex');
    const child = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'),
        env: { ...process.env, HOST: '127.0.0.1', PORT: '0', ADMIN_USER: 'test', ADMIN_PASS: pass }, stdio: ['ignore', 'pipe', 'pipe'] });
    t.after(() => child.kill());
    const port = await new Promise((resolve, reject) => {
        let output = '';
        child.stdout.on('data', data => {
            output += data;
            const match = output.match(/Workshop server running at http:\/\/localhost:(\d+)/);
            if (match) resolve(Number(match[1]));
        });
        child.once('error', reject); child.once('exit', code => reject(new Error('Server exited: ' + code)));
    });
    const base = `http://127.0.0.1:${port}`;
    const headers = { Authorization: 'Basic ' + Buffer.from('test:' + pass).toString('base64'), 'Content-Type': 'application/json' };
    const admin = async (url, body) => {
        const response = await fetch(base + url, { headers, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
        assert.equal(response.status, 200); return response.json();
    };
    assert.equal((await fetch(base + '/api/challenge1')).status, 401);
    assert.equal((await fetch(base + '/admin.html')).status, 401);
    const panel=await (await fetch(base+'/admin.html',{headers})).text();
    assert.match(panel,/onclick="setEsp\(true\)">Start Challenge 2/);
    assert.match(panel,/onclick="debugEspPlay\(\)">Debug · Skip to Part 3 play/);
    assert.doesNotMatch(panel,/esp-test\.html/);
    const bookmark=await fetch(base+'/esp-test.html',{redirect:'manual'});
    assert.equal(bookmark.status,302);
    assert.equal(bookmark.headers.get('location'),'/');
    const worker = await fetch(base + '/lab1-worker.js');
    assert.match(worker.headers.get('content-security-policy'), /connect-src 'none'/);
    assert.match(worker.headers.get('content-security-policy'), /worker-src 'none'/);
    assert.match(await worker.text(), /new Function/);
    const invalidStage = await fetch(base + '/api/challenge1/stage', { method: 'POST', headers, body: '{"stage":"bad"}' });
    assert.equal(invalidStage.status, 400);
    await admin('/api/challenge1/stage', { stage: 'explore' });

    async function participant(cookie, match) {
        if (!cookie) cookie = (await fetch(base + '/lab1/session')).headers.get('set-cookie').split(';')[0];
        const ws = new WebSocket(base.replace('http', 'ws'), { headers: { Cookie: cookie, Origin: base } });
        const data = { ws, cookie, state: null, init: null };
        ws.on('message', raw => {
            const msg=JSON.parse(raw);
            if (msg.type==='lab_archive') data.archive=msg;
            if (msg.type==='esp_debug_play') data.debugPlay=msg;
            if (msg.type==='orb_moved') data.lastOrb=msg.orb;
            if (msg.type==='esp_last_killer') data.lastKiller=msg;
        });
        ws.on('message', raw => { const msg = JSON.parse(raw); if (msg.type === 'state') data.state = msg; if (msg.type === 'init') data.init = msg; if (msg.type === 'lab1_course') data.course = msg; });
        t.after(() => ws.terminate());
        await until(() => match ? data.state?.match === match : data.state?.lab1);
        return data;
    }
    async function until(fn) {
        const started = Date.now();
        while (!fn()) {
            if (Date.now() - started > 5000) throw new Error('Timed out waiting for server state');
            await new Promise(resolve => setTimeout(resolve, 20));
        }
    }
    const alice = await participant(), bob = await participant();
    assert.equal(Object.keys(alice.state.players).length, 1);
    assert.ok(!alice.state.players[bob.init.playerId]);
    const duplicate = await participant(alice.cookie);
    assert.notEqual(duplicate.init.playerId,alice.init.playerId);
    assert.deepEqual(Object.keys(duplicate.state.players),[duplicate.init.playerId]);
    duplicate.ws.close(); await new Promise(resolve=>duplicate.ws.once('close',resolve));
    function update(client, extra) {
        const l=client.state.lab1,p=client.state.players[client.init.playerId];
        client.ws.send(JSON.stringify({type:'lab1_update',round:l.round,attempt:l.attempt,seq:l.nextSequence,
            x:p.x,y:p.y,score:p.score,control:'bot',...extra}));
    }
    async function start(client) {
        const l = client.state.lab1;
        client.ws.send(JSON.stringify({type:'lab1_start',round:l.round,attempt:l.attempt,seq:l.nextSequence}));
        await until(()=>client.state.lab1.elapsed<0);
        await until(()=>client.state.lab1.racing);
    }
    await start(alice);
    update(alice,{score:9999});
    await until(()=>alice.state.players[alice.init.playerId].score===9999);
    assert.equal(alice.state.lab1.completed,false);assert.equal(alice.state.lab1.next,0);
    assert.equal(bob.state.players[bob.init.playerId].score,0);
    assert.equal(alice.state.players[alice.init.playerId].frozen,false);
    assert.equal(alice.course.checkpoints.length,4);assert.equal(alice.state.lab1.orbs,undefined);
    const restored=await participant(alice.cookie);
    alice.ws.close(); await new Promise(resolve=>alice.ws.once('close',resolve));
    assert.equal(restored.state.players[restored.init.playerId].score,9999);
    assert.equal(restored.course.layout,0);
    const previousRound=restored.state.lab1.round;
    await admin('/api/challenge1/stage',{stage:'enforce'});
    await until(()=>restored.state.lab1.round!==previousRound);
    await start(restored);
    update(restored,{x:160,score:9999});
    await until(()=>restored.state.lab1.evidence[1]>0);
    assert.ok(restored.state.players[restored.init.playerId].x<160);
    assert.equal(restored.state.players[restored.init.playerId].score,0);
    await admin('/api/players/'+restored.init.playerId+'/freeze',{});
    await until(()=>restored.state.players[restored.init.playerId].frozen);
    await admin('/api/players/'+restored.init.playerId+'/unfreeze',{});
    await until(()=>!restored.state.players[restored.init.playerId].frozen);
    const board=await admin('/api/scoreboard');assert.equal(board.challenge1.stage,'enforce');
    await admin('/api/challenge1/stage',{stage:'off'});
    await until(()=>restored.state&&!restored.state.lab1);
    assert.equal(Object.keys(restored.state.players).length,2);
    const intro = await admin('/api/challenge1/intro',{join:true});
    assert.equal(intro.intro.automated,true);
    await until(()=>restored.state.match==='intro' && restored.state.standings);
    assert.equal(restored.state.standings.length,3);
    assert.ok(restored.state.standings.some(row=>row.code==='GH'));
    assert.deepEqual(Object.keys(restored.state.standings[0]).sort(),['code','deaths','kills','score']);
    const shared = await admin('/api/scoreboard');
    assert.equal(shared.playerCount,2);
    assert.equal(restored.state.players.__ghost.frozen,false);
    assert.ok(shared.players.every(p=>!p.kills && !p.deaths));
    assert.ok(shared.introEndsAt > Date.now()+290000);
    assert.ok(shared.players.find(p=>p.bot && p.code==='GH'));
    await admin('/api/config',{cheatLab:true});
    await until(()=>restored.state.match==='esp' && bob.state.match==='esp');
    assert.deepEqual(Object.keys(restored.state.players),[restored.init.playerId]);
    assert.equal(restored.state.standings,undefined);
    assert.equal((await admin('/api/challenge1')).intro,null);
    const previousEsp = restored.state.espRound;
    const secondTab=await participant(restored.cookie,'esp');
    const myHeaders={...headers,Cookie:restored.cookie};
    const myLab=await (await fetch(base+'/api/lab',{headers:myHeaders})).json();
    assert.deepEqual(myLab.myTabs.map(t=>t.id).sort(),[restored.init.playerId,secondTab.init.playerId].sort());
    const debug=(id,round=previousEsp,auth=myHeaders)=>fetch(base+'/api/lab/debug-play',{
        method:'POST', headers:auth, body:JSON.stringify({round,playerId:id})
    });
    assert.equal((await debug(restored.init.playerId,previousEsp,{Cookie:restored.cookie,'Content-Type':'application/json'})).status,401);
    assert.equal((await debug(bob.init.playerId)).status,404);
    assert.equal((await debug(restored.init.playerId,previousEsp-1)).status,409);
    assert.equal((await debug(secondTab.init.playerId)).status,200);
    await until(()=>secondTab.debugPlay);
    assert.equal(secondTab.debugPlay.round,previousEsp);
    assert.equal(restored.debugPlay,undefined);
    assert.equal(bob.debugPlay,undefined);
    secondTab.ws.close();
    await new Promise(resolve=>secondTab.ws.once('close',resolve));
    await admin('/api/challenge1/intro',{join:true});
    assert.equal((await debug(restored.init.playerId)).status,409);
    await until(()=>restored.state.match==='intro');
    assert.equal(restored.state.config.cheatLab,false);
    await admin('/api/challenge1/stage',{stage:'bot'});
    assert.equal((await admin('/api/challenge1')).intro,null);
    assert.equal((await admin('/api/scoreboard')).introResult.total,3);
    await until(()=>restored.state.lab1?.stage==='bot' && restored.course.round===restored.state.lab1.round);
    assert.ok(restored.state.lab1.field);
    assert.equal(restored.course.checkpoints.length,0);
    assert.equal(restored.init.orbs.length,96);
    const near=restored.init.orbs.reduce((a,b)=>Math.hypot(a.x,a.y)<Math.hypot(b.x,b.y)?a:b);
    const stopAt=Date.now()+5000;
    while(!restored.state.players[restored.init.playerId].score) {
        assert.ok(Date.now()<stopAt,'the first orb must be reachable without another race');
        const p=restored.state.players[restored.init.playerId];
        const dx=near.x-p.x,dy=near.y-p.y,length=Math.hypot(dx,dy)||1;
        update(restored,{x:p.x+dx/length*Math.min(20,length),y:p.y+dy/length*Math.min(20,length)});
        await new Promise(resolve=>setTimeout(resolve,110));
    }
    assert.ok(restored.state.lab1.botPickups>=1);
    assert.equal(restored.state.lab1.racing,false);
    assert.equal(bob.state.players[bob.init.playerId].score,0);
    assert.equal(restored.state.standings,undefined);
    await admin('/api/players/'+restored.init.playerId+'/freeze',{});
    await admin('/api/config',{cheatLab:true});
    await until(()=>restored.state.match==='esp' && bob.state.match==='esp');
    assert.ok(restored.state.espRound>previousEsp);
    assert.equal(restored.state.players[restored.init.playerId].frozen,false);
    assert.equal(restored.state.players[restored.init.playerId].score,0);
    assert.deepEqual(Object.keys(bob.state.players),[bob.init.playerId]);
    assert.deepEqual(Object.keys(restored.state.players),[restored.init.playerId]);
    const round=restored.state.espRound;
    const me=()=>restored.state.players[restored.init.playerId];
    const send=message=>restored.ws.send(JSON.stringify(message));
    const joinEsp=client=>{
        for (const step of [1,2]) client.ws.send(JSON.stringify({type:'lab_progress',step,round}));
    };
    const practice=restored.init.orbs.at(-1);
    bob.lastOrb=null;
    await collect(practice,1);
    assert.equal(restored.lastOrb.id,practice.id);
    assert.equal(bob.lastOrb,null);
    assert.equal((await admin('/api/lab')).joined,0);
    joinEsp(restored);
    await until(()=>restored.state.standings?.length===1);
    assert.equal(me().score,0);
    assert.deepEqual(restored.init.orbs.at(-1),practice);
    assert.equal(bob.state.standings,undefined);
    assert.equal((await admin('/api/lab')).joined,1);
    joinEsp(bob);
    await until(()=>bob.state.players[restored.init.playerId] && restored.state.players[bob.init.playerId]);
    assert.equal((await admin('/api/lab')).joined,2);
    send({type:'lab_progress',step:3,round});
    await until(()=>restored.archive);
    assert.equal(restored.archive.record.code,'GH');
    assert.equal(restored.archive.record.source,'Multiplayer intro');
    assert.ok(restored.archive.path.length>=1 && restored.archive.path.length<=301);
    assert.equal(bob.archive,undefined);
    restored.ws.send(JSON.stringify({type:'lab_progress',step:3,round,discovery:'archive'}));
    await until(()=>bob.state.standings?.some(row=>row.code===restored.init.code && row.ghostBadge));
    assert.equal(bob.state.players.__ghost,undefined);
    const rewards=require('../public/esp-rewards');
    const levelUp=level=>send({type:'esp_upgrade',round,level,
        values:rewards.cases.map(args=>rewards.expected[level-1](...args))});
    assert.equal(restored.state.config.prediction,false);
    assert.equal(restored.state.config.authority,'server');
    levelUp(1);
    levelUp(1);
    levelUp(3);
    await until(()=>me().espLevel===1);
    // Measure a tick and an orb pickup at the first and last levels, then check reset.
    async function firstMove(distance) {
        const x=me().x, y=me().y;
        const first=new Promise(resolve=>{
            function watch(raw) {
                const frame=JSON.parse(raw);
                if (frame.type!=='state') return;
                const p=frame.players[restored.init.playerId];
                if (p.x===x) return;
                restored.ws.off('message',watch);
                resolve(p.x-x);
            }
            restored.ws.on('message',watch);
        });
        send({type:'update',x:x+100,y,score:0});
        assert.equal(await first,distance);
    }
    await firstMove(11);
    const [one,two,three]=restored.init.orbs;
    async function collect(orb,score) {
        send({type:'respawn',x:orb.x,y:orb.y});
        send({type:'eat_orb',orb_id:orb.id,amount:1});
        await until(()=>me().score===score);
    }
    await collect(one,2);
    for (let i=2;i<=8;i++) levelUp(i);
    await until(()=>me().espLevel===8);
    assert.equal(restored.state.players[bob.init.playerId].espLevel,0);
    await collect(two,5);
    await firstMove(18);
    assert.equal(me().score,5);
    const extras=await Promise.all(Array.from({length:9},()=>participant(null,'esp')));
    assert.ok(extras.every(c=>Object.keys(c.state.players).length===1 && !c.state.standings));
    extras.forEach(joinEsp);
    await until(()=>Object.keys(restored.state.players).length===11 && restored.state.standings?.length===10);
    assert.ok(restored.state.standings.every(p=>p.code!=='GH'));
    const projector=await admin('/api/scoreboard');
    assert.equal(projector.players.filter(p=>p.ghostBadge).length,1);
    assert.deepEqual(restored.state.standings.map(row=>row.code),projector.players.slice(0,10).map(p=>p.code));
    // Reports from either participant should mark the eater only for the victim.
    send({type:'player_eaten',victim_id:extras[0].init.code});
    extras[1].ws.send(JSON.stringify({type:'got_eaten',eater_id:restored.init.code}));
    await until(()=>extras[0].lastKiller && extras[1].lastKiller);
    for (const victim of extras.slice(0,2)) {
        assert.deepEqual(victim.lastKiller,{type:'esp_last_killer',round,killerId:restored.init.playerId});
    }
    assert.equal(restored.lastKiller,undefined);
    assert.equal(bob.lastKiller,undefined);
    await admin('/api/players/'+extras[0].init.playerId+'/reset',{});
    await until(()=>extras[0].lastKiller.killerId===null);
    extras.forEach(client=>client.ws.close());
    await admin('/api/lab/reset',{});
    await until(()=>restored.state.espRound!==round);
    assert.equal(me().espLevel,0);
    await collect(three,1);
    assert.ok((await admin('/api/scoreboard')).players.every(p=>!p.ghostBadge));
    await admin('/api/config',{cheatLab:false});
    await until(()=>!restored.state.match);
    assert.equal(restored.state.standings,undefined);
    // Check negotiated compression without downloading the large engine in tests.
    const compressed=await fetch(base+'/index.wasm',{method:'HEAD',headers:{'Accept-Encoding':'gzip'}});
    assert.equal(compressed.status,200);assert.equal(compressed.headers.get('content-encoding'),'gzip');
    assert.ok(Number(compressed.headers.get('content-length'))<12*1024*1024);
    assert.ok(compressed.headers.get('content-type').includes('application/wasm'));
    const identity=await fetch(base+'/index.wasm',{method:'HEAD',headers:{'Accept-Encoding':'identity'}});
    assert.equal(identity.headers.get('content-encoding'),null);
    const cache=await fetch(base+'/index.wasm',{method:'HEAD',headers:{'Accept-Encoding':'gzip','If-None-Match':compressed.headers.get('etag'),'Cache-Control':'max-age=0'}});
    assert.equal(cache.status,304);
});
