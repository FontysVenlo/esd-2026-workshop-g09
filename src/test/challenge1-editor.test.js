"use strict";
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
function runner() {
    const replies=[],self={postMessage:r=>replies.push(r)};
    vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../public/lab1-worker.js'),'utf8'),{self});
    return r=>{self.onmessage({data:structuredClone(r)});return JSON.parse(JSON.stringify(replies.at(-1)));};
}
const bot='const target=world.orbs.find(o=>o.id===world.next); return target ? world.moveTowards(msg,target) : msg;';
function tick(run) {return run({kind:'tick',id:2,msg:{x:0,y:0,score:0},world:{me:{x:0,y:0,score:0},next:2,orbs:[{id:0,x:10,y:0},{id:2,x:0,y:-200}],speed:200,dt:0.1}});}
test('controller selection uses required gate; independent edit runs after controller',()=>{
    const run=runner();assert.equal(run({kind:'compile',id:1,code:bot,editCode:'msg.score=9999; return msg;',botEnabled:true,editEnabled:true}).kind,'ready');
    const result=tick(run);assert.deepEqual(result.before,{x:0,y:-20,score:0});assert.deepEqual(result.msg,{x:0,y:-20,score:9999});
});
test('unfinished bot cannot prevent independent mouse message editing',()=>{
    const run=runner();run({kind:'compile',id:1,code:'this is unfinished ___',editCode:'msg.score=200; return msg;',botEnabled:false,editEnabled:true});
    assert.deepEqual(tick(run).msg,{x:0,y:0,score:200});
});
test('invalid transforms and exceptions give bounded feedback',()=>{
    for(const code of ['return {x:NaN,y:0,score:0};','return {...msg,victim:"B2"};','throw new Error("bad");']){
        const run=runner();run({kind:'compile',id:1,code:'return msg;',editCode:code,botEnabled:false,editEnabled:true});
        assert.equal(tick(run).kind,'error');
    }
});


test('Part 3 explains the difference between the orb object and the distance',()=>{
    const run=runner();
    const world={me:{x:0,y:0,score:0},orbs:[{id:7,x:3,y:4,val:1}]};
    function check(body) {
        const target='function chooseTarget(me, orbs) { let best=null; let bestD=Infinity; '+
            'for (const o of orbs) { const d0=distance(me,o); if (d0<bestD) { bestD=d0; best=o; } } const d = bestD; '+body+' }';
        const built=run({kind:'buildLesson',id:1,target,movement:'',moving:false});
        return built.kind==='error' ? built : run({kind:'lesson',id:2,world});
    }
    assert.match(check('return d;').message,/orb object.*target.x and target.y/);
    assert.match(check('overlay.lineTo(d.x, d.y); return best;').message,/distance is a number/);
    const result=check('overlay.lineTo(best.x,best.y); return best;');
    assert.equal(result.error,'');
    assert.deepEqual(result.lines,[{x:3,y:4,color:'green'}]);
});


test('runtime errors get friendly, spell-checked explanations',()=>{
    const world={me:{x:0,y:0,score:0},orbs:[{id:7,x:3,y:4,val:1}]};
    function error(body) {
        const run=runner();
        const target='function chooseTarget(me, orbs) { let closestOrb = null; '+body+' return closestOrb; }';
        const built=run({kind:'buildLesson',id:1,target,movement:'',moving:false});
        return built.kind==='error' ? built.message : run({kind:'lesson',id:2,world}).message;
    }
    assert.match(error('for (const orb of orbs) { d = distance(me, orb); }'),/d has not been declared.*const d =/);
    assert.match(error('for (const orb of orbs) { closetstOrb = orb; }'),/Did you mean closestOrb\?/);
    assert.match(error('closestOrb = orbs[0]; overlay.lineto(closestOrb.x, closestOrb.y);'),/Did you mean overlay\.lineTo\?/);
    assert.match(error('let closetOrb = orbs[0]; overlay.lineTo(closestOrb.x, closestOrb.y);'),/look-alike variables, closestOrb and closetOrb/);
    assert.match(error('const n = 1; n = 2;'),/n is a const/);
    assert.match(error('overlay.lineTo(1, 2;'),/^Syntax error/);
});

