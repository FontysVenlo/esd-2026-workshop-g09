'use strict';
const { normalSpeed } = require('./public/race-course');
const scale = score => 1 + Math.sqrt(score / 25);
const distance = (a,b) => Math.hypot(a.x-b.x, a.y-b.y);

const INTRO_MS = 5 * 60 * 1000;
const rankPlayers = (a,b) => b.kills-a.kills || b.orbs-a.orbs || b.score-a.score;
function createGH(spawn, now) {
    return { ...spawn, id: '__ghost', code: 'GH', bot: true, score: 0, kills: 0,
        automated:false, endsAt:now + INTRO_MS, reconsiderAt:now, heading:null,
        deaths: 0, orbs: 0, joinedAt: now, lastTick: now, safeUntil: now + 1000 };
}

// A client and the server tick can observe the same contact. Respawn protection
// makes the second report a no-op, whichever arrives first.
function resolveContact(g,p,now,actions) {
    if (now < g.safeUntil || now - p.lastEatenTime < 1000 ||
        distance(g,p) > 26 * scale(g.score) + 32 * scale(p.score)) return false;
    if (p.score > g.score) {
        p.kills++;
        p.score = Math.min(10000, p.score + Math.max(1,g.score));
        actions.reward(p);
        g.deaths++;
        Object.assign(g, actions.spawn(), {score:0, safeUntil:now+1000});
        return true;
    }
    if (p.score < g.score) {
        g.kills++;
        g.score = Math.min(10000, g.score + Math.max(1,p.score));
        p.deaths++;
        p.score = 0;
        p.lastEatenTime = now;
        actions.respawn(p);
        return true;
    }
    return false;
}

// One shared controller per server tick. GH never opens a socket.
function stepGH(g, players, orbs, now, actions) {
    const dt = Math.min(0.1, Math.max(0, now - g.lastTick) / 1000);
    g.lastTick = now;
    if (!players.length || now >= g.endsAt) return;
    let threat, prey, food, danger = Infinity, chase = Infinity, nearest = Infinity;
    let active = false;
    for (const p of players) {
        if (p.frozen || now < p.frozenUntil || now - p.lastEatenTime < 1000) continue;
        active = true;
        const d = distance(p,g);
        if (p.score > g.score && d < danger) { threat = p; danger = d; }
        if (p.score < g.score && d < chase) { prey = p; chase = d; }
    }
    if (!active) return;
    for (const orb of orbs) {
        const d = distance(g,orb);
        if (d < nearest) { food = orb; nearest = d; }
    }
    const contact = p => 26 * scale(g.score) + 32 * scale(p.score);
    if (threat && danger <= contact(threat) && resolveContact(g,threat,now,actions)) return;
    if (prey && chase <= contact(prey) && resolveContact(g,prey,now,actions)) return;
    if (food && nearest <= 32 * scale(g.score)) {
        g.orbs++;
        g.score = Math.min(10000, g.score+1);
        actions.collect(food);
        if (!g.automated) return;
        nearest = Infinity;
        food = null;
        for (const o of orbs) {
            const d = distance(o,g);
            if (d < nearest) { food=o; nearest=d; }
        }
    }
    // Warm-up approximates a casual player aiming at a nearby orb every half second.
    // The full controller can react to other players on every simulation tick.
    if (!g.automated && now >= g.reconsiderAt) {
        g.heading = food && {x:food.x,y:food.y};
        g.reconsiderAt = now + 500;
    }
    const target = g.automated ? chooseTarget(g,players,food,nearest,now,orbs) : g.heading;
    if (!target) return;
    const factor = Math.min(1, normalSpeed * dt / (distance(target,g) || 1));
    for (const axis of ['x','y']) g[axis] = clamp(g[axis]+(target[axis]-g[axis])*factor);
}

