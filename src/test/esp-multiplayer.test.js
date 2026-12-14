'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const rewards = require('../public/esp-rewards');

test('orb multipliers carry half points between pickups for each player',()=>{
    for (let espLevel=0;espLevel<=rewards.expected.length;espLevel++) {
        const player={espLevel,espHalf:0};
        const gains=Array.from({length:4},()=>rewards.orbPoints(player,1));
        if (espLevel===1) assert.deepEqual(gains,[2,1,2,1]);
        assert.equal(gains.reduce((sum,n)=>sum+n,0),4+2*espLevel);
        assert.equal(player.espHalf,0);
    }
});

// Exercise the actual lab UI and canvas loop without booting Godot in Node.
function student(storage = new Map()) {
    const positions=[], nodes = [], progress = [], lines = [], labels = [], inks=[], bold=[], dots = [], discoveries=[];
    let receive, frame;
    const ctx = {
        setTransform() {}, clearRect() { positions.length = lines.length = labels.length = inks.length = bold.length = dots.length = 0; }, beginPath() {}, moveTo() {},
        save(){},restore(){},translate(){},fillRect(){},strokeRect(){},fill(){},
        fillText(text,x,y){
            labels.push(text); inks.push(this.fillStyle); positions.push([x,y]);
            if (this.font.startsWith('bold')) bold.push(text);
        },
        measureText(text){return {width:text.length*8};},arc(x,y){dots.push([x,y]);},
        lineTo(x, y) { lines.push([x, y, this.strokeStyle]); }, stroke() {}
    };
    class Element {
        constructor(tag) {
            this.tag = tag;
            this.attrs = {}; this.events = {}; this.children = [];
            this.style = {set cssText(css) {this.display = /display:\s*([^;]+)/.exec(css)?.[1] || ''; }};
            this.dataset = {}; this.value = '';
            this.classList = { toggle() {} };
            nodes.push(this);
        }
        setAttribute(k,v) { this.attrs[k] = v; }
        addEventListener(k,f) { (this.events[k] ||= []).push(f); }
        emit(k,e) { for (const fn of this.events[k] || []) fn(e); }
        append(...c) { this.children.push(...c); }
        appendChild(c) { this.append(c); }
        replaceChildren(...c) { this.children = c; }
        set textContent(s) { this.replaceChildren(s); }
        get textContent() { return this.children.map(c=>c instanceof Element ? c.textContent : c).join(''); }
        getContext() { return ctx; }
        getBoundingClientRect() { return {width:540,height:680}; }
        focus() {}
    }
    const byId = id => nodes.find(n=>n.attrs.id===id);
    const document = Object.assign(new Element('document'), {
        readyState:'complete', body:new Element('body'), head:new Element('head'),
        createElement:t=>new Element(t), createTextNode:t=>t, getElementById:byId
    });
    let confirmedLevel=0, currentRound;
    const GameNet = {onMessage:fn=>receive=fn, sendLabProgress:(n,round,d)=>d?discoveries.push(d):progress.push(n),
        sendEspUpgrade(round,level,values){
            assert.equal(round,currentRound);
            assert.equal(level,confirmedLevel+1);
            assert.ok(rewards.valid(level,values));
            confirmedLevel=level;
            return true;
        }};
    const window = Object.assign(new Element('window'), {
        RaceCourse:require('../public/race-course'),
        innerWidth:1152, innerHeight:648, GameNet, player:{x:0,y:0,score:4}
    });
    const sandbox=vm.createContext({
        globalThis:window,
        window, document, GameNet, Node:Element, requestAnimationFrame:fn=>frame=fn, setInterval() {},
        sessionStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)}
    });
    for (const script of ['workshop-expressions','esp-rewards','esp-workshop','cheatlab']) {
        vm.runInContext(fs.readFileSync(path.join(__dirname,'../public/'+script+'.js'),'utf8'),sandbox,{filename:script});
    }
    const button = label => nodes.findLast(n=>n.tag==='button' && n.textContent===label);
    const click = label => {
        const b=button(label);
        assert.ok(b && !b.disabled, 'enabled button '+label);
        b.emit('click');
    };
    function tab(event='keydown', editing=false) {
        let prevented = false;
        window.emit(event,{key:'Tab', target:{closest:()=>editing},
            preventDefault(){prevented=true;}, stopPropagation(){}});
        return prevented;
    }
    function state(match, others={}, round=1, score=4) {
        if (currentRound!==round) {currentRound=round;confirmedLevel=0;}
        const players = {a:{code:'A1',score,x:0,y:0,espLevel:confirmedLevel}, ...others};
        receive({type:'state',match,players,espRound:round,config:{cheatLab:match==='esp'},
            standings:Object.values(players).map(p=>({code:p.code,score:p.score,kills:0,deaths:0}))});
    }
    receive({type:'init',playerId:'a'});
    return {window, positions, nodes, progress, lines, labels, inks, bold, dots, discoveries, receive, byId, click, button, tab, state, draw:n=>{while(n--)frame();}};
}

