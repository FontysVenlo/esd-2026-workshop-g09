'use strict';
const {pickupRadius} = require('./public/race-course');

// Scripted Part 5 reveal. Count actual pickups only during the final run.
const AUTO_LOOT_LIMIT = 30;

// Each student keeps their own field in the existing game. Only the server
// places or collects orbs. Godot receives init once and then orb_moved events.
function openField(p, time) {
    const s = p.lab1;
    s.field = true;
    s.pickups = s.botPickups = p.orbs = p.score = 0;
    s.orbs = Array.from({length:96}, (_, id) => ({
        id, val:1, x:(id%12-5.5)*170 + Math.floor(Math.random()*80)-40,
        y:(Math.floor(id/12)-3.5)*200 + Math.floor(Math.random()*100)-50
    }));
    s.autoPickups = 0;
    s.creditAt = time;
    s.lastSnapshot = -Infinity;
}

function fieldMove(p, oldX, oldY, send) {
    const s = p.lab1;
    const dx = p.x-oldX, dy = p.y-oldY, length = Math.hypot(dx,dy);
    const auto = s.reportedControl === 'auto' && !s.completed;
    const radius = pickupRadius(p.score);
    for (const orb of s.orbs) {
        const x = orb.x-oldX, y = orb.y-oldY;
        const t = length ? Math.min(1,Math.max(0,(x*dx+y*dy)/(length*length))) : 0;
        if (Math.hypot(x-t*dx, y-t*dy) > radius) continue;
        p.score = Math.min(10000, p.score+1);
        s.pickups++; p.orbs++;
        if (s.reportedControl === 'bot') s.botPickups++;
        if (auto) s.autoPickups++;
        const angle = Math.random()*Math.PI*2;
        const coord = n => Math.round(Math.max(-1750,Math.min(1750,n)));
        orb.x = coord(p.x+Math.cos(angle)*540);
        orb.y = coord(p.y+Math.sin(angle)*540);
        send(p.id, {type:'orb_moved', orb});
        // A single movement can touch multiple orbs. Stop on the exact pickup.
        if (auto && s.autoPickups >= AUTO_LOOT_LIMIT) return true;
    }
    return false;
}

module.exports = {openField, fieldMove};
