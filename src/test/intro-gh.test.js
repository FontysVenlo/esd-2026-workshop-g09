'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {createGH,stepGH} = require('../intro-gh');
const course = require('../public/race-course');
const spawn = () => ({x:0,y:0});
test('GH grows at each gate on both race tracks',()=>{
    for (const layout of [0,1]) {
        const scores = new Set();
        for (let t=-3000;t<=course.duration(layout)+100;t+=10) scores.add(course.ghostScore(layout,t));
        assert.deepEqual([...scores],[0,1,2,3,4]);
    }
});
test('shared GH earns points, respawns its victim once and can lose to a bigger player',()=>{
    const g=createGH(spawn(),0);
    g.automated=true;
    const p={x:100,y:0,score:0,kills:0,deaths:0,lastEatenTime:0};
    let pickups=0, rewards=0;
    let respawns=0;
    const actions={respawn:()=>respawns++,collect:()=>pickups++,reward:()=>rewards++,spawn};
    stepGH(g,[p],[spawn()],1100,actions);
    assert.equal(pickups,1);
    assert.equal(g.score,1);
    const afterPickup = g.x;
    stepGH(g,[p],[],1150,actions);
    assert.equal(g.x,afterPickup+10);
    p.x=20;
    stepGH(g,[p],[],1200,actions);
    stepGH(g,[p],[],1250,actions);
    assert.equal(respawns,1);
    assert.ok(!p.frozen);
    assert.equal(g.kills,1);
    assert.equal(p.deaths,1);
    const bigger={...p,lastEatenTime:0,score:5,frozen:false};
    stepGH(g,[bigger],[],1300,actions);
    assert.equal(g.deaths,1);
    assert.equal(g.score,0);
    assert.equal(bigger.score,7);
    assert.equal(rewards,1);
});

test('warm-up targets food, auto targets players, both stop at five minutes',()=>{
    const g=createGH(spawn(),0);
    g.score=2;
    const run=now=>stepGH(g,[{x:200,y:0,score:1,lastEatenTime:0}],[{x:-200,y:0}],now,{});
    run(1100);
    assert.equal(g.x,-20);
    g.automated=true;
    run(1200);
    assert.equal(g.x,0);
    run(300000);
    assert.equal(g.x,0);
});

test('a late contact message cannot award a second kill',()=>{
    const {resolveContact} = require('../intro-gh');
    const g=createGH(spawn(),0);
    g.score=3;
    const p={...spawn(),lastEatenTime:0,score:1,deaths:0};
    const actions={respawn(){}};
    assert.equal(resolveContact(g,p,1200,actions),true);
    assert.equal(resolveContact(g,p,1250,actions),false);
    assert.equal(g.kills,1);
});

test('GH leads a crossing target without exceeding normal speed',()=>{
    const g=createGH(spawn(),0);
    g.score=8; g.automated=true;
    const p={x:300,y:0,score:2,lastEatenTime:0};
    stepGH(g,[p],[],1050,{});
    p.y=10;
    const start=g.x;
    stepGH(g,[p],[],1100,{});
    assert.ok(g.y>1,'turn toward the projected crossing point');
    assert.ok(Math.hypot(g.x-start,g.y)<=course.normalSpeed*0.05+1e-8);
});
test('GH avoids larger players and ignores frozen targets',()=>{
    const g=createGH(spawn(),0);
    g.score=5; g.automated=true;
    const players=[{x:155,y:0,score:20},{x:120,y:0,score:2,frozen:true}];
    stepGH(g,players,[{x:200,y:0}],1100,{});
    assert.ok(g.x<0);
});
test('GH prefers a nearby cluster over a single isolated orb',()=>{
    const g=createGH(spawn(),0);
    g.automated=true;
    stepGH(g,[{x:500,y:0,score:0}],[{x:-170,y:0},{x:185,y:0},{x:240,y:0}],1100,{});
    assert.ok(g.x>0);
});