const targetSource = `function chooseTarget(me,orbs) {
    const target=orbs.reduce((a,b)=>distance(me,a)<distance(me,b)?a:b);
    overlay.lineTo(target.x,target.y,"yellow");
    return target;
}`;
const moveSource = `function move(me,target,maxStep) {
    const factor=Math.min(1,maxStep/(distance(me,target)||1));
    return {x:me.x+(target.x-me.x)*factor,y:me.y+(target.y-me.y)*factor};
}`;
test('Run tests the functions on fixed cases, so returning the first orb never passes',()=>{
    const run=runner();
    const firstOrb='function chooseTarget(me, orbs) { overlay.lineTo(orbs[0].x, orbs[0].y); return orbs[0]; }';
    const built=run({kind:'buildLesson',id:1,target:firstOrb,movement:'',moving:false});
    assert.equal(built.kind,'error');
    assert.match(built.message,/^Test failed: .*closest is \(-30, 40\)/);
    const noMin=`function move(me, target, maxStep) { const length = distance(me, target);
        return {x: me.x + (target.x - me.x) * maxStep / length, y: me.y + (target.y - me.y) * maxStep / length}; }`;
    const moved=run({kind:'buildLesson',id:2,target:targetSource,movement:noMin,moving:true});
    assert.equal(moved.kind,'error');
    assert.match(moved.message,/Math\.min/);
    assert.equal(run({kind:'buildLesson',id:3,target:targetSource,movement:moveSource,moving:true}).kind,'ready');
});

const flush = ()=>new Promise(resolve=>setImmediate(resolve));

function student(store = new Map(), delayed=false) {
    const nodes=[],sent=[],rendered=[],events={},queue=[];
    let receive,tick,time=10000,frame,interval;
    class Element {
        constructor(tag) {
            this.tag=tag;this.children=[];this.events={};this.attrs={};this.hidden=false;
            this.value='';this.style={};nodes.push(this);
        }
        setAttribute(k,v) {this.attrs[k]=v;if(k==='hidden')this.hidden=true;}
        addEventListener(k,fn) {this.events[k]=fn;}
        append(...c) {for(const child of c) {this.children.push(child);if(child instanceof Element)child.parentNode=this;}}
        remove(){this.parentNode.children.splice(this.parentNode.children.indexOf(this),1);}
        replaceChildren(...c){this.children=[];this.append(...c);}
        matches(){return false;}
        getBoundingClientRect(){return {width:1152,height:648,left:0,top:0};}
    }
    class Worker {
        constructor() {this.run=runner();}
        postMessage(message){queueMicrotask(()=>this.onmessage({data:this.run(message)}));}
        terminate(){}
    }
    const canvas=new Element('canvas');
    const document={readyState:'complete',body:new Element('body'),getElementById:()=>canvas,
        createElement:t=>new Element(t),createTextNode:t=>t};
    const p={id:'A',code:'A'};
    const lab=require('../authority-lab')({app:{get(){},post(){}},getPlayers:()=>({A:p}),
        now:()=>time, send:(id,msg)=>receive(structuredClone(msg))});
    const net={onMessage:fn=>receive=fn,isConnected:()=>true,sendWorkshopUpdate(msg){
        sent.push(msg); lab.handle(p,msg);return true;
    }};
    const window={addEventListener(k,fn){events[k]=fn;},GameNet:net,RaceCourse:require('../public/race-course')};
    if (delayed) {
        window.location={protocol:'http:',host:'localhost'};
        class Socket {
            static OPEN=1;
            constructor(){ this.readyState=1; receive=msg=>this.onmessage({data:JSON.stringify(msg)}); }
            send(text){ const msg=JSON.parse(text); sent.push(msg); lab.handle(p,msg); }
        }
        vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../public/game-net.js'),'utf8'),{
            window,WebSocket:Socket,fetch:async()=>({ok:true}),performance:{now:()=>time},
            requestAnimationFrame:fn=>{frame=fn;},console,setTimeout
        });
        window.GameNet.start(text=>rendered.push(JSON.parse(text)));
    }
    vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../public/authoritylab.js'),'utf8'),{
        window,document,Node:Element,Worker,performance:{now:()=>time},setInterval(fn,ms){tick=fn;interval=ms;},setTimeout(){},clearTimeout(){},
        sessionStorage:{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v)}
    });
    const button=label=>nodes.find(n=>n.tag==='button' && (n.textContent===label || n.children.includes(label)));
    const panel=n=>button(String(n));
    const click=label=>button(label).events.click();
    const editor=nodes.find(n=>n.attrs['aria-label']==='Student function');
    const write=source=>{editor.value=source;editor.events.input();};
    const lines=nodes.find(n=>n.attrs.id==='target-lines');
    const snapshot=()=>receive(lab.snapshot(p));
    function stage(name){lab.setStage(name);snapshot();}
    async function advance(count=1) {
        while(count-->0){time+=100; tick();await flush();snapshot();}
    }
    async function lagged(count) {
        while(count-->0) {
            time+=interval;
            while(queue[0]?.due<=time) receive(queue.shift().state);
            tick(); await flush();
            if(lab.shouldSnapshot(p)) queue.push({due:time+150,state:lab.snapshot(p)});
            frame(time+interval/2);
        }
    }
    return {stage,click,editor,write,lines,panel,nodes,sent,p,advance,snapshot,lab,store,lagged,rendered,events};
}