test('Tab follows intro state, ignores editing and clears on release, blur and phase changes', () => {
    const s = student(), board = s.byId('rank-board');
    assert.equal(s.tab(),false);
    s.state('intro',{__ghost:{code:'GH',x:10,y:15,score:8}});
    assert.equal(s.tab('keydown',true),false);
    assert.equal(s.tab(),true);
    assert.equal(board.hidden,false);
    assert.match(board.textContent,/GH/);
    assert.match(board.textContent,/A1 \(you\)/);
    s.tab('keyup');
    assert.equal(board.hidden,true);
    s.tab(); s.window.emit('blur');
    assert.equal(board.hidden,true);
    s.tab(); s.state('esp');
    assert.equal(board.hidden,true);
    assert.equal(s.tab(),false);
});

test('only the dashboard command opens Play early, with no skip control in any game tab', () => {
    const admin=student(), regular=student();
    for (const s of [admin,regular]) {
        s.state('esp');
        assert.equal(s.byId('cheatlab').style.display,'');
        assert.ok(!s.nodes.some(n=>n.tag==='button' && /skip/i.test(n.textContent)));
    }
    regular.receive({type:'esp_debug_play',round:0});
    admin.window.emit('keydown',{key:'F2',preventDefault(){}});
    admin.receive({type:'esp_debug_play',round:1});
    assert.equal(admin.byId('cheatlab').style.display,'');
    assert.ok(admin.button('More challenge?'));
    assert.ok(admin.button('Play with ESP'));
    assert.equal(admin.tab(),true);
    assert.equal(regular.tab(),false);
    assert.deepEqual(regular.progress,[]);
    assert.deepEqual(admin.progress,[1,2,3]);
    regular.window.emit('keydown',{key:'F2',preventDefault(){}});
    regular.state('esp');
    assert.equal(regular.byId('cheatlab').style.display,'none');
    regular.state('esp',{},2);
    assert.equal(regular.byId('cheatlab').style.display,'');
    assert.deepEqual(regular.progress,[]);
    const early=student();
    early.receive({type:'esp_debug_play',round:2});
    early.state('esp',{},2);
    assert.deepEqual(early.progress,[1,2,3]);
});

test('four gated ESP answers lead to a live, human-only overlay and individual Tab access', () => {
    const storage = new Map();
    const s = student(storage), peer = student();
    s.state('esp'); peer.state('esp');
    s.click('① Attach to workshop-game'); s.click('② Run dumper'); s.click('Next step →');
    // Offsets are random per student: find OFF_SCORE the way a student would, by trying slots.
    const offsetInput=s.nodes.find(n=>n.attrs.placeholder==='0x__');
    const found=()=>s.byId('cheatlab').textContent.includes('✓ OFF_SCORE unlocked');
    for (let off=0x08; off<0x40 && !found(); off+=4) {
        offsetInput.value='0x'+off.toString(16);
        s.click('Check');
    }
    assert.ok(found());
    assert.deepEqual(s.progress,[1]);
    assert.equal(s.tab(),false);
    s.click('Next step →');
    assert.deepEqual(s.progress,[1,2]);
    const input=s.nodes.find(n=>n.attrs['aria-label']==='Fill in the blank');
    input.value='wrong'; s.click('Check answer');
    assert.equal(s.button('2 · Entry').disabled,true);
    for (const answer of ['OFF_ENTITY_LIST','8','OFF_SCORE','lineTo']) {
        assert.equal(s.tab('keydown',true),false);
        assert.equal(s.tab(),true);
        s.tab('keyup');
        input.value=answer;
        s.click('Check answer');
        s.click(answer==='lineTo' ? 'Try it live →' : 'Next step →');
    }
    s.click('Play with ESP');
    s.draw(95);
    assert.deepEqual(s.progress,[1,2]);
    assert.equal(s.lines.length,0);
    s.state('esp',{b:{code:'B2',x:20,y:10,score:1},c:{code:'C3',x:0,y:30,score:8}});
    s.draw(95);
    assert.deepEqual(s.progress,[1,2,3]);
    // At score 4 the camera zooms out by a factor of 1.16.
    assert.deepEqual(s.lines.map(([x,y,c])=>[Math.round(x),Math.round(y),c]),
        [[593,333,'#FFFFFF'],[576,350,'#FFFFFF']]);
    assert.equal(peer.tab(),false);
    const reload = student(storage);
    reload.state('esp',{b:{code:'B2',x:20,y:10,score:1}});
    assert.equal(reload.tab(),true);
    reload.draw(1);
    assert.equal(reload.lines.length,0);
    assert.ok(reload.button('Play with ESP'));
    assert.ok(reload.button('More challenge?'));
    assert.equal(s.tab(),true);
    assert.match(s.byId('rank-board').textContent,/B2/);
    s.click('2 · Entry');
    assert.equal(s.tab(),true);
    s.tab('keyup');
    assert.equal(s.byId('rank-board').hidden,true);
    s.draw(1);
    assert.equal(s.lines.length,0);
    s.click('5 · Play');
    s.state('esp',{},2);
    assert.equal(s.tab(),false);
});