const clamp = v => Math.max(-1900, Math.min(1900,v));
const tracks = new WeakMap();
function chooseTarget(g,players,food,nearest,now,orbs) {
    const pickup = 32 * scale(g.score);
    // Compare the cost of the next two pickups. Avoid isolated orbs when
    // a slightly longer first step leads straight into a cluster.
    let best = food, routeCost = Infinity;
    for (const o of orbs) {
        const d = distance(o,g);
        if (d > nearest + 160 || d >= routeCost) continue;
        let nextSq = 400 ** 2;
        for (const other of orbs) {
            if (o === other) continue;
            const x = other.x-o.x, y = other.y-o.y;
            nextSq = Math.min(nextSq, x*x + y*y);
        }
        const cost = d + 0.4 * Math.max(0, Math.sqrt(nextSq) - pickup);
        if (cost < routeCost) { best = o; routeCost = cost; }
    }
    // Take close early kills, then build size until a larger contact radius
    // makes sustained pursuit worthwhile.
    const huntWeight = g.score < 5 ? 1 : g.score < 115 ? 0.65 : 2;
    let cost = food ? Math.max(10, nearest - pickup) * huntWeight : Infinity;
    const threats = [];
    for (const p of players) {
        if (p.frozen || now < p.frozenUntil || now - p.lastEatenTime < 1000) continue;
        const old = tracks.get(p);
        const dt = old ? (now-old.time)/1000 : 0;
        const sample = dt > 0 && dt < 0.4 && distance(p,old) <= normalSpeed*dt*3;
        const vx = sample ? 0.55*old.vx + 0.45*(p.x-old.x)/dt : 0;
        const vy = sample ? 0.55*old.vy + 0.45*(p.y-old.y)/dt : 0;
        tracks.set(p,{x:p.x,y:p.y,vx,vy,time:now});
        const gap = distance(g,p) - 26*scale(g.score) - 32*scale(p.score);
        if (p.score > g.score && gap < 400) threats.push({p,vx,vy});
        if (p.score >= g.score) continue;
        // Project a short intercept, including the point where a runner reaches a wall.
        const lead = Math.min(1.6, Math.max(0,gap/normalSpeed));
        const aim = {x:clamp(p.x+vx*lead),y:clamp(p.y+vy*lead)};
        const retreat = distance(g,aim)-distance(g,p);
        const price = (gap + Math.max(-gap*0.6,retreat)) / (1 + Math.min(2,p.score/5));
        if (price < cost) { best=aim; cost=price; }
    }
    if (!threats.length) return best;
    // Consider both an immediate dodge and where it leaves GH a second later.
    // Once safely clear, head back to food instead of running into a corner.
    let route, highest = -Infinity;
    for (let i = 0; i < 24; i++) {
        const a = i * Math.PI / 12;
        const q = {x: clamp(g.x + normalSpeed*Math.cos(a)), y: clamp(g.y + normalSpeed*Math.sin(a))};
        let risk=0;
        for (const {p,vx,vy} of threats) {
            const r=26*scale(g.score)+32*scale(p.score);
            const dx=q.x-g.x-vx,dy=q.y-g.y-vy;
            const t=Math.max(0.1,Math.min(1,((p.x-g.x)*dx+(p.y-g.y)*dy)/(dx*dx+dy*dy||1)));
            const margin=Math.hypot(g.x-p.x+dx*t,g.y-p.y+dy*t)-r;
            risk+=Math.max(0,150-margin)*6 + Math.max(0, distance(p,g)-distance(p,q)+180);
        }
        let goal=best ? distance(q,best) : 0;
        for (const o of orbs) {
            const dx=q.x-o.x, dy=q.y-o.y;
            if (dx*dx+dy*dy < goal*goal) goal=Math.min(goal,Math.sqrt(dx*dx+dy*dy)+100);
        }
        const wall=Math.max(0,Math.max(Math.abs(q.x),Math.abs(q.y))-1550);
        const value=-risk-0.8*goal-wall;
        if (value > highest) { route = q; highest = value; }
    }
    return route;
}
module.exports = { createGH, stepGH, rankPlayers, resolveContact };