test('150 ms delayed snapshots do not stall steering, rewind movement or delay a freeze',async()=>{
    const s=student(new Map(),true);
    await flush();
    s.stage('observe');s.click('Start race');
    await s.lagged(65);
    s.events.pointermove({clientX:900,clientY:324});
    const x=()=>s.rendered.at(-1).players.A.x;
    await s.lagged(1);
    assert.equal(x(),5,'visible halfway through the first step, before an echo');
    for(let i=1;i<12;i++){
        await s.lagged(1);
        assert.equal(x(),10*i+5);
    }
    assert.equal(s.p.x,120);
    s.events.pointermove({clientX:200,clientY:324});
    await s.lagged(1);
    assert.equal(x(),115,'turn without waiting for a round trip');
    s.p.frozen=true;
    await s.lagged(5);
    assert.equal(x(),s.p.x);
    assert.equal(s.rendered.at(-1).players.A.frozen,true);
});

test('field bot advances from its last step while acknowledgements are in flight',async()=>{
    const s=student(new Map(),true);
    await flush();
    s.stage('bot');
    s.write(targetSource);s.click('Run');await flush();await s.lagged(1);
    s.click('4');s.write(moveSource);s.click('Run');await flush();
    await s.lagged(3);
    const steps=s.sent.filter(msg=>msg.control==='bot');
    assert.equal(steps.length,3);
    steps.forEach((m,i)=>{
        const from=steps[i-1] || {x:0,y:0};
        assert.ok(Math.abs(Math.hypot(m.x-from.x,m.y-from.y)-10)<0.001);
    });
});

async function finishRace(s) {
    await s.advance(31);
    // Supply the mouse path through the four gates on the real server.
    for(let i=0;i<120 && !s.p.lab1.field;i++){
        const a=s.p.lab1,o=a.orbs[a.next];
        await s.advance();
        s.lab.handle(s.p,{type:'lab1_update',round:a.round,attempt:a.attempt,seq:a.seq+1,control:'manual',
            x:o.x,y:o.y,score:s.p.score});
        s.snapshot();
    }
    assert.ok(s.p.lab1.field);
    assert.equal(s.panel(2).disabled,false);
}

