/* Challenge 1. The game renders the player and orbs. Student functions run only in the worker. */
(() => {
    'use strict';
    const titles = ['Race GH', 'Read your position', 'Choose a target', 'Move to your target', 'Auto-loot'];
    const tasks = [
        'Start the race and steer with your mouse. Collect all four orbs in any order. You can finish behind GH.',
        'Move around and collect orbs. The log shows every update you send: the server lets you move at most maxStep = speed × time since the last update. Then steer up, toward the top of the screen. What happens to y?',
        'Each orb is an object with coordinates orb.x and orb.y. Find the nearest orb, draw a line to it in a colour you choose, and return the whole orb. Click Run to see your line.',
        'Part 3 picks the orb. Now move toward it without breaking the speed limit, maxStep, from the Part 2 log. Replace the two nulls marked ① and ②. Click Run, then compare "moved" with maxStep in the log.',
        'You made your bot! Have fun auto-looting. Watch what happens as it collects orbs.'
    ];
    const starters = [
`// Example: me is at (0, 0). One orb looks like this:
// { id: 7, x: 3, y: 4, val: 1 }
// orb.x is 3, orb.y is 4, distance(me, orb) is 5.
// overlay.lineTo(x, y, "green") draws from you to (x, y).
// New variable? Declare it once with const or let:
//   const d = 5;   never changes
//   let n = 0;     can change later
function chooseTarget(me, orbs) {
    let closestOrb = null;       // Orb object or null
    let bestDistance = Infinity; // Number

    for (const orb of orbs) {
        // Measure the distance to this orb.
        // If closer, save the distance and the orb.
    }

    // Draw a line using closestOrb.x and closestOrb.y.
    return closestOrb;
}`,
`// target: the orb you picked in Part 3.
// maxStep: the speed limit from the Part 2 log.
// It changes every update, so always use maxStep,
// never a fixed number.
//
// Example: you at (0, 0), orb at (30, 40), length = 50.
// If maxStep = 20, you go 20 / 50 = 0.4 of the way,
// so you land on (30 * 0.4, 40 * 0.4) = (12, 16).
//
// Math.min(a, b) gives the smaller of two numbers:
// Math.min(1, 0.4) is 0.4 and Math.min(1, 3) is 1.
function move(me, target, maxStep) {
    const dx = target.x - me.x;  // + means right
    const dy = target.y - me.y;  // + means down
    const length = distance(me, target);

    const fraction = null;  // ① TODO: how far? (max 1)

    return {
        x: me.x + dx * fraction,
        y: null  // ② TODO: like the x line, using dy
    };
}`
    ];
    const hints = [
        ['Compare distance(me, orb) with bestDistance. When you find a shorter distance, save that number in bestDistance and the orb object in closestOrb.', 'After the loop, check that closestOrb exists. Then call overlay.lineTo(closestOrb.x, closestOrb.y, "yellow").'],
        ['① You may move maxStep units and the orb is length units away, so you can go maxStep / length of the way.', '① Wrap it as Math.min(1, maxStep / length) so you never go past an orb that is closer than one step. ② The y line mirrors x: me.y + dy * fraction.']
    ];
    const extras = {
        speed:['Improve your time','Finish ahead of GH and compare the movement with the server result.'],
        explore:['Compare results','Compare the sent message with the server result and the checkpoint count.'],
        enforce:['Test the new rules','Repeat the experiment after the fix, then finish the track.']
    };
    const storageKey = 'lab1-functions-v1';
    // Both previous templates were saved even when only Part 3 was edited.
    const previousMoveBody = `// dt is the number of seconds since the last step.
function move(me, target, dt) {
    const step = Math.min(200 * dt, distance(me, target));
    const dx = target.x - me.x;
    const dy = target.y - me.y;

    // Scale the direction to the length of one step.
    // Replace the unchanged coordinates below.
    return { x: me.x, y: me.y };
}`;
    const previousMoveStarters = [
        '// chooseTarget from Part 3 supplies target.',
        '// target is the orb object you returned in Part 3.'
    ].map(comment=>comment+'\n'+previousMoveBody).concat(
        `// target: the orb you picked in Part 3.
// maxStep: the speed limit from the Part 2 log.
// It changes every update, so always use maxStep,
// never a fixed number.
//
// Example: you at (0, 0), orb at (30, 40), length = 50.
// If maxStep = 20, you go 20 / 50 = 0.4 of the way,
// so you land on (30 * 0.4, 40 * 0.4) = (12, 16).
//
// Math.min(a, b) gives the smaller of two numbers:
// Math.min(1, 0.4) is 0.4 and Math.min(1, 3) is 1.
function move(me, target, maxStep) {
    const dx = target.x - me.x;  // + means right
    const dy = target.y - me.y;  // + means down
    const length = distance(me, target);

    // Part of the way to go, at most 1 (all of it).
    const fraction = null;

    return {
        x: me.x + dx * fraction,
        y: null  // Same idea as x, using dy.
    };
}`,
        `// me is your position. target is the orb from Part 3.
// step.dx = how far to move left or right
// step.dy = how far to move up or down
//
// Example: start at (10, 20), move by (+3, -2).
// Your new position is (13, 18).
function move(me, target) {
    const step = stepToward(me, target);

    return {
        x: me.x + step.dx,
        y: null  // Replace null with your new y position.
    };
}`);
    const progressKey = 'lab1-field-progress-v1';
    let lab, course, playerId, me, orbs = [], lessonId, stage = 'off', round, attempt, seq = 0;
    let page = 0, unlocked = 0, flagged = false, running = false, worker, pending, timeout, request = 0;
    let lastTick = performance.now(), point, startPending = false, requestedAt, initialPickups;
    let returnPage = null;
    let useBot = false, useEdit = false, override = false, paths = [];
    let youMarker, win, toggle, banner, heading, task, progress, status, next, race, quiz, coding, editor, hint, controls, steps;
    let motionLog, logLines=[], lastLogAt=0, lessonWorld=null, finale, extra, editEditor, log, overlay, partStatus, code, freezeScreen, freezeResult;
    const pills = [];
    const el = (tag, attrs={}, ...children) => {
        const node = document.createElement(tag);
        for (const [k,v] of Object.entries(attrs)) {
            if (k.startsWith('on')) node.addEventListener(k.slice(2),v);
            else node.setAttribute(k,v);
        }
        for (const child of children) node.append(child instanceof Node ? child : document.createTextNode(String(child)));
        return node;
    };
    const button = (text,onclick,cls='') => el('button',{class:cls,onclick},text);
    function load(key) {
        try { return JSON.parse(sessionStorage.getItem(key)); } catch (_) { return null; }
    }
    function save(key,data) {
        try { sessionStorage.setItem(key,JSON.stringify(data)); } catch (_) {}
    }
    function saveCode() {
        // A null slot always opens the latest starter. Keep custom drafts verbatim.
        save(storageKey,code.map((source,i)=>source===starters[i] ? null : source));
    }
    function say(text,kind='sub') { status.textContent = text; status.className = kind; }
    function show(on) {
        win.hidden = flagged || !on;
        toggle.hidden = flagged || on || !lab;
        freezeScreen.hidden = !flagged;
    }
    function navigation() {
        pills.forEach((p,i)=>{
            p.disabled = i>unlocked || flagged;
            p.className = [i<unlocked ? 'done':'',i===page ? 'cur':'',i>unlocked ? 'locked':''].join(' ');
        });
        next.hidden = page>=unlocked || page>=4;
        next.textContent = 'Next step →';
        partStatus.textContent = page<5 ? 'Part ' + (page+1) + '/5' : 'Teacher exercise';
    }
    function complete(i) {
        if (unlocked!==i) return;
        unlocked++;
        save(progressKey,{round,lessonId,stage,unlocked});
        navigation();
    }
    function showPage(i) {
        if (i<0 || i>unlocked || (flagged && i!==4)) return;
        if (stage==='observe' && i>0 && (lab.rematch || startPending)) {
            returnPage = i;
            if (lab.rematch && !startPending) raceCommand('lab1_return');
            return;
        }
        stop();
        page = i;
        const optional = extras[stage];
        heading.textContent = optional ? optional[0] : (i+1) + '. ' + titles[i];
        task.textContent = optional ? optional[1] : tasks[i];
        steps.hidden = !!optional;
        quiz.hidden = i!==1;
        motionLog.hidden = i!==1 && i!==3;
        logLines=[]; motionLog.textContent='Move your mouse outside this panel to start the log.';
        race.hidden = (i!==0 && !optional) || (lab.field && stage!=='observe');
        coding.hidden = i!==2 && i!==3;
        finale.hidden = i!==4 || flagged;
        extra.hidden = !optional;
        if (!coding.hidden) editor.value = code[i-2];
        win.className = !coding.hidden || optional ? 'expanded' : '';
        hint.textContent = '';
        say('');
        navigation();
        if (flagged) {
            point=null;
            freezeResult.textContent = lab.autoPickups == null ? 'Player frozen' :
                'Player frozen after '+lab.autoPickups+' auto-looted orbs';
        } else if (page===4 && !me.frozen && !lab.completed) run();
    }
    function beginLesson() {
        const saved = load(progressKey);
        returnPage = null;
        unlocked = extras[stage] ? 5 : stage==='bot' ? 2 : lab.field || lab.rematch ? 1 : 0;
        if ((lab.field || lab.rematch) && saved?.round===round && saved.stage===stage && saved.lessonId===lessonId &&
            Number.isInteger(saved.unlocked) && saved.unlocked<=4) unlocked = Math.max(unlocked,saved.unlocked);
        if (lab.field && lab.completed) unlocked = 4;
        showPage(lab.rematch ? 0 : unlocked);
        show(true);
    }
    function receive(message) {
        if (message.type==='init') {
            playerId = message.playerId;
            orbs = (message.orbs || []).slice();
            return;
        }
        if (message.type==='orb_moved') {
            if (lab?.field) orbs[message.orb.id] = message.orb;
            return;
        }
        if (message.type==='lab1_course') { course = message; return; }
        if (message.type==='lab1_feedback') { say(message.message); return; }
        if (message.type!=='state') return;
        if (!message.lab1) {
            if (lab) stop();
            stage='off'; lab=null; flagged=false;
            banner.hidden = youMarker.hidden = win.hidden = toggle.hidden = freezeScreen.hidden = true;
            return;
        }
        const wasField = lab?.field;
        lab = message.lab1;
        me = message.players[playerId];
        if (!me) return;
        const changed = round!==lab.round || stage!==lab.stage || lessonId!==course?.lessonStartedAt;
        const newAttempt = attempt!==lab.attempt;
        const wasFlagged = flagged;
        flagged = !!lab.flagged;
        if (changed || newAttempt) {
            if (changed || !startPending) stop();
            stage=lab.stage; round=lab.round; attempt=lab.attempt; lessonId=course?.lessonStartedAt;
            seq=lab.nextSequence; startPending=false; point=null;
            if (changed) beginLesson();
        }
        seq = Math.max(seq,lab.nextSequence);
        if (startPending && (lab.elapsed<0 && returnPage===null || performance.now()-requestedAt>2000)) startPending=false;
        if (flagged!==wasFlagged && !changed) {
            unlocked=4; showPage(4); show(true);
            if (!flagged && !me.frozen) say('Your teacher resumed play.');
        }
        if (me.frozen && worker) stop();
        if (returnPage!==null && !startPending) {
            if (lab.rematch) raceCommand('lab1_return');
            else if (lab.field) {
                const destination = returnPage;
                returnPage = null;
                showPage(destination);
            }
        }
        if (stage==='observe' && lab.field && !wasField && page===0) {
            complete(0);
            say((lab.won ? 'You beat GH!' : 'Race finished!') + ' Race again or continue to Part 2.', 'ok');
        }
        if (page===3 && running && lab.botPickups>initialPickups) {
            stop(); complete(3); hint.textContent='';
            say('Your bot collected an orb! Click Next step to let it run.', 'ok');
        }
        const countdown = !lab.field && lab.elapsed<0;
        banner.hidden = me.frozen || !(countdown || lab.racing && lab.elapsed<650);
        banner.textContent = countdown ? String(Math.ceil(-lab.elapsed/1000)) : 'GO!';
        // GH starts on top of the student, so point out which ball is theirs.
        youMarker.hidden = me.frozen || lab.field || !(countdown || lab.ready || lab.racing && lab.elapsed<1500);
        race.disabled = !!(me.frozen || countdown || startPending);
        race.textContent = lab.field ? 'Race GH again' : countdown || startPending ? 'Starting…' : lab.ready ? 'Start race' : 'Restart race';
        if (flagged) return;
        if (me.frozen) progress.textContent = 'Paused by your teacher';
        else if (page===4 && lab.autoPickups!=null) progress.textContent = 'Orbs auto-looted: '+lab.autoPickups;
        else if (lab.field && page!==0) progress.textContent = 'x = ' + Math.round(me.x) + '   y = ' + Math.round(me.y) + '   ·   Orbs collected: ' + me.score;
        else progress.textContent = lab.next+'/4 orbs  ·  ' + (lab.ready ? 'Ready' : countdown ? 'Starting…' : (lab.elapsed/1000).toFixed(2)+' s') +
            (lab.finishMs!=null ? '  ·  GH: ' + (course.ghostMs/1000).toFixed(2)+' s' : '');
        if (extras[stage] && lab.finishMs!=null && !startPending) {
            stop();
            say(lab.completed ? 'Complete! You can keep practising.' : 'Track finished. Check the result and try again.');
        }
    }
    function startRace() {
        if (me.frozen || startPending || (lab.field && (stage!=='observe' || page!==0))) return;
        say('');
        raceCommand(lab.field ? 'lab1_rematch' : lab.ready ? 'lab1_start' : 'lab1_restart');
    }
    function raceCommand(type) {
        if (window.GameNet.sendWorkshopUpdate({type,round,attempt,seq:seq++})) {
            point=null; startPending=true; requestedAt=performance.now();
        }
    }
    function stop() {
        worker?.terminate(); worker=null;
        clearTimeout(timeout); pending=null; running=useBot=useEdit=false;
        paths=[]; overlay?.replaceChildren();
    }
    function fail(text) { stop(); say(text,'err'); }
    function post(data) {
        pending = ++request;
        timeout = setTimeout(()=>fail('Code timed out. Check your loop and try again.'), data.kind==='tick'||data.kind==='lesson'? 400 : 1800);
        worker.postMessage({...data,id:pending});
    }
    function run(bot=true,edit=false) {
        if (me.frozen || startPending || !course) return;
        stop();
        useBot=bot; useEdit=edit;
        initialPickups=lab.botPickups;
        const current = new Worker('/lab1-worker.js');
        worker=current;
        current.onerror=()=>{ if (worker===current) fail('Could not run your code. Check the syntax.'); };
        current.onmessage=({data:r})=>{
            if (worker!==current || r.id!==pending) return;
            pending=null; clearTimeout(timeout);
            if (r.kind==='error') { fail(String(r.message).slice(0,240)); return; }
            if (r.kind==='ready') {
                running=true;
                say(page===4 ? 'Auto-looting…' : 'Running…','ok');
                if (extras[stage] && (lab.ready || lab.finishMs!=null)) startRace();
                return;
            }
            if (me.frozen) return;
            if (r.kind==='lesson' && lab.field) {
                draw(r.lines);
                if (r.error) { say(r.error,'err'); return; }
                if (page===2) {
                    complete(2); hint.textContent='';
                    say('Your line points to the closest orb. Click Next step to add movement.','ok');
                } else if (page===3 || page===4) {
                    say(page===3 ? 'Moving to your target…' : 'Auto-looting…','ok');
                    if (lessonWorld) logStep(lessonWorld.dt,lessonWorld.me,r.position);
                    transmit(r.position,page===4 ? 'auto' : 'bot');
                }
            } else if (r.kind==='result' && !lab.field && lab.racing && !override) {
                transmit(r.msg,useBot ? 'bot':'manual');
            }
        };
        if (lab.field) {
            post({kind:'buildLesson',target:code[0],movement:page===2?'':code[1],moving:page!==2});
        } else {
            // Optional teacher exercises use the original fixed checkpoint course.
            const controller=code[1]+'\nconst {distance, stepToward}=world; const target=world.orbs[world.next];\n'+
                'return target ? {...msg,...move(world.me,target,world.dt)} : msg;';
            post({kind:'compile',code:controller,editCode:code[2],botEnabled:bot,editEnabled:edit});
        }
    }
    function localPlayer() {
        const pos=window.GameNet.workshopPosition?.();
        return pos ? {...me,...pos} : me;
    }
    function draw(lines) {
        // Thin, non-interactive lines over Godot. No duplicate game or player.
        if (!Array.isArray(lines)) return;
        const rect=document.getElementById('canvas').getBoundingClientRect();
        const origin=localPlayer();
        const scale=Math.min(rect.width/1152,rect.height/648)/(1+0.4*Math.sqrt(origin.score/25));
        while (paths.length>lines.length) paths.pop().remove();
        lines.slice(0,orbs.length).forEach(({x,y,color},i)=>{
            if (!paths[i]) {
                paths[i]=el('div');
                overlay.append(paths[i]);
            }
            const dx=x-origin.x,dy=y-origin.y;
            Object.assign(paths[i].style,{
                left:rect.left+rect.width/2+'px', top:rect.top+rect.height/2+'px',
                width:Math.hypot(dx,dy)*scale+'px', transform:'rotate('+Math.atan2(dy,dx)+'rad)',
                backgroundColor:color==='green'?'#4cff7a':color
            });
        });
    }
    function manual(dt,origin) {
        const msg={x:origin.x,y:origin.y,score:origin.score};
        if (!point || win.matches(':hover')) return msg;
        const rect=document.getElementById('canvas').getBoundingClientRect();
        const x=point.x-rect.left-rect.width/2,y=point.y-rect.top-rect.height/2;
        const length=Math.hypot(x,y);
        if (length>12) {
            const step=window.RaceCourse.normalSpeed*dt/length;
            msg.x=Math.min(1900,Math.max(-1900,msg.x+x*step));
            msg.y=Math.min(1900,Math.max(-1900,msg.y+y*step));
        }
        return msg;
    }
    function transmit(msg,control) {
        const {x,y,score}=msg;
        if (![x,y,score].every(Number.isFinite)) return;
        window.GameNet.sendWorkshopUpdate({type:'lab1_update',round,attempt,seq:seq++,x,y,score,control});
        if (extras[stage]) log.textContent='Sent '+JSON.stringify(msg)+'\nServer '+JSON.stringify(me)+'\nEvidence '+JSON.stringify(lab.evidence);
    }
    function tick() {
        const time=performance.now();
        if (extras[stage] && time-lastTick<90) return;
        const dt=Math.max(0.001,Math.min(0.15,(time-lastTick)/1000));
        lastTick=time;
        if (!lab || !me || me.frozen || startPending || !course || course.round!==round || course.attempt!==attempt ||
            !window.GameNet.isConnected() || document.hidden) return;
        if (!lab.racing && !lab.field) return;
        const origin=localPlayer();
        const msg=manual(dt,origin);
        if (lab.field) {
            if (page<3 || !running) {
                transmit(msg,'manual');
                logStep(dt,origin,msg);
            }
            if (running && !pending && page>=2 && orbs.length) {
                lessonWorld={dt,me:origin};
                post({kind:'lesson',world:{me:origin,orbs,dt,speed:window.RaceCourse.normalSpeed}});
            }
        } else if (running && !override) {
            if (!pending) post({kind:'tick',msg,world:{me,dt,next:lab.next,orbs:course.checkpoints,speed:window.RaceCourse.normalSpeed}});
        } else transmit(msg,'manual');
    }
    // A few readable lines per second, so students can watch maxStep change.
    function logStep(dt,from,to) {
        const now=performance.now();
        if (now-lastLogAt<350 || motionLog.hidden) return;
        lastLogAt=now;
        const speed=window.RaceCourse.normalSpeed, maxStep=speed*dt, moved=Math.hypot(to.x-from.x,to.y-from.y);
        logLines.push('+'+dt.toFixed(3)+' s  maxStep = '+speed+' × '+dt.toFixed(3)+' = '+maxStep.toFixed(1).padStart(4)+
            '   moved '+moved.toFixed(1).padStart(4)+(moved>maxStep+0.01 ? '  ✗ too far' : moved<0.05 && win.matches(':hover') ? '  (mouse on panel)' : ''));
        while (logLines.length>(page===3 ? 3 : 5)) logLines.shift();
        motionLog.textContent='Update log (speed '+speed+' units per second)\n'+logLines.join('\n');
    }
    function codeInput(label) {
        const field=el('textarea',{'aria-label':label, spellcheck:'false',wrap:'off'});
        field.addEventListener('keydown',e=>{
            if (e.key==='Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                if (field===editor) run(); else run(useBot,true);
                return;
            }
            if (e.key==='Tab') {
                e.preventDefault();
                field.setRangeText('  ',field.selectionStart,field.selectionEnd,'end');
                field.dispatchEvent(new Event('input'));
            }
        });
        field.addEventListener('input',()=>{
            stop();
            code[field===editor ? page-2 : 2]=field.value;
            saveCode();
            say('Saved. Click Run (or Ctrl+Enter) to try it.');
        });
        return field;
    }
    function buildUI() {
        const saved=load(storageKey);
        code=[...starters,'return msg;'].map((fallback,i)=>
            Array.isArray(saved) && typeof saved[i]==='string' ? saved[i] : fallback);
        if (previousMoveStarters.includes(code[1].replace(/\r\n/g,'\n'))) {
            code[1]=starters[1];
            saveCode();
        }
        banner=el('div',{id:'gh-banner',hidden:'',role:'status'});
        youMarker=el('div',{id:'you-marker',hidden:'','aria-hidden':'true'},'You');
        overlay=el('div',{id:'target-lines','aria-hidden':'true'});
        freezeResult=el('p');
        freezeScreen=el('section',{id:'bot-freeze',hidden:'',role:'alert'},
            el('div',{class:'freeze-message'},el('h1',{},'Bot detected!'),freezeResult),
            el('aside',{},
                el('header',{},'Server patch notes'),
                el('div',{class:'patch-body'},
                    el('p',{class:'patch-version'},'Patch 0.2.5'),
                    el('h2',{class:'patch-headline'},'Updated bot detection'),
                    el('ul',{},
                        el('li',{},'Improved detection of automated movement and looting patterns'),
                        el('li',{},'Accounts flagged for automated play are frozen pending review'),
                        el('li',{},'Fixed orbs occasionally respawning inside players'),
                        el('li',{},'Minor server performance improvements')),
                    el('p',{class:'patch-sim'},'Workshop simulation: triggered after 30 auto-looted orbs.'))));
        toggle=button('Challenge 1: Auto-loot (F3)',()=>show(true));
        toggle.id='authoritylab-btn'; toggle.hidden=true;
        steps=el('div',{class:'steps'});
        titles.forEach((title,i)=>{
            const b=button(i+1,()=>showPage(i));
            b.title=title; pills.push(b); steps.append(b);
        });
        partStatus=el('span',{class:'sub'});
        const hd=el('div',{class:'hd'},el('b',{},'Challenge 1'),steps,partStatus,button('–',()=>show(false)));
        heading=el('h3');
        task=el('p');
        progress=el('div',{class:'mono'});
        motionLog=el('pre',{class:'motion-log','aria-live':'off'});
        race=button('Start race',()=>{stop();startRace();},'go');
        quiz=el('div',{},
            el('span',{class:'sub'},'Moving up makes y: '),
            button('smaller',()=>{ complete(1); say('Correct. Screens count y from the top, so up is smaller and down is bigger. You will need this in Part 4.','ok'); }),
            button('bigger',()=>say('Steer up and watch the y number. Does it grow or shrink?','err')));
        status=el('div',{class:'sub',role:'status'});
        hint=el('div',{class:'tag'});
        editor=codeInput('Student function');
        controls=el('div',{},
            Object.assign(button('Run',()=>run(),'go'),{title:'Ctrl+Enter'}),
            button('Stop',()=>{ stop(); say('Stopped.'); }),
            button('Reset code',()=>{ stop(); editor.value=code[page-2]=starters[page-2]; saveCode(); say('Code reset.'); }),
            ...[0,1].map(n=>button('Hint '+(n+1),()=>{hint.textContent=hints[page-2][n];})));
        const syntax=el('details',{class:'syntax'},el('summary',{},'What you can use'),
            el('pre',{},'Full JavaScript: const/let, if/else, for/while, functions, Math…\n'+
                'distance(a, b)            straight-line distance\n'+
                'overlay.lineTo(x, y, c)   draw a line from you to (x, y)\n'+
                'Run: Ctrl+Enter · no internet · loops that never end time out'));
        coding=el('div',{class:'coding'},editor,controls,syntax);
        finale=el('div',{},button('Run bot',()=>run(),'go'),button('Stop',()=>{stop(); say('Mouse control restored.');}));
        editEditor=codeInput('Outgoing message edits'); editEditor.value=code[2];
        log=el('pre');
        extra=el('div',{},editEditor,el('div',{},
            button('Apply edits',()=>run(useBot,true),'go'),button('Disable edits',()=>run(useBot,false)),
            button('Run bot',()=>run(true,useEdit)),button('Stop',()=>stop()),
            button('Reset edits',()=>{stop(); editEditor.value=code[2]='return msg;';saveCode();})),log);
        next=button('Next step →',()=>showPage(page+1),'go next');
        const card=el('div',{class:'card'},heading,task,progress,motionLog,el('div',{},race),quiz,coding,finale,extra,status,hint,next);
        win=el('section',{id:'authoritylab',hidden:'','aria-label':'Challenge 1'},hd,el('div',{class:'bd'},card));
        document.body.append(banner,youMarker,overlay,toggle,win,freezeScreen);
        for (const event of ['pointermove','pointerdown','pointerup','wheel','keydown','keyup','keypress']) {
            win.addEventListener(event,e=>e.stopPropagation());
        }
        let drag;
        hd.addEventListener('pointerdown',e=>{
            if (e.target.closest('button')) return;
            const r=win.getBoundingClientRect();
            drag={x:e.clientX-r.left,y:e.clientY-r.top};
            hd.setPointerCapture(e.pointerId);e.preventDefault();
        });
        hd.addEventListener('pointermove',e=>{
            if (!drag) return;
            win.style.left=Math.max(0,Math.min(window.innerWidth-win.offsetWidth,e.clientX-drag.x))+'px';
            win.style.top=Math.max(0,Math.min(window.innerHeight-win.offsetHeight,e.clientY-drag.y))+'px';
            win.style.right='auto';
        });
        for (const event of ['pointerup','pointercancel','lostpointercapture']) hd.addEventListener(event,()=>{drag=null;});
        window.addEventListener('pointermove',e=>{if (!flagged) point={x:e.clientX,y:e.clientY};});
        window.addEventListener('keydown',e=>{
            if (e.key==='F3' && lab) {e.preventDefault(); show(win.hidden);}
            if (e.code==='Space' && !win.contains(e.target)) override=true;
        },true);
        window.addEventListener('keyup',e=>{if(e.code==='Space')override=false;},true);
        window.addEventListener('blur',()=>{ point=null; override=false; if (running) fail('Paused because you left the tab. Click '+(page===4?'Run bot':'Run')+' to resume.'); });
        window.GameNet.onMessage(receive);
        setInterval(tick,50);
    }
    if (document.readyState==='loading') document.addEventListener('DOMContentLoaded',buildUI);
    else buildUI();
})();
