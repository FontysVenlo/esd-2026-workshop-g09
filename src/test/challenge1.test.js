"use strict";
const test = require('node:test');
const assert = require('node:assert/strict');
const createLab = require('../authority-lab');
const tracks = require('../public/race-course');
function fixture(stage = 'enforce') {
    let time = 100000;
    const players = {}, messages = [], routes = {};
    const app = { get: (p,f) => routes['GET '+p] = f, post: (p,f) => routes['POST '+p] = f };
    const lab = createLab({ app, getPlayers: () => players, send: (id,msg) => messages.push({id,...structuredClone(msg)}), now: () => time });
    lab.setStage(stage);
    function add(id='A1') { const p = {id,code:id}; players[id]=p;lab.resetPlayer(p);return p; }
    function begin(p) {
        lab.handle(p,{type:'lab1_start',round:lab.round,attempt:p.lab1.attempt,seq:p.lab1.seq+1});
    }
    function update(p, extra={}, ms=100) {
        if(!p.lab1.field && p.lab1.raceAt===null) { begin(p);time+=3000; }
        if(time<p.lab1.raceAt)time=p.lab1.raceAt;
        time+=ms; lab.handle(p,{type:'lab1_update',round:lab.round,attempt:p.lab1.attempt,seq:p.lab1.seq+1,
            x:p.x,y:p.y,score:p.score,control:'bot',...extra});
    }
    function drive(p, multiplier=1, score, control='bot') {
        for(let i=0;i<1000 && p.lab1.finishMs===null;i++) {
            const o=p.lab1.orbs[p.lab1.next],dx=o.x-p.x,dy=o.y-p.y,length=Math.hypot(dx,dy)||1;
            const step=Math.min(length,20*multiplier);
            update(p,{x:p.x+dx/length*step,y:p.y+dy/length*step,score:score??p.score,control});
        }
        assert.notEqual(p.lab1.finishMs,null,'race must finish within bounded simulation');
    }
    function restart(p) { time+=1000;lab.handle(p,{type:'lab1_restart',round:lab.round,attempt:p.lab1.attempt,seq:p.lab1.seq+1}); }
    return {lab,add,update,drive,restart,players,messages,routes,begin,advance:ms=>time+=ms};
}

test('one race opens a personal field and stale restart commands cannot reset it',()=>{
    const f=fixture('observe'), p=f.add(), other=f.add('B2');
    f.drive(p,1,undefined,'manual');
    assert.equal(p.lab1.field,true);
    assert.equal(other.lab1.field,false);
    assert.equal(p.lab1.orbs.length,96);
    assert.equal(p.lab1.completed,false);
    const attempt=p.lab1.attempt;
    f.restart(p);
    assert.equal(p.lab1.attempt,attempt);
    assert.equal(f.lab.snapshot(p).lab1.racing,false);
    assert.equal(f.lab.snapshot(p).lab1.ready,false);
    const target=p.lab1.orbs[0];
    target.x=p.x+16; target.y=p.y;
    f.update(p,{x:target.x,control:'manual'});
    assert.ok(p.score>=1);
    assert.equal(p.lab1.orbs.length,96);
    assert.ok(Math.hypot(target.x-p.x,target.y-p.y)>200);
    assert.equal(other.score,0);
});

test('GH rematches restart the clock and restore only the requesting player’s field on finish or exit',()=>{
    const f=fixture('observe'), p=f.add(), other=f.add('B2');
    const command=type=>f.lab.handle(p,{type,round:f.lab.round,attempt:p.lab1.attempt,seq:p.lab1.seq+1});
    command('lab1_rematch');
    assert.equal(p.lab1.raceAt,null);
    f.drive(p,1,undefined,'manual');
    Object.assign(p.lab1.orbs[0],{x:p.x,y:p.y});
    f.update(p,{control:'manual'});
    const field=structuredClone(p.lab1.orbs), score=p.score, position=[p.x,p.y];
    assert.ok(score>0);
    const before=structuredClone(other);
    for (const finish of [true,false,true]) {
        const history=p.lab1.history.length;
        command('lab1_rematch');
        const race=f.lab.snapshot(p).lab1;
        assert.ok(race.rematch && !race.field);
        assert.equal(race.elapsed,-3000);
        assert.equal(race.next,0);
        assert.equal(p.score,0);
        assert.equal(p.lab1.orbs.length,4);
        f.restart(p);
        if (finish) f.drive(p,1,undefined,'manual');
        else command('lab1_return');
        assert.ok(p.lab1.field);
        assert.equal(p.lab1.history.length,history+Number(finish));
        assert.deepEqual(p.lab1.orbs,field);
        assert.deepEqual([p.x,p.y],position);
        assert.equal(p.score,score);
        assert.deepEqual(other,before);
    }
    const bot=fixture('bot'), b=bot.add();
    bot.lab.handle(b,{type:'lab1_rematch',round:bot.lab.round,attempt:b.lab1.attempt,seq:0});
    assert.ok(b.lab1.field);
});