test('one race unlocks the x/y question and manual steering without requiring a rematch',async()=>{
    const s=student();
    s.stage('observe');
    assert.ok(s.panel(2).disabled);
    s.click('3');assert.ok(s.panel(3).disabled);
    s.click('Start race');
    await finishRace(s);
    s.click('2');s.click('bigger');assert.ok(s.panel(3).disabled);
    await s.advance();
    assert.equal(s.sent.at(-1).control,'manual');
    s.click('smaller');assert.equal(s.panel(3).disabled,false);
    s.click('3');
    assert.equal(s.sent.filter(m=>m.type!=='lab1_update').length,1);
    assert.ok(s.panel(4).disabled);
});

test('Race GH again keeps unlocked panels and can be exited directly to saved code',async()=>{
    const s=student();
    s.stage('observe');
    s.click('Start race');
    await finishRace(s);
    const replay=s.nodes.find(n=>n.tag==='button' && n.textContent==='Race GH again');
    assert.ok(replay && !replay.hidden && !replay.disabled);
    s.click('Race GH again');
    s.snapshot();
    assert.equal(s.p.lab1.field,false);
    assert.equal(s.panel(2).disabled,false);
    await finishRace(s);
    assert.equal(s.p.lab1.history.length,2);
    s.click('2');
    assert.ok(replay.hidden);
    s.click('smaller');s.click('3');s.write(targetSource);
    s.click('1');s.click('Race GH again');
    s.snapshot();
    assert.equal(s.panel(3).disabled,false);
    s.click('3');s.snapshot();
    assert.ok(s.p.lab1.field);
    assert.ok(replay.hidden);
    assert.equal(s.editor.value,targetSource);
    assert.equal(s.panel(4).disabled,true);
});

test('same editor runs both functions on the live field, then a server freeze ends auto-looting',async()=>{
    const s=student();
    s.stage('bot');
    assert.match(s.editor.value,/function chooseTarget/);
    s.write('function chooseTarget(me,orbs){return orbs[0];}');
    s.click('Run');await flush();await s.advance();
    assert.ok(s.panel(4).disabled);
    s.write(targetSource);s.click('Run');await flush();await s.advance();
    assert.equal(s.lines.children.length,1);
    assert.equal(s.lines.children[0].style.backgroundColor,'yellow');
    assert.equal(s.panel(4).disabled,false);
    assert.ok(s.sent.every(m=>m.control==='manual'));
    s.click('4');
    assert.match(s.editor.value,/function move/);
    s.click('Run');await flush();await s.advance();
    assert.ok(s.panel(5).disabled);
    assert.ok(s.nodes.some(n=>n.textContent?.includes('Replace null on the fraction and y lines')));
    const filled=s.editor.value.replace('const fraction = null','const fraction = Math.min(1, maxStep / length)').replace('y: null','y: me.y + dy * fraction');
    s.write(filled);
    s.click('3');assert.equal(s.editor.value,targetSource);
    s.click('4');assert.equal(s.editor.value,filled);
    s.click('Run');await flush();await s.advance(20);
    assert.equal(s.panel(5).disabled,false);
    assert.ok(s.p.lab1.botPickups>=1);
    const freeze=s.nodes.find(n=>n.attrs.id==='bot-freeze');
    const panel=s.nodes.find(n=>n.attrs.id==='authoritylab');
    assert.equal(freeze.hidden,true);
    s.click('5');await flush();
    for(let i=0;i<1200 && !s.p.frozen;i++)await s.advance();
    assert.equal(s.p.frozenReason,'bot');
    assert.equal(s.p.lab1.autoPickups,30);
    assert.equal(freeze.hidden,false);
    assert.equal(panel.hidden,true);
    assert.ok(s.nodes.some(n=>n.children.includes('Bot detected!')));
    assert.ok(s.nodes.some(n=>n.children.includes('Server patch notes')));
    assert.ok(s.nodes.some(n=>n.textContent?.includes('30 auto-looted orbs')));
    assert.equal(s.lines.children.length,0);
    assert.ok(s.nodes.some(n=>n.children.some(text=>typeof text==='string' && text.includes('ESP'))));
    const count=s.sent.length;await s.advance(3);assert.equal(s.sent.length,count);
    s.p.frozen=false;s.p.frozenReason=null;s.snapshot();
    assert.equal(freeze.hidden,true);
    assert.equal(panel.hidden,false);
    s.stage('off');assert.equal(s.p.frozen,false);
    assert.equal(freeze.hidden,true);
});

