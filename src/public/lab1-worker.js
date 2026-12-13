"use strict";
// Served with a response CSP: no network requests, imports or nested workers.
(() => {
    const reply = self.postMessage.bind(self);
    let bot = null, edit = null, lesson = null;
    function movementStep(me, target, speed, dt) {
        const dx = target.x - me.x, dy = target.y - me.y;
        const length = Math.hypot(dx, dy);
        const fraction = length ? Math.min(1, speed * dt / length) : 0;
        return {dx:dx * fraction, dy:dy * fraction};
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
            const point = move({...origin},target,dt);
            if (point?.y === null) {
                error = 'Replace null on the y line. Use the x line as your example.';
            } else if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
                error = 'Return a position with numeric x and y.';
            } else if (distance(origin,point) > r.world.speed*dt + 0.01) {
                error = 'That step is too large. Add each change to your current position.';
            } else if (distance(point,target) >= closest && closest > 0) {
                error = 'Move one step closer to your target.';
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
                lesson = new Function('distance','overlay','stepToward', '"use strict";\n' + r.target + '\n' + r.movement +
                    '\nreturn {chooseTarget, move:' + (r.moving ? 'move' : 'null') + '};');
                reply({kind:'ready',id:r.id}); return;
            }
            if (r.kind === 'lesson') { runLesson(r); return; }
            if (r.kind === 'compile') {
                for (const code of [r.code, r.editCode]) if (typeof code !== 'string' || code.length > 8000) throw new Error('Each editor allows up to 8000 characters.');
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
        } catch (e) { reply({ kind: 'error', id: r.id, message: String(e.message || e).slice(0, 250) }); }
    };
})();