test('optional levels stack on top of lines and preserve working upgrades across edits and reloads',()=>{
    const storage = new Map([['workshop.esp',JSON.stringify({round:1,part:4,unlocked:4,done:true})]]);
    const s=student(storage);
    const field = name=>s.nodes.find(n=>n.attrs['aria-label']===name);
    const peer={b:{code:'B2',x:-1000,y:500,score:7}};
    s.state('esp',peer);
    s.click('Play with ESP'); s.draw(1);
    assert.equal(s.lines.length,1); assert.equal(s.labels.length,0);
    s.click('Play without ESP'); s.draw(1);
    assert.equal(s.lines.length,0);
    s.click('More challenge?');
    const first=field('Expression 1'), second=field('Expression 2'), body=field('Function body');
    function run(control,code) {
        control.value=code;
        control.emit('input',{target:control});
        s.click('Run'); s.state('esp',peer); s.draw(1);
    }
    first.value='player.code === me.code';
    run(second,'player.code');
    assert.ok(!s.button('Next challenge →'));
    run(second,'"#" + player.code');
    assert.deepEqual(s.labels,['#B2']);
    assert.equal(s.lines.length,1);
    function checkColors(myScore,otherScore,expected) {
        s.state('esp',{b:{...peer.b,score:otherScore}},1,myScore);
        s.draw(1);
        assert.equal(s.lines[0][2],expected);
        assert.equal(s.inks.at(-1),expected);
    }
    checkColors(0,0,'#FFFFFF');
    checkColors(1,0,'#FFFFFF');
    checkColors(0,1,'#FFFFFF');
    s.click('Next challenge →');
    first.value='player.score - me.score';
    run(second,'gap > 0');
    assert.deepEqual(s.labels,['#B2 · 7 (+3)']);
    s.click('Next challenge →');
    assert.match(body.value,/TODO/);
    assert.ok(!body.value.includes('const dx'));
    run(body,'const dx=player.x-me.x; const dy=player.y-me.y; return Math.round(Math.hypot(dx, dy));');
    assert.deepEqual(s.labels,['1118 px','#B2 · 7 (+3)']);
    // Offscreen player at (-1000,500). Visible segment ends at (0,612).
    assert.deepEqual(s.positions[0],[260,473]);
    assert.ok(s.positions[1][0]<s.positions[0][0]);
    s.click('Next challenge →');
    run(body,'return me.score > player.score ? "green" : "red";');
    assert.match(s.byId('cheatlab').textContent,/expected "white" but got "red"/);
    checkColors(1,0,'#FFFFFF');
    run(body,'if (me.score > player.score) { return "green"; }\nif (me.score < player.score) { return "red"; }\nreturn "white";');
    checkColors(0,0,'#FFFFFF');
    checkColors(1,0,'#4CFF7A');
    checkColors(0,1,'#FF4040');
    assert.equal(s.inks[0],'#FFFFFF'); // Distance stays neutral.
    s.click('Next challenge →');
    run(body,`const top = world.highScore;
// TODO: compare this player’s score with top
let verdict = null
if (player.score === top) {
  verdict = true
} else {
  verdict = false
}
return verdict;`);
    assert.deepEqual(s.labels,['1118 px','♛','#B2 · 7 (+3)']);
    const lastKill=(killerId,round=1)=>s.receive({type:'esp_last_killer',round,killerId});
    lastKill('b');
    s.state('esp',peer); s.draw(1);
    assert.deepEqual(s.bold,[]);
    s.click('Next challenge →');
    assert.match(body.value,/TODO/);
    run(body,'return true;');
    assert.deepEqual(s.bold,[]);
    run(body,'return player.code === me.lastKiller.code;');
    assert.match(s.byId('cheatlab').textContent,/Check for null/);
    for (const answer of [
        'if (!me.lastKiller) { return false; }\nreturn player.code === me.lastKiller.code;',
        'return me.lastKiller !== null && me.lastKiller.code === player.code;',
        'return player.code === me.lastKiller?.code;'
    ]) {
        run(body,answer);
        assert.deepEqual(s.bold,['#B2']);
        assert.match(s.byId('cheatlab').textContent,/✓ Level 6/);
    }
    assert.deepEqual(s.labels,['1118 px','♛','#B2',' · 7 (+3)']);
    const both={...peer,c:{code:'C3',x:200,y:90,score:1}};
    lastKill('c'); lastKill('b',0);
    s.state('esp',both); s.draw(1);
    assert.deepEqual(s.bold,['#C3']);
    assert.equal(s.inks[s.labels.indexOf('#C3')],'#4CFF7A');
    s.state('esp',{...peer,newcomer:both.c}); s.draw(1);
    assert.deepEqual(s.bold,[],'reused codes do not inherit the marker');
    lastKill(null);
    s.state('esp',both); s.draw(1);
    assert.deepEqual(s.bold,[]);
    s.click('Next challenge →');
    assert.equal(body.value,'');
    run(body,'return Math.abs(player.score - me.score);');
    assert.deepEqual(s.labels,['1118 px','♛','◆','#B2 · 7 (+3)']);
    assert.deepEqual(s.inks,['#FFFFFF','#FFD740','#d8afff','#FF4040']);
    s.click('Next challenge →');
    assert.equal(body.value,'');
    run(body,'return {x: 80, y: 80};');
    assert.equal(s.dots.length,0);
    run(body,'const x = (player.x/world.width + 0.5)*160;\nconst y = (player.y/world.height + 0.5)*160;\nreturn {x,y};');
    assert.deepEqual(s.dots,[[40,100],[80,80]]);
    run(body,'return unknown();');
    assert.deepEqual(s.dots,[[40,100],[80,80]]);
    assert.match(s.byId('cheatlab-btn').textContent,/Lv 8 · 1\.8× speed · 5× orbs/);
    s.click('Finish');
    assert.ok(s.button('Review challenges'));
    const reload=student(storage);
    reload.state('esp',peer); reload.click('Play with ESP'); reload.draw(1);
    for(let i=0;i<9;i++) reload.state('esp',peer);
    assert.match(reload.byId('cheatlab-btn').textContent,/Lv 8/);
    assert.deepEqual(reload.labels,['1118 px','♛','◆','#B2 · 7 (+3)']);
    assert.equal(reload.inks.at(-1),'#FF4040');
    assert.deepEqual(reload.dots,[[40,100],[80,80]]);
    reload.state('esp',peer,2); reload.draw(1);
    assert.equal(reload.labels.length,0);
});