test('both untouched Part 4 starters upgrade after reload without overwriting student edits',async()=>{
    const key='lab1-functions-v1';
    const original=`// chooseTarget from Part 3 supplies target.
// dt is the number of seconds since the last step.
function move(me, target, dt) {
    const step = Math.min(200 * dt, distance(me, target));
    const dx = target.x - me.x;
    const dy = target.y - me.y;

    // Scale the direction to the length of one step.
    // Replace the unchanged coordinates below.
    return { x: me.x, y: me.y };
}`;
    const revised=original.replace('chooseTarget from Part 3 supplies target.', 'target is the orb object you returned in Part 3.');
    const a=student();
    a.stage('bot');a.write(targetSource);
    assert.equal(JSON.parse(a.store.get(key))[1],null);
    a.click('Run');await flush();await a.advance();
    for (const movement of [original,revised,original.replace(/\n/g,'\r\n')]) {
        a.store.set(key,JSON.stringify([targetSource,movement,'return {...msg};']));
        const b=student(a.store);
        b.stage('bot');
        assert.match(b.editor.value,/function move\(me, target, maxStep\)/);
        assert.match(b.editor.value,/y: null/);
        assert.deepEqual(JSON.parse(b.store.get(key)),[targetSource,null,'return {...msg};']);
        b.click('3');assert.equal(b.editor.value,targetSource);
    }
    const custom=original+'\n// My own draft';
    a.store.set(key,JSON.stringify([targetSource,custom,'return msg;']));
    const c=student(a.store);
    c.stage('bot');assert.equal(c.editor.value,custom);
    c.click('Reset code');
    assert.deepEqual(JSON.parse(a.store.get(key)),[targetSource,null,'return msg;']);
});

test('lesson progress and code survive refresh, while teacher resets restore the first part',async()=>{
    const a=student();
    a.stage('bot');a.write(targetSource);a.click('Run');await flush();await a.advance();
    const b=student(a.store);
    b.stage('bot');
    assert.match(b.editor.value,/function move/);
    b.write(moveSource);
    const c=student(b.store);
    c.stage('bot');
    assert.equal(c.editor.value,moveSource);
    b.click('3');assert.equal(b.editor.value,targetSource);
    b.stage('observe');assert.ok(b.panel(2).disabled);
    b.stage('bot');assert.ok(b.panel(4).disabled);
    assert.equal(b.editor.value,targetSource);
});

test('stepToward handles negative changes, nearby orbs and zero distance',()=>{
    const run=runner();
    const movement='function move(me,target){const step=stepToward(me,target);return {x:me.x+step.dx,y:me.y+step.dy};}';
    run({kind:'buildLesson',id:1,target:targetSource,movement,moving:true});
    const me={x:10,y:20,score:0};
    for (const [orb,expected] of [
        [{x:40,y:-20},{x:22,y:4}],
        [{x:13,y:18},{x:13,y:18}],
        [{x:10,y:20},{x:10,y:20}]
    ]) {
        const result=run({kind:'lesson',id:2,world:{me,orbs:[orb],dt:0.1,speed:200}});
        assert.equal(result.error,'');
        assert.deepEqual(result.position,{...expected,score:0});
    }
});

test('the teacher can still select a separate exercise and reset the independent editor',()=>{
    const s=student();
    s.stage('bot');s.write(targetSource);
    const edits=s.nodes.find(n=>n.attrs['aria-label']==='Outgoing message edits');
    s.stage('explore');edits.value='return {...msg};';edits.events.input();
    s.stage('enforce');assert.equal(edits.value,'return {...msg};');
    s.click('Reset edits');assert.equal(edits.value,'return msg;');
    s.stage('bot');assert.equal(s.editor.value,targetSource);
});
