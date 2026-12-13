/* Shared deterministic tracks; the ghost follows a local route, never a connection. */
(function (root) {
    'use strict';
    const layouts = [
        [[240, 0], [240, 280], [-240, 280], [-240, -100]],
        [[-200, -160], [160, -300], [400, 100], [-120, 300]]
    ];
    const checkpoints = layout => layouts[layout % layouts.length].map(([x, y], id) => ({ id, x, y, val: 1 }));
    const normalSpeed = 200;
    // Godot scales the 32-unit player with score. The orb's 10-unit shape
    // has a 2x scale. Contact occurs at the sum of the two radii.
    const pickupRadius = score => 32 * (1 + Math.sqrt(score / 25)) + 20;
    // GH turns when it enters the same pickup circle as the player.
    const paths = layouts.map((_, layout) => {
        const path = [{ x: 0, y: 0, ms: 0 }];
        for (const gate of checkpoints(layout)) {
            const from = path.at(-1), dx = gate.x - from.x, dy = gate.y - from.y;
            const distance = Math.hypot(dx, dy), step = distance - pickupRadius(gate.id);
            path.push({ x: from.x + dx * step / distance, y: from.y + dy * step / distance,
                ms: from.ms + 1000 * step / normalSpeed });
        }
        return path;
    });
    function duration(layout) { return Math.ceil(paths[layout].at(-1).ms); }
    function ghostScore(layout, elapsed) {
        return paths[layout].filter(point => point.ms > 0 && point.ms <= elapsed).length;
    }
    function ghost(layout, elapsed) {
        const path = paths[layout];
        const i = path.findIndex(p => p.ms > Math.max(0, elapsed));
        if (i < 0) return { x: path.at(-1).x, y: path.at(-1).y };
        const a = path[i-1], b = path[i], t = (Math.max(0, elapsed) - a.ms) / (b.ms - a.ms);
        return { x: a.x + (b.x-a.x)*t, y: a.y + (b.y-a.y)*t };
    }
    const api = { checkpoints, duration, ghost, ghostScore, normalSpeed, ghostSpeed: normalSpeed, pickupRadius };
    if (typeof module !== 'undefined') module.exports = api;
    else root.RaceCourse = api;
})(globalThis);