function loot(f,p,control='auto') {
    const dist=o=>Math.hypot(o.x-p.x,o.y-p.y);
    const target=p.lab1.orbs.reduce((a,b)=>dist(a)<dist(b)?a:b);
    const fraction=Math.min(1,20/(dist(target)||1));
    f.update(p,{control,x:p.x+(target.x-p.x)*fraction,y:p.y+(target.y-p.y)*fraction});
}

test('only the 30th Part 5 pickup freezes the player, even with overlapping orbs',()=>{
    const f=fixture('bot'),p=f.add(),q=f.add('B2');
    assert.ok(p.lab1.field && q.lab1.field);
    for(let i=0;i<320;i++) loot(f,p,'bot');
    assert.ok(p.lab1.botPickups>0);
    assert.equal(p.frozen,false);
    assert.equal(p.lab1.autoPickups,0);
    const pickup=control=>{
        Object.assign(p.lab1.orbs[0],{x:p.x+5,y:p.y});
        f.update(p,{control});
    };
    // Keep other orbs clear so we control the exact number of pickups.
    for (const orb of p.lab1.orbs) Object.assign(orb,{x:1600,y:1600});
    p.x=p.y=0;
    for(let i=0;i<29;i++) pickup('auto');
    f.advance(60000);
    pickup('manual');
    pickup('bot');
    assert.equal(f.lab.snapshot(p).lab1.autoPickups,29);
    assert.equal(p.frozen,false);
    const score=p.score;
    Object.assign(p.lab1.orbs[1],{x:p.x+5,y:p.y});
    pickup('auto');
    assert.equal(p.score,score+1);
    assert.equal(p.lab1.autoPickups,30);
    assert.ok(p.frozen && p.lab1.completed);
    assert.ok(f.lab.snapshot(p).lab1.flagged);
    assert.equal(f.lab.summary().players[0].frozenReason,'bot');
    const before=[p.x,p.y,p.score];
    f.update(p,{x:p.x+10,control:'manual'});
    assert.deepEqual([p.x,p.y,p.score],before);
    assert.equal(q.frozen,false);
    p.frozen=false; p.frozenReason=null;
    pickup('auto');
    assert.equal(p.frozen,false);
    f.lab.setStage('off');
    assert.ok(!p.frozen && !p.lab1.field);
});

test('idle time, ordinary steering and an auto label alone do not trigger a freeze',()=>{
    const f=fixture('bot'),p=f.add();
    for(let i=0;i<350;i++) loot(f,p,'manual');
    for(let i=0;i<350;i++) f.update(p,{control:'auto'});
    f.advance(60000);
    for(let i=0;i<350;i++) f.update(p,{control:'auto',x:p.x+(i%2?10:-10)});
    assert.equal(p.frozen,false);
    assert.equal(p.lab1.completed,false);
});

