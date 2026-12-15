// Optional levels for the workshop canvas. The editor accepts a small set of
// expressions and local variables. Only the game draws the returned values.
(function (root) {
    'use strict';
    const {compile, number} = root.WorkshopExpressions;
    const size = 160;
    const world = {width:4000,height:4000};
    const math = {round:n=>Math.round(n),abs:n=>Math.abs(n),sqrt:n=>number(Math.sqrt(n)),
        hypot:(a,b)=>Math.hypot(a,b),min:(a,b)=>Math.min(a,b),max:(a,b)=>Math.max(a,b),
        pow:(a,b)=>number(Math.pow(a,b)),sign:n=>Math.sign(n),floor:n=>Math.floor(n),ceil:n=>Math.ceil(n)};
    for (const [name,fn] of Object.entries(math)) math['Math.'+name]=fn;

    const rewards=root.EspRewards;
    const levels = [
        {title:'Who’s who?', stars:1, signature:'playerTag(player, me)',
            goal:'Hide your own tag. For everyone else, prefix their code with #. Example: B2 becomes #B2.',
            blanks:['  const self = ', ';\n  return self ? "" : ', ';'],
            hint:'Compare the two codes with ===. Use + to join a quoted prefix to the other code.'},
        {title:'Score advantage', stars:1, signature:'scoreTag(player, me)',
            goal:'Add their score and signed lead to their ID. If you have 4 points, show 7 (+3), 2 (-2), or 4 (0).',
            blanks:['  const gap = ', ';\n  const sign = ', ' ? "+" : "";\n  return player.score + " (" + sign + gap + ")";'],
            hint:'Subtract your score from theirs. Only a strictly positive gap needs an explicit plus.'},
        {title:'Distance', stars:2, signature:'range(player, me)',
            goal:'Calculate straight-line distance from both positions. Return whole pixels, rounded to the nearest pixel. The result appears halfway along the line.',
            starter:'// TODO: use both axes, including negative coordinates.\n// A horizontal gap of 3 and vertical gap of 4 give 5.\nreturn ___;',
            hint:'Subtract the coordinates on each axis. Use the Pythagorean theorem, then round the result.'},
        {title:'Who can eat whom?', stars:2, signature:'lineColor(player, me)',
            goal:'The higher score wins on contact. Return "green" if you can eat them, "red" if they can eat you, or "white" for a tie. Your color applies to both the line and the ID.',
            starter:'// TODO: compare both scores and handle all three outcomes.\nreturn ___;',
            hint:'Try two if blocks with a return in each. What should you return if both comparisons fail?'},
        {title:'Crown the leader', stars:2, signature:'isLeader(player, world)',
            goal:'Give a gold crown to everyone tied for the highest score. Return true or false.',
            starter:'const top = world.highScore;\n// TODO: compare this player’s score with top\nreturn ___;',
            hint:'Compare two numbers with ===. The current score is player.score.'},
        {title:'Who ate me?', stars:2, signature:'isLastKiller(player, me)',
            goal:'Make the ID of the last player who ate you bold. Return true only for that player. Before your first defeat or if they leave, me.lastKiller is null.',
            starter:'// TODO: handle a missing killer, then compare player codes.\nreturn ___;',
            hint:'Check for null before reading me.lastKiller.code. A player’s score can change after they eat you.'},
        {title:'Find your rival', stars:3, signature:'scoreGap(player, me)',
            goal:'Return the positive or zero difference between your scores. The smallest gap gets a purple diamond.',
            hint:'A difference of −5 and a difference of 5 both mean a gap of 5. Try abs(…).'},
        {title:'Cartographer', stars:3, signature:'mapPoint(player, world)',
            goal:'Place players on a 160 × 160 minimap. Return { x, y }. The arena centre (0, 0) maps to (80, 80).',
            hint:'Each axis runs from −2000 to 2000. Shift by half the world size, then scale to 160. Return { x: …, y: … }.'}
    ];
    function expose(env, name, obj) {
        env[name] = obj;
        for (const [field, value] of Object.entries(obj)) env[name+'.'+field] = value;
    }
    function scope(p,m,w) {
        const env=Object.create(null);
        expose(env,'player',p); expose(env,'me',m); expose(env,'world',w);
        if (m.lastKiller) expose(env,'me.lastKiller',m.lastKiller);
        // Optional access is one registered field, like the other sandbox values.
        env['me.lastKiller?.code']=m.lastKiller?.code ?? null;
        return env;
    }
    // Split only top-level commas, preserving calls such as min(a,b).
    function coordinates(source) {
        if (!source.startsWith('{') || !source.endsWith('}')) throw Error('Return a point with x and y.');
        const fields=Object.create(null);
        let depth=0, start=1;
        for (let i=1;i<source.length;i++) {
            if (source[i]==='(') depth++;
            if (source[i]===')') depth--;
            if (depth===0 && (source[i]===',' || source[i]==='}')) {
                const part=source.slice(start,i).trim();
                const match=/^([xy])(?:\s*:\s*(.+))?$/.exec(part);
                if (!match || fields[match[1]]) throw Error('Use { x: …, y: … } or { x, y }.');
                fields[match[1]]=compile(match[2]||match[1],math);
                start=i+1;
            }
        }
        if (!fields.x || !fields.y) throw Error('The map needs both x and y.');
        return env=>({x:number(fields.x(env)),y:number(fields.y(env))});
    }
    // Parse a small statement grammar. Branches contain only bounded assignments
    // and returns, and identifiers resolve in the current exercise's own scope.
    function statements(body, map) {
        const code=body.replace(/\/\/[^\n]*/g,'').trim();
        if (!code || code.includes('___')) throw Error('Finish the function before you run it.');
        const tokens=code.replace(/^[ \t]+/gm,'').match(/return\s*\{[^{}]*\}|if\s*\([^{};\n]*\)(?=\s*\{)|\belse\b|[{}]|[^{};\n]+/g)
            ?.map(t=>t.trim()).filter(Boolean)
            // "} else if (…) {" arrives as one piece: split off the else.
            .flatMap(t=>{ const m=/^else\b\s*(\S[\s\S]*)$/.exec(t); return m ? ['else', m[1]] : [t]; }) || [];
        if (tokens.length>64) throw Error('Use fewer than 64 statements and braces.');
        let index=0;
        // A braceless branch holds one statement on the same line: if (a) return "x";
        const INLINE_IF=/^if\s*\((.+)\)\s*((?:return\b|let\b|const\b|[A-Za-z]\w*\s*=(?!=))[\s\S]*)$/;
        function ifStep(cond, depth, inline) {
            if (depth>5) throw Error('Use at most five nested branches.');
            const test=compile(cond,math);
            const yes=inline!==undefined ? statement(inline, depth+1) : block(depth+1);
            let no;
            if (tokens[index]==='else') {
                index++;
                const next=tokens[index] || '';
                const braced=/^if\s*\((.+)\)$/.exec(next), inlineIf=INLINE_IF.exec(next);
                if (braced) { index++; no=ifStep(braced[1], depth+1); }          // else if (…) { … }
                else if (inlineIf) { index++; no=ifStep(inlineIf[1], depth+1, inlineIf[2]); }
                else if (next && next!=='{') { index++; no=statement(next, depth+1); }  // else return …;
                else no=block(depth+1);
            }
            return (env,vars)=>test(env)?yes(env,vars):no?.(env,vars);
        }
        function statement(line, depth) {
            const inlineIf=INLINE_IF.exec(line);
            if (inlineIf) return ifStep(inlineIf[1], depth, inlineIf[2]);
            const ret=/^return\s+([\s\S]+)$/.exec(line);
            if (ret) {
                const out=map ? coordinates(ret[1].replace(/\s+/g,' ')) : compile(ret[1],math);
                return env=>({value:out(env)});
            }
            if (/^(if|else)\b/.test(line)) throw Error('Put the code of each if/else in braces { … }, or keep one statement on the same line: if (a > b) return "green";');
            if (/^(for|while|function|var)\b/.test(line)) throw Error(line.match(/^\w+/)[0]+' isn’t supported here. Use let, const, if/else and return.');
            const set=/^(?:(let|const)\s+)?([A-Za-z]\w*)\s*=(?!=)\s*(.+)$/.exec(line);
            if (!set) throw Error('Use let, const, an if/else block, or return. Put each statement on its own line.');
            const [,kind,key,expr]=set;
            const read=compile(expr,math);
            return (env,vars)=>{
                if (kind) {
                    if (Object.hasOwn(env,key)) throw Error(key+' is already defined.');
                    if (vars.size>=8) throw Error('Use at most eight local variables.');
                    vars.set(key,kind);
                } else if (vars.get(key)!=='let') throw Error('Declare '+key+' with let before assigning it.');
                env[key]=read(env);
            };
        }
        function block(depth) {
            if (depth>5) throw Error('Use at most five nested branches.');
            if (depth && tokens[index++]!=='{') throw Error('Wrap each branch in braces.');
            const steps=[];
            while (index<tokens.length && tokens[index]!=='}') {
                const line=tokens[index++];
                const branch=/^if\s*\((.+)\)$/.exec(line);
                steps.push(branch ? ifStep(branch[1], depth) : statement(line, depth));
            }
            if (depth && tokens[index++]!=='}') throw Error('Missing closing brace.');
            return (env,vars)=>{
                for (const step of steps) {
                    const result=step(env,vars);
                    if (result) return result;
                }
            };
        }
        const run=block(0);
        if (index!==tokens.length) throw Error('Unexpected closing brace.');
        return (p,m,w)=>{
            const result=run(scope(p,m,w),new Map());
            if (!result) throw Error('Return a value on every path.');
            return result.value;
        };
    }
    function build(level,body) {
        if (level.blanks) {
            if (!Array.isArray(body) || body.length!==2 || !body.every(v=>typeof v==='string' && v.trim()))
                throw Error('Fill in both expressions.');
            const [a,b]=body.map(value=>compile(value,math));
            return (p,m,w)=>{
                const env=scope(p,m,w);
                if (level===levels[0]) return a(env)?'':b(env);
                env.gap=number(a(env));
                return p.score+' ('+(b(env)?'+':'')+env.gap+')';
            };
        }
        if (typeof body!=='string' || body.length>900) throw Error('Keep the function under 900 characters.');
        return statements(body,level===levels.at(-1));
    }
    function check(level,body) {
        const fn=build(level,body), index=levels.indexOf(level);
        fn.values=rewards.cases.map(([p,m,w])=>{
            let value;
            try { value=fn(p,m,w); }
            catch (err) {
                if (!m.lastKiller && err.message.includes('Unknown field me.lastKiller.code'))
                    throw Error('Nobody has eaten you yet. Check for null before reading me.lastKiller.code.');
                throw err;
            }
            const expected=rewards.expected[index](p,m,w);
            if (!rewards.matches(value,expected)) {
                const example=[
                    'player '+p.code+' and you '+m.code,
                    'their score '+p.score+' and yours '+m.score,
                    'player ('+p.x+', '+p.y+') and you ('+m.x+', '+m.y+')',
                    'their score '+p.score+' and yours '+m.score,
                    'score '+p.score+' and high score '+w.highScore,
                    'player '+p.code+' and last killer '+(m.lastKiller?.code ?? 'none'),
                    'their score '+p.score+' and yours '+m.score,
                    'player ('+p.x+', '+p.y+')'
                ][index];
                throw Error('For '+example+', expected '+JSON.stringify(expected)+' but got '+JSON.stringify(value)+'.');
            }
            return value;
        });
        return fn;
    }
    function create({el, overlay, play, discovery, resize}) {
        let round, env, me, others=[], orbs=[], archive, trail=[], lastKillerId=null;
        let open=false, found=false, query='player', lastPaint=0, replayStart=null;
        let current=0, drafts=[], solutions=[], effects=[], rows=[];
        let lastRequest=0, sentLevel=0;
        function syncLevel(confirmed) {
            if (!Number.isInteger(confirmed) || confirmed>=effects.length) return;
            const next=confirmed+1;
            if (sentLevel===next && Date.now()-lastRequest<1000) return;
            if (root.GameNet?.sendEspUpgrade?.(round,next,effects[confirmed].values)) {
                lastRequest=Date.now();
                sentLevel=next;
            }
        }
        function perks(n) {
            return 'Level '+n+' · '+rewards.speed(n).toFixed(1)+'× speed · '+rewards.points(n)+'× orb points';
        }
        function snapshot(players,myId) {
            if (!players[myId]) return;
            syncLevel(players[myId].espLevel);
            const copy=({x,y,score,code})=>({x,y,score,code});
            me=copy(players[myId]);
            const killer=lastKillerId && players[lastKillerId];
            me.lastKiller=killer ? {code:killer.code} : null;
            others=Object.entries(players).filter(([id])=>id!==myId && id!=='__ghost').map(([,p])=>copy(p));
            const arena={...world,playerCount:others.length+1,orbCount:orbs.length,
                highScore:Math.max(me.score,...others.map(p=>p.score))};
            env=scope(others[0]||me,me,arena);
            if (reference.open) {
                others.forEach((p,i)=>expose(env,'players['+i+']',p));
                orbs.forEach((o,i)=>expose(env,'orbs['+i+']',o));
            }
            expose(env,'history',{entries:archive?1:0,...(archive?{GH:'archived'}:{})});
            if (archive) expose(env,'history.GH',archive);
            updateRows();
        }
        function updateRows() {
            if (!me) { rows=[]; return; }
            rows=others.map(p=>{
                const [tag,score,range,tint,leader,boldId,gap,point]=effects.map(fn=>{
                    try { return fn(p,me,env.world); } catch { return undefined; }
                });
                const label=[tag,score].filter(v=>v!=null).join(' · ');
                const color=tint==='green'||tint==='red'?tint:'white';
                return {p,label,range,color,leader,boldId,gap,point};
            });
            const rival=rows.filter(r=>Number.isFinite(r.gap)).sort((a,b)=>a.gap-b.gap||a.p.code.localeCompare(b.p.code))[0];
            if (rival) rival.rival=true;
        }
        // Replays are drawn inside the panel, never in the multiplayer roster.
        function receive(record, path) {
            if (record) {
                archive = {...record, samples:path.length};
                trail = path;
            } else {
                const track = root.RaceCourse;
                if (!track) return;
                trail = Array.from({length:61},(_,i)=>{
                    const p=track.ghost(0,i*track.duration(0)/60);
                    return [p.x,p.y];
                });
                archive = {code:'GH',source:'Challenge 1 race route',samples:trail.length};
            }
            if (found) { discovery(); showSecret(); }
        }
        const secret = el('div',{class:'ghost-card'});
        const replay = el('canvas',{width:400,height:90,'aria-label':'Archived GH route'});
        const replayInfo = el('div',{class:'sub'});
        const replayButton = el('button',{onclick:()=>{ replayStart=Date.now(); }},'Replay route');
        secret.append(el('b',{},'👻  Ghost in the Machine'),replayInfo,replayButton,replay);
        function showSecret() {
            if (!archive) return;
            secret.style.display = '';
            replayInfo.textContent = archive.source+' · '+archive.samples+' samples · archived, outside the live match';
            if (!found) { found = true; discovery(); save(); }
        }
        function paintReplay(now) {
            if (!found || !trail.length || !open || replayStart===-1) return;
            const ctx = replay.getContext('2d');
            if (!ctx) return;
            const t = replayStart===null ? 1 : Math.min(1,(now-replayStart)/6000);
            const end = Math.floor(t*(trail.length-1));
            if (t===1) replayStart=-1;
            const xs=trail.map(p=>p[0]), ys=trail.map(p=>p[1]);
            const left=Math.min(...xs), top=Math.min(...ys);
            const w=Math.max(...xs)-left, h=Math.max(...ys)-top;
            const s=Math.min(380/Math.max(1,w),72/Math.max(1,h));
            ctx.clearRect(0,0,400,90);
            ctx.beginPath();
            let x, y;
            for (let i=0;i<=end;i++) {
                x=200+(trail[i][0]-left-w/2)*s; y=45+(trail[i][1]-top-h/2)*s;
                if (!i || Math.hypot(trail[i][0]-trail[i-1][0],trail[i][1]-trail[i-1][1])>400) ctx.moveTo(x,y);
                else ctx.lineTo(x,y);
            }
            ctx.strokeStyle='#c599ff'; ctx.lineWidth=1.5; ctx.stroke();
            ctx.fillStyle='#efe0ff'; ctx.fillRect(x-3,y-3,6,6);
        }

        const field = (name,placeholder='')=>el('input',{type:'text','aria-label':name,placeholder,
            spellcheck:'false',autocomplete:'off',maxlength:160});
        const button = (text,onclick)=>el('button',{onclick},text);
        const inspect = field('Inspect a field','Try player.score or me.x');
        const result = el('pre',{class:'watch'});
        const api = el('div',{class:'api'});
        function watch() {
            if (!env) return;
            try {
                if (!others.length && /^player\b/.test(query)) throw Error('Waiting for a classmate. Inspect me or world meanwhile.');
                const value = compile(query,math)(env);
                const type = value===null?'null':typeof value;
                const text = type==='object' ? Object.entries(value).map(([k,v])=> k+' = '+JSON.stringify(v)).join('   ') : JSON.stringify(value);
                result.textContent = type+'  ·  '+text;
                result.className='watch';
                if (query==='history.GH') showSecret();
            } catch (e) {
                result.textContent=e.message;
                result.className='watch err';
            }
        }
        function look(q) {
            inspect.value=query=q.trim();
            watch();
        }
        inspect.addEventListener('keydown',e=>{ if (e.key==='Enter') look(inspect.value); });
        for (const key of ['me','player','players[0]','orbs[0]','world','history']) {
            api.append(button(key,()=>look(key)));
        }
        const reference=el('details',{},el('summary',{},'API & live values'),
            el('pre',{},'player, me     x · y · score · code\nme.lastKiller  { code } or null\nworld          width · height · highScore'),
            api,el('div',{class:'console'},inspect,button('Inspect',()=>look(inspect.value))),result,secret);
        reference.addEventListener('toggle',()=>{ if (reference.open) watch(); });
        // The bonus editor runs a small, safe subset of JavaScript, not real JavaScript.
        const syntax=el('details',{},el('summary',{},'What you can write'),
            el('pre',{},'✓ const / let (up to 8)   if / else if / else   return\n'+
                '✓ + - * / % **   === !== < > <= >=   && || !   a ? b : c\n'+
                '✓ Math.round abs sqrt hypot min max pow sign floor ceil\n'+
                '   (Math. is optional: abs(x) works too)\n'+
                '✗ loops (for, while), var, arrays, `template` strings,\n'+
                '   .method() calls and your own functions'));
        const panel=el('div',{class:'esp-tools'});
        const message=el('div',{'aria-live':'polite'});
        const editor=el('textarea',{spellcheck:'false',maxlength:900,'aria-label':'Function body'});
        const blanks=[field('Expression 1','___'),field('Expression 2','___')];
        function readBody() { return levels[current].blanks ? blanks.map(b=>b.value) : editor.value; }
        const code=el('div',{class:'bonus-code'});
        const actions=el('div',{class:'bonus-actions'});
        const hint=el('div',{class:'hint'});
        const buttonGo=(name,onclick)=>el('button',{class:'go',onclick},name);
        function save() {
            try {sessionStorage.setItem('workshop.esp.levels',JSON.stringify({round,drafts,solutions,found}));} catch {}
        }
        function change(e) {
            drafts[current]=readBody();
            message.textContent='';
            save();
        }
        for (const blank of blanks) blank.addEventListener('input',change);
        editor.addEventListener('input',change);
        editor.addEventListener('keydown',e=>{
            if (e.key==='Tab') {
                e.preventDefault();
                editor.setRangeText('  ',editor.selectionStart,editor.selectionEnd,'end');
                change(e);
            }
            if ((e.ctrlKey||e.metaKey) && e.key==='Enter') { e.preventDefault(); run(); }
        });
        for (const blank of blanks) blank.addEventListener('keydown',e=>{ if (e.key==='Enter') run(); });
        function home() {
            open=false;
            reference.open=false;
            const total=effects.length;
            const more=el('button',{class:'more',onclick:()=>task(Math.min(total,levels.length-1))},
                total===levels.length?'Review challenges':'More challenge?');
            panel.replaceChildren(el('div',{class:'welcome'},
                el('div',{class:'seal'},'✓'),
                el('h2',{},total===levels.length?'All upgrades unlocked!':'Congrats! Your ESP is ready.'),
                el('p',{},'Play with your classmates. Hold Tab for the top 10.'),
                total ? el('div',{class:'level-count'},perks(total)) : '',
                el('div',{class:'choices'},buttonGo('Play with ESP',()=>play(true)),more),
                el('button',{class:'plain',onclick:()=>play(false)},'Play without ESP')));
            resize(true);
        }
        function task(index) {
            current=index; open=true;
            const level=levels[current];
            const title=el('div',{class:'level-title'},el('span',{},'★'.repeat(level.stars)),
                ' '+level.title,el('small',{},(index+1)+' / '+levels.length));
            hint.textContent=message.textContent='';
            reference.open=false;
            const head='function '+level.signature+' {';
            if (level.blanks) {
                blanks.forEach((blank,i)=>{ blank.value=drafts[index][i]; });
                const [a,b,c]=level.blanks;
                code.replaceChildren(head+'\n'+a,blanks[0],b,blanks[1],c+'\n}');
            } else {
                editor.value=drafts[index];
                code.replaceChildren(head,editor,'}');
            }
            panel.replaceChildren(el('div',{class:'level-nav'},button('‹ Back',()=>index?task(index-1):home()),
                button('Play',()=>{home();play(true);})),title,
                el('p',{},level.goal), code, actions,message,hint,syntax,reference);
            controls();
            if (effects[index]) success();
            else { message.className='sub'; message.textContent='Unlock '+perks(index+1); }
            resize(false);
        }
        function controls() {
            actions.replaceChildren(buttonGo('Run',run),
                button('Hint',()=>{hint.textContent=levels[current].hint; }));
            if (effects[current]) {
                actions.append(current===levels.length-1 ? buttonGo('Finish',home) :
                    buttonGo('Next challenge →',()=>task(current+1)));
            }
        }
        function success() {
            message.className='ok';
            message.textContent='✓ '+perks(effects.length)+(others.length?'':' · Waiting for a classmate');
        }
        function run() {
            const level=levels[current];
            const body=readBody();
            drafts[current]=body;
            try {
                const effect=check(level,body);
                effects[current]=effect;
                solutions[current]=body;
                updateRows();
                play(true,true);
                hint.textContent='';
                controls(); success();
            } catch (err) {
                message.className='err';
                message.textContent=err.message;
            }
            save();
        }
        function reset(id) {
            round=id;env=me=archive=lastKillerId=null;others=[];rows=[];trail=[];replayStart=null;
            found=false;open=false;effects=[];solutions=[];sentLevel=lastRequest=0;
            query=inspect.value='player'; result.textContent='';
            secret.style.display='none'; panel.style.display='none';
            drafts=levels.map(level=>level.blanks?['','']:level.starter||'');
            try {
                const saved=JSON.parse(sessionStorage.getItem('workshop.esp.levels'));
                if (!saved || saved.round!==round) return;
                found=saved.found===true;
                for (const [i,level] of levels.entries()) {
                    const draft=saved.drafts?.[i];
                    if (level.blanks && Array.isArray(draft) && draft.length===2)
                        drafts[i]=draft.map(value=>String(value).slice(0,160));
                    if (!level.blanks && typeof draft==='string') drafts[i]=draft.slice(0,900);
                    if (i===effects.length && saved.solutions?.[i]) {
                        effects.push(check(level,saved.solutions[i]));
                        solutions.push(saved.solutions[i]);
                    }
                }
            } catch { /* Invalid or obsolete drafts never run. */ }
        }
        function drawMap(ctx) {
            const left=14, top=overlay.cssH-size-60;
            ctx.save();
            ctx.translate(left,top);
            ctx.fillStyle='#11191dee'; ctx.fillRect(0,0,size,size);
            ctx.strokeStyle='#7fa494'; ctx.lineWidth=1; ctx.strokeRect(0,0,size,size);
            ctx.fillStyle='#ffffff25'; ctx.fillRect(80,0,1,size); ctx.fillRect(0,80,size,1);
            function dot(x,y,c,r) {
                if (x<0 || x>size || y<0 || y>size) return;
                ctx.fillStyle=c; ctx.beginPath(); ctx.arc(x,y,r,0,Math.PI*2); ctx.fill();
            }
            for (const row of rows) {
                if (row.point) dot(row.point.x,row.point.y,overlay.color(row.color),3);
            }
            // The local marker is a fixed reference for testing the student's coordinate mapping.
            dot((me.x/world.width+.5)*size,(me.y/world.height+.5)*size,'#ffffff',4);
            ctx.restore();
        }
        function refresh() {
            if (!open || !reference.open) return;
            const now=Date.now();
            if (now-lastPaint>250) { watch(); lastPaint=now; }
            paintReplay(now);
        }
        function draw() {
            for (const {p,color} of rows) overlay.lineTo(p.x,p.y,color);
            for (const {p,label,range,color,leader,rival,boldId} of rows) {
                if (!label) continue;
                const badges=[];
                if (leader) badges.push(['♛','yellow']);
                if (rival) badges.push(['◆','#d8afff']);
                overlay.lineLabels(p.x,p.y,label,range,color,badges,boldId===true);
            }
            if (me && effects.length===levels.length) drawMap(overlay.ctx);
            return rows.length;
        }
        return {
            panel,reset,snapshot,receive,draw,refresh,
            setLastKiller(id) { lastKillerId=id; },
            setOrbs(list) { orbs=list.map(({id,x,y,val})=>({id,x,y,val})); },
            moved({id,x,y,val}) { orbs[id]={id,x,y,val}; },
            show(on) {
                panel.style.display=on?'':'none';
                if (on) home();
                else { open=false; resize(false); }
            }
        };
    }
    root.createEspWorkshop=create;
})(window);
