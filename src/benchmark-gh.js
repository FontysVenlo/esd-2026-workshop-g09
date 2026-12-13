'use strict';
// Offline 5-minute matches. No clients, sockets or simulated latency.
// Run with node benchmark-gh.js [rounds] [opponents] [seed].
const { createGH, stepGH, rankPlayers } = require('./intro-gh');
const { normalSpeed } = require('./public/race-course');
const [rounds=30, opponents=12, seed=20127] = process.argv.slice(2).map(Number);
const tick = 50;
const distanceSq = (p,q) => (p.x-q.x)**2 + (p.y-q.y)**2;
const size = p => 1 + Math.sqrt(p.score/25);
const bound = x => Math.max(-1900, Math.min(1900,x));

function run(hunters, state) {
    const random = () => ((state = (Math.imul(state,1664525)+1013904223) >>> 0) / 4294967296);
    const point = (r=1000) => ({x:(random()*2-1)*r, y:(random()*2-1)*r});
    const gh = createGH(point(),0);
    gh.automated = true;
    const others = Array.from({length:opponents}, () => ({
        ...point(), lastEatenTime:0, score:0, kills:0, orbs:0, deaths:0
    }));
    const all = [...others,gh];
    const orbs = Array.from({length:80}, () => point(1900));
    const actions = {
        collect: o => Object.assign(o,point(1900)),
        spawn: point, respawn: p => Object.assign(p,point()), reward() {}
    };
    for (let t=tick; t<gh.endsAt; t+=tick) {
        stepGH(gh,others,orbs,t,actions);
        for (let i=0; i<others.length; i++) {
            const p = others[i];
            let food, nearest=Infinity;
            for (const o of orbs) {
                const d=distanceSq(p,o);
                if (d<nearest) { food=o; nearest=d; }
            }
            if (nearest < (32*size(p))**2) {
                p.orbs++; p.score++;
                actions.collect(food);
            }
            let prey, closest=650**2, threat, safe=250**2;
            for (const q of all) {
                const d=distanceSq(p,q);
                if (p.score<q.score && d<safe) { threat=q; safe=d; }
                if (p.score<=q.score || t-q.lastEatenTime<1000) continue;
                // GH resolves its own contacts once per tick.
                if (q!==gh && d<(26*size(p)+32*size(q))**2) {
                    p.kills++; p.score+=Math.max(1,q.score);
                    q.score=0; q.lastEatenTime=t; q.deaths++; actions.respawn(q);
                } else if (d<closest) { prey=q; closest=d; }
            }
            // Scripted opponents have exact coordinates and reconsider every 300 ms.
            if (!p.goal || t%300===0) {
                p.goal = i<hunters && threat ? {x:p.x*2-threat.x,y:p.y*2-threat.y}
                    : {...(i<hunters && prey || food)};
            }
            const k = Math.min(1,normalSpeed*tick/1000/(Math.sqrt(distanceSq(p,p.goal))||1));
            p.x=bound(p.x+(p.goal.x-p.x)*k);
            p.y=bound(p.y+(p.goal.y-p.y)*k);
        }
    }
    return all.sort(rankPlayers).indexOf(gh)+1;
}
for (const hunters of [0,Math.floor(opponents/2),opponents]) {
    const ranks = Array.from({length:rounds},(_,i)=>run(hunters,seed+i*7919));
    console.log({opponents,hunters,rounds,wins:ranks.filter(n=>n===1).length,
        topThree:ranks.filter(n=>n<=3).length});
}