test('score-only claim changes accepted score but cannot win a race',()=>{
    const f=fixture('explore'),p=f.add();f.update(p,{score:9999});
    assert.equal(p.score,9999);assert.equal(p.lab1.next,0);assert.equal(p.lab1.completed,false);
    f.drive(p,2,9999);assert.equal(p.lab1.completed,true);
});
test('speed advantage beats ghost but enforcement limits same claims without blocking legal automation',()=>{
    const f=fixture('speed'),p=f.add();f.drive(p,4);const fast=p.lab1.finishMs;
    assert.equal(p.lab1.completed,true);assert.ok(p.lab1.counts.speedAccepted>0);
    f.lab.setStage('enforce');f.drive(p,4,9999);
    assert.equal(p.lab1.completed,true);assert.ok(p.lab1.finishMs>fast);
    assert.ok(p.lab1.counts.speedLimited>0);assert.ok(p.lab1.counts.scoreRejected>0);assert.equal(p.score,4);
    f.restart(p);f.drive(p);assert.equal(p.lab1.next,4);
});
test('opening race accepts all 24 routes, counts each orb once, and opens the field on pickup four',()=>{
    function orders(ids) {
        return ids.length ? ids.flatMap(id=>orders(ids.filter(n=>n!==id)).map(rest=>[id,...rest])) : [[]];
    }
    for (const route of orders([0,1,2,3])) {
        const f=fixture('observe'), p=f.add(), gates=tracks.checkpoints(0);
        for (const [index,id] of route.entries()) {
            const {x,y}=gates[id];
            for(let step=0;step<90 && p.lab1.next===index;step++) f.update(p,{x,y,control:'manual'},50);
            assert.equal(p.lab1.next,index+1,'route '+route.join(','));
            assert.equal(p.lab1.field,index===3);
            if (!p.lab1.field) {
                for(let i=0;i<10;i++) f.update(p,{x,y,control:'manual'},50);
                assert.equal(p.score,index+1);
                assert.equal(p.orbs,index+1);
            }
        }
        assert.deepEqual(f.messages.filter(m=>m.type==='orb_moved').map(m=>m.orb.id),route);
        assert.equal(p.lab1.orbs.length,96);
        assert.equal(p.lab1.history.length,1);
    }
});
test('opening race counts edge contact with a growing player and resets taken orbs on restart',()=>{
    const f=fixture('observe'),p=f.add();
    p.lab1.orbs[3].x=53;p.lab1.orbs[3].y=0;
    f.update(p,{score:9999});
    assert.equal(p.lab1.next,0);
    f.update(p,{x:1});
    assert.equal(p.lab1.next,1);
    p.lab1.orbs[1].x=59;p.lab1.orbs[1].y=0;
    f.update(p);
    assert.equal(p.lab1.next,2);
    f.restart(p);
    assert.equal(p.lab1.next,0);
    assert.deepEqual(p.lab1.orbs,tracks.checkpoints(0));
});
test('optional teacher exercise still requires checkpoint order independently of claimed position and score',()=>{
    const f=fixture('explore'),p=f.add(); const last=tracks.checkpoints(0)[3];
    for(let i=0;i<20;i++) f.update(p,{x:last.x,y:last.y,score:10000});
    assert.equal(p.lab1.next,0);assert.equal(p.lab1.completed,false);
});
test('personal state, restart and ghost never mutate or expose classmates',()=>{
    const f=fixture('speed'),p=f.add(),q=f.add('B2'),before=structuredClone(q.lab1);
    f.drive(p,4);f.restart(p);
    assert.deepEqual(q.lab1,before);const snap=f.lab.snapshot(p,{});
    assert.deepEqual(Object.keys(snap.players),['A1']);assert.equal(snap.lab1.orbs,undefined);
    assert.equal(snap.lab1.claimed,undefined);assert.equal(snap.lab1.lastEvent,undefined);
});
test('replays, stale attempts/rounds, extra fields and legacy mutations are rejected',()=>{
    const f=fixture('speed'),p=f.add();f.update(p,{x:10}); const x=p.x;
    for(const extra of [{seq:0},{round:-1},{attempt:-1},{victim:'B2'},{score:NaN},{type:'eat_orb'}])f.update(p,{x:1000,...extra});
    assert.equal(p.x,x);const attempt=p.lab1.attempt;f.restart(p);
    f.update(p,{attempt,x:300});assert.equal(p.x,0);
    f.lab.setStage('enforce');f.update(p,{round:f.lab.round-1,x:500});assert.equal(p.x,0);
});
test('invalid types, bounds, fake controls and forged progress cannot mutate state',()=>{
    const f=fixture('explore'),p=f.add();
    for(const extra of [{x:NaN},{x:Infinity},{x:[]},{x:'10'},{y:null},{score:1.5},{score:10001},{x:2000},{control:'admin'},{next:4}]) f.update(p,extra);
    assert.equal(p.x,0);assert.equal(p.score,0);assert.equal(p.lab1.next,0);
});
test('bursts cannot manufacture movement time; restart is limited to once per second',()=>{
    const f=fixture('enforce'),p=f.add();f.update(p,{x:1000});
    for(let i=0;i<100;i++) f.update(p,{x:1000},0);assert.equal(p.x,20);
    f.restart(p);const attempt=p.lab1.attempt;
    f.lab.handle(p,{type:'lab1_restart',round:f.lab.round,attempt,seq:p.lab1.seq+1});
    assert.equal(p.lab1.attempt,attempt);
});
test('admin freeze blocks changes; stage reset clears race and progress',()=>{
    const f=fixture('explore'),p=f.add();p.frozen=true;f.update(p,{score:9999});assert.equal(p.score,0);
    f.lab.setStage('enforce');assert.equal(p.frozen,false);assert.equal(p.lab1.next,0);assert.equal(p.score,0);
});
test('session restores race and sequence while overlapping tabs remain independent',()=>{
    const f=fixture('bot'),headers={};
    f.routes['GET /lab1/session']({headers:{}},{setHeader:(k,v)=>headers[k]=v,json(){}});
    const req={headers:{cookie:headers['Set-Cookie'].split(';')[0]}},p=f.add();
    assert.equal(f.lab.attach(p,req),true);assert.equal(f.lab.canAttach(req),true);for(let i=0;i<50;i++)loot(f,p);
    f.lab.detach(p);delete f.players.A1;const q=f.add('B2');f.lab.attach(q,req);
    assert.equal(q.lab1.field,true);assert.ok(q.score>0);assert.ok(q.lab1.seq>0);
    assert.deepEqual(q.lab1.orbs,p.lab1.orbs);assert.equal(q.lab1.autoPickups,p.lab1.autoPickups);assert.equal(q.frozen,false);
    for(let i=0;i<1200 && !q.frozen;i++)loot(f,q);
    assert.equal(q.lab1.autoPickups,30);
    f.lab.detach(q);delete f.players.B2;
    const back=f.add('C3');f.lab.attach(back,req);
    assert.ok(back.frozen && f.lab.snapshot(back).lab1.flagged);
    assert.equal(back.lab1.autoPickups,30);
    f.lab.setStage('bot');
    assert.equal(back.lab1.autoPickups,0);
    assert.equal(back.frozen,false);
});
test('snapshot rate and packet size bound outgoing traffic; histories and audit stay bounded',()=>{
    const f=fixture(),p=f.add();assert.equal(f.lab.shouldSnapshot(p),true);assert.equal(f.lab.shouldSnapshot(p),false);
    f.update(p);assert.equal(f.lab.shouldSnapshot(p),true);
    const bytes=Buffer.byteLength(JSON.stringify(f.lab.snapshot(p,{})));assert.ok(bytes<650,`snapshot ${bytes} bytes`);
    for(let i=0;i<500;i++)f.lab.handle(p,{type:'junk'});
    assert.equal(f.lab.summary().events.length,100);assert.throws(()=>f.lab.setStage('junk'));
    for(let i=0;i<12;i++){f.drive(p);f.restart(p);}assert.ok(p.lab1.history.length<=8);
});
test('GH follows the same speed and pickup radius on both tracks',()=>{
    for(let layout=0;layout<2;layout++) {
        assert.deepEqual(tracks.ghost(layout,0),{x:0,y:0});
        const end=tracks.checkpoints(layout).at(-1);
        const pos=tracks.ghost(layout,tracks.duration(layout)+100);
        assert.ok(Math.abs(Math.hypot(pos.x-end.x,pos.y-end.y)-tracks.pickupRadius(3))<0.001);
        const f=fixture(),p=f.add();p.lab1.layout=layout;p.lab1.orbs=tracks.checkpoints(layout);f.drive(p);
        assert.ok(Math.abs(p.lab1.finishMs-tracks.duration(layout))<500);
    }
});