test('collapsed live reference still includes orb updates and the optional GH discovery',()=>{
    const s=student(new Map([['workshop.esp',JSON.stringify({round:1,part:4,unlocked:4,done:true})]]));
    const peer={b:{code:'B2',x:10,y:15,score:7}};
    s.receive({type:'init',playerId:'a',orbs:[{id:0,x:5,y:10,val:1}]});
    s.state('esp',peer);
    s.click('More challenge?');
    const ref=s.nodes.find(n=>n.tag==='details');
    assert.equal(ref.open,false);
    ref.open=true;
    s.receive({type:'orb_moved',orb:{id:0,x:99,y:10,val:1}});
    s.state('esp',peer);
    const inspect=s.nodes.find(n=>n.attrs['aria-label']==='Inspect a field');
    inspect.value='orbs[0].x + me.score';
    s.click('Inspect');
    const output=s.nodes.find(n=>n.className==='watch');
    assert.match(output.textContent,/number  ·  103/);
    s.receive({type:'lab_archive',round:1,record:{code:'GH',source:'Multiplayer intro',score:5},path:[[0,0],[4,2]]});
    s.click('history'); assert.match(output.textContent,/archived/);
    assert.equal(s.discoveries.length,0);
    inspect.value='history.GH';
    s.click('Inspect'); s.click('Replay route'); s.draw(2);
    assert.deepEqual(s.discoveries,['archive']);
});

test('both consoles accept bounded expressions, explicit fields and registered math only',()=>{
    const window={};
    vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../public/workshop-expressions.js'),'utf8'),{window});
    const {compile}=window.WorkshopExpressions;
    assert.equal(compile('hex(0x24 - me)',{hex:n=>n.toString(16)})({me:16}),'14');
    assert.equal(compile('2 + 3 * 4 == 14 ? "green" : "red"')({}),'green');
    for (const source of ['unknown()', 'player.x = 2', 'me.x; me.y', 'a +', '1 / 0', 'a'.repeat(161), '1+'.repeat(34)+'1']) {
        assert.throws(()=>compile(source)({}));
    }
});
