"use strict";
// Served with a response CSP: no network requests, imports or nested workers.
(() => {
    const reply = self.postMessage.bind(self);
    let bot = null, edit = null, lesson = null, source = '';
    // Names students can use without declaring them.
    const API = ['distance', 'overlay', 'stepToward', 'Math', 'Infinity', 'me', 'orbs', 'target', 'maxStep', 'msg', 'world'];
    const MEMBERS = { overlay: ['lineTo'], Math: Object.getOwnPropertyNames(Math), world: ['me', 'orbs', 'next', 'dt', 'speed', 'distance', 'stepToward', 'moveTowards'] };
    function editDistance(a, b) {
        a = a.toLowerCase(); b = b.toLowerCase();
        let row = Array.from({length: b.length + 1}, (_, j) => j);
        for (let i = 1; i <= a.length; i++) {
            const next = [i];
            for (let j = 1; j <= b.length; j++) {
                next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
            }
            row = next;
        }
        return row[b.length];
    }
    // A small spellchecker: the closest known name, if it is close enough to be a typo.
    function suggest(word, candidates) {
        let best = null, bestScore = Infinity;
        for (const name of new Set(candidates)) {
            if (name === word) continue;
            const score = editDistance(word, name);
            if (score < bestScore) { best = name; bestScore = score; }
        }
        const allowed = word.length < 4 ? 0 : Math.max(1, Math.floor(word.length / 4));
        return best !== null && bestScore <= allowed ? best : null;
    }
    function declaredNames(code) {
        const names = [...code.matchAll(/\b(?:let|const|var|function)\s+([A-Za-z_$][\w$]*)/g)].map(m => m[1]);
        for (const m of code.matchAll(/function\s*[\w$]*\s*\(([^)]*)\)/g)) {
            names.push(...m[1].split(',').map(p => p.trim().replace(/=.*$/, '').trim()).filter(Boolean));
        }
        return names.concat(API);
    }
    // Turn raw JavaScript errors into hints a student can act on.
    function explain(error, code) {
        const message = String(error && error.message || error);
        let m = /^([A-Za-z_$][\w$]*) is not defined$/.exec(message);
        if (m) {
            const name = m[1], guess = suggest(name, declaredNames(code));
            if (guess) return `${name} is not defined. Did you mean ${guess}? Check the spelling: JavaScript treats every letter, and capitals, as different.`;
            return `${name} has not been declared. In JavaScript, write const ${name} = … (or let ${name} = … if it changes later) the first time you use a new variable.`;
        }
        if (/^Assignment to constant variable/.test(message)) {
            const changed = [...code.matchAll(/\bconst\s+([A-Za-z_$][\w$]*)\s*=/g)].map(c => c[1]).find(name =>
                (code.match(new RegExp('(^|[^.\\w$])' + name.replace(/\$/g, '\\$') + '\\s*([-+*/]?=(?!=)|\\+\\+|--)', 'g')) || []).length > 1);
            return `${changed || 'That variable'} is a const, so it cannot change after it is set. Put the value on the const line itself, or declare it with let if it must change.`;
        }
        m = /^([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*) is not a function$/.exec(message);
        if (m && MEMBERS[m[1]]) {
            const guess = suggest(m[2], MEMBERS[m[1]]);
            return `${m[1]}.${m[2]} does not exist.` + (guess ? ` Did you mean ${m[1]}.${guess}?` : '') + ' Check the spelling and capitals.';
        }
        m = /^([A-Za-z_$][\w$]*) is not a function$/.exec(message);
        if (m) {
            const guess = suggest(m[1], declaredNames(code));
            return `${m[1]} is not a function.` + (guess ? ` Did you mean ${guess}?` : '');
        }
        m = /^Cannot read properties of (null|undefined) \(reading '([^']*)'\)/.exec(message);
        if (m) {
            // A typo in a let line declares a second, look-alike variable instead of failing.
            const own = [...new Set(declaredNames(code))].filter(name => !API.includes(name));
            const pair = own.map(name => [name, suggest(name, own)]).find(([, guess]) => guess);
            return `You read .${m[2]} from something that is still ${m[1]}.` + (pair
                ? ` You have two look-alike variables, ${pair[0]} and ${pair[1]}. Did you mean to use one name?`
                : ' Check that your variable really received an orb, and that its name is spelled the same everywhere.');
        }
        if (error instanceof SyntaxError) return `Syntax error: ${message}. Check your brackets ( ), braces { } and quotes.`;
        return message;
    }
    function movementStep(me, target, speed, dt) {
        const dx = target.x - me.x, dy = target.y - me.y;
        const length = Math.hypot(dx, dy);
        const fraction = length ? Math.min(1, speed * dt / length) : 0;
        return {dx:dx * fraction, dy:dy * fraction};
    }
    // Fixed example cases, checked on every Run. A function that only works for the
    // current frame (e.g. always returning the first orb) fails here instead of
    // passing once the player happens to stand next to that orb.
    const at = p => '(' + p.x + ', ' + p.y + ')';
    const TARGET_CASES = [
        {me:{x:0,y:0}, orbs:[{id:11,x:80,y:0,val:1},{id:12,x:-30,y:40,val:1},{id:13,x:0,y:-90,val:1}]},
        {me:{x:100,y:100}, orbs:[{id:21,x:400,y:500,val:1},{id:22,x:160,y:180,val:1},{id:23,x:105,y:88,val:1}]},
        {me:{x:-50,y:20}, orbs:[{id:31,x:-60,y:25,val:1},{id:32,x:300,y:20,val:1}]}
    ];
    const MOVE_CASES = [
        {me:{x:0,y:0}, target:{x:30,y:40}, maxStep:10, expect:{x:6,y:8}, why:'Go maxStep / length of the way.'},
        {me:{x:0,y:0}, target:{x:3,y:4}, maxStep:10, expect:{x:3,y:4}, why:'The orb is closer than one step, so stop on it: use Math.min(1, maxStep / length).'}
    ];
    function testFunctions(moving) {
        const distance = (a,b) => Math.hypot(a.x-b.x,a.y-b.y);
        for (const c of TARGET_CASES) {
            const lines = [];
            const overlay = {lineTo(x,y) {
                if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('lineTo needs the chosen orb’s x and y. A distance is a number and has no coordinates.');
                lines.push({x,y});
            }};
            const {chooseTarget} = lesson(distance,overlay,(from,to)=>movementStep(from,to,10,1));
            const got = chooseTarget({...c.me,score:0}, c.orbs.map(o=>({...o})));
            if (typeof got === 'number') throw new Error('You returned a number. Return the orb object so Part 4 can read target.x and target.y.');
            const best = c.orbs.reduce((a,b)=>distance(c.me,a)<=distance(c.me,b)?a:b);
            if (!got || got.x !== best.x || got.y !== best.y) {
                throw new Error('Test failed: you are at ' + at(c.me) + ' and the orbs are at ' + c.orbs.map(at).join(', ') +
                    '. The closest is ' + at(best) + ', but your function returned ' + (got && Number.isFinite(got.x) ? at(got) : String(got)) +
                    '. Check how you update bestDistance and closestOrb.');
            }
            if (!lines.some(l=>l.x===best.x && l.y===best.y)) throw new Error('Test failed: draw a line to the orb you return.');
        }
        if (!moving) return;
        for (const c of MOVE_CASES) {
            const {move} = lesson(distance,{lineTo(){}},(from,to)=>movementStep(from,to,c.maxStep,1));
            const got = move({...c.me,score:0},{...c.target,id:1,val:1},c.maxStep);
            if (got?.y === null) throw new Error('Replace the nulls marked ① (fraction) and ② (the y line). Use the x line as your example for y.');
            if (Array.isArray(got)) throw new Error('Return an object like { x: …, y: … }, not an array.');
            if (!got || !Number.isFinite(got.x) || !Number.isFinite(got.y)) throw new Error('Return a position with numeric x and y.');
            if (distance(got,c.expect) > 0.01) {
                const show = q => '(' + Math.round(q.x*100)/100 + ', ' + Math.round(q.y*100)/100 + ')';
                throw new Error('Test failed: from ' + at(c.me) + ' toward ' + at(c.target) + ' with maxStep ' + c.maxStep +
                    ', you should land on ' + at(c.expect) + ', but your move returned ' + show(got) + '. ' + c.why);
            }
        }
    }
    function runLesson(r) {
        const {me, orbs, dt} = r.world;
        const distance = (a,b) => Math.hypot(a.x-b.x,a.y-b.y);
        const lines = [];
        const overlay = {lineTo(x,y,color='green') {
            if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('lineTo needs the chosen orb’s x and y. A distance is a number and has no coordinates.');
            if (lines.length < orbs.length) lines.push({x,y,color:String(color).slice(0,32)});
        }};
        const closest = Math.min(...orbs.map(o=>distance(me,o)));
        const origin = {...me};
        const {chooseTarget,move} = lesson(distance,overlay,(from,to)=>movementStep(from,to,r.world.speed,dt));
        const target = chooseTarget(me,orbs);
        if (typeof target === 'number') throw new Error('You returned a number. Return the orb object so Part 4 can read target.x and target.y.');
        const matched = target && orbs.some(o=>o.x===target.x && o.y===target.y)
            && Math.abs(distance(origin,target)-closest)<0.001;
        const drawn = matched && lines.some(l=>l.x===target.x && l.y===target.y);
        let error = !matched ? 'Return the closest orb. Compare its distance with your best so far.'
            : !drawn ? 'Draw a line to the orb you return.' : '';
        let position = origin;
        if (!error && move) {
            const maxStep = r.world.speed*dt;
            const point = move({...origin},target,maxStep);
            if (point?.y === null) {
                error = 'Replace the nulls marked ① (fraction) and ② (the y line). Use the x line as your example for y.';
            } else if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
                error = 'Return a position with numeric x and y.';
            } else if (distance(origin,point) > maxStep + 0.01) {
                error = 'That step is longer than maxStep, so the server would reject it. Keep fraction at maxStep / length or smaller.';
            } else if (distance(origin,point) < 1e-9 && closest > 0) {
                error = 'You did not move. Set fraction to how much of the way you can go: maxStep / length.';
            } else if (distance(point,target) >= closest && closest > 0) {
                error = 'Move closer to your target. Check the signs of dx and dy, and use Math.min(1, ...) so you never go past the orb.';
            } else position = valid({x:point.x,y:point.y,score:origin.score});
        }
        reply({kind:'lesson', id:r.id, lines, position, error});
    }
    function valid(msg) {
        if (!msg || Object.keys(msg).length !== 3 || !['x', 'y', 'score'].every(k => typeof msg[k] === 'number' && Number.isFinite(msg[k])))
            throw new Error('Return an object with only numeric x, y and score.');
        if (!Number.isInteger(msg.score) || msg.score < 0 || msg.score > 10000 || Math.abs(msg.x) > 1900 || Math.abs(msg.y) > 1900)
            throw new Error('Keep x/y inside +/-1900 and score an integer from 0 to 10000.');
        return { x: msg.x, y: msg.y, score: msg.score };
    }
    self.onmessage = event => {
        const r = event.data;
        try {
            if (r.kind === 'buildLesson') {
                if (typeof r.target !== 'string' || typeof r.movement !== 'string' ||
                    r.target.length > 8000 || r.movement.length > 8000) throw new Error('Each function allows up to 8000 characters.');
                source = r.target + '\n' + r.movement;
                lesson = new Function('distance','overlay','stepToward', '"use strict";\n' + r.target + '\n' + r.movement +
                    '\nreturn {chooseTarget, move:' + (r.moving ? 'move' : 'null') + '};');
                testFunctions(r.moving);
                reply({kind:'ready',id:r.id}); return;
            }
            if (r.kind === 'lesson') { runLesson(r); return; }
            if (r.kind === 'compile') {
                for (const code of [r.code, r.editCode]) if (typeof code !== 'string' || code.length > 8000) throw new Error('Each editor allows up to 8000 characters.');
                source = r.code + '\n' + r.editCode;
                bot = r.botEnabled ? new Function('msg', 'world', '\"use strict\";\n' + r.code) : null;
                edit = r.editEnabled ? new Function('msg', 'world', '\"use strict\";\n' + r.editCode) : null;
                reply({ kind: 'ready', id: r.id }); return;
            }
            if (r.kind !== 'tick') return;
            const w = r.world;
            w.distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
            w.stepToward = (from,to) => movementStep(from,to,w.speed,w.dt);
            w.moveTowards = (msg, target, speed = w.speed) => {
                const step = movementStep(w.me,target,speed,w.dt);
                return { ...msg, x: w.me.x + step.dx, y: w.me.y + step.dy };
            };
            const before = valid(bot ? bot({ ...r.msg }, w) : r.msg);
            const after = valid(edit ? edit({ ...before }, w) : before);
            reply({ kind: 'result', id: r.id, before, msg: after });
        } catch (e) { reply({ kind: 'error', id: r.id, message: explain(e, source).slice(0, 250) }); }
    };
})();