test('ordinary race and stale score echoes cannot manufacture investigation evidence',()=>{
    const f=fixture('explore'),p=f.add();f.drive(p);
    assert.equal(p.lab1.completed,false);assert.equal(p.lab1.counts.scoreAccepted,undefined);
    f.update(p,{score:0});assert.equal(p.score,4);assert.equal(p.lab1.counts.scoreAccepted,undefined);
});


test('reload before old socket closes restores live state without sharing it or losing it on old close',()=>{
    const f=fixture('explore'),headers={};
    f.routes['GET /lab1/session']({headers:{}},{setHeader:(k,v)=>headers[k]=v,json(){}});
    const req={headers:{cookie:headers['Set-Cookie'].split(';')[0]}};
    const old=f.add('OLD');f.lab.attach(old,req);f.update(old,{score:500});
    const next=f.add('NEW');assert.equal(f.lab.attach(next,req),true);
    assert.equal(next.score,500);assert.notEqual(next.lab1,old.lab1);assert.notEqual(next.lab1.orbs,old.lab1.orbs);
    f.update(next,{score:900});assert.equal(old.score,500);
    f.lab.detach(old);delete f.players.OLD;assert.equal(next.labSession.connected,true);
    f.lab.detach(next);delete f.players.NEW;
    const restored=f.add('BACK');f.lab.attach(restored,req);assert.equal(restored.score,900);
    assert.equal(restored.frozen,false);
});

test('GH and player wait for one start and cannot bank countdown time',()=>{
    const f=fixture('observe'),p=f.add();
    const move=()=>f.lab.handle(p,{type:'lab1_update',round:f.lab.round,attempt:1,seq:8,x:90,y:0,score:0,control:'manual'});
    move();assert.equal(p.x,0);assert.equal(f.lab.snapshot(p).lab1.ready,true);
    f.begin(p);f.advance(2999);move();
    assert.equal(p.x,0);assert.equal(f.lab.snapshot(p).lab1.elapsed,-1);
    assert.deepEqual(tracks.ghost(0,-1),{x:0,y:0});
    f.advance(101);move();
    assert.equal(p.x,20);assert.equal(tracks.ghost(0,100).x,20);
    f.restart(p);assert.equal(p.x,0);assert.equal(f.lab.snapshot(p).lab1.elapsed,-3000);
});
