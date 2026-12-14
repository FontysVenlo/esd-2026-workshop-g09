/*
 * cheatlab.js — the Cheat Lab (workshop part 3: memory manipulation)
 * ===================================================================
 * A small, honest simulation of what a cheater does with a native game:
 *
 *   1. dump offsets      (a "dumper" hands you most of them)
 *   2. find the missing offset yourself with a memory scanner
 *   3. build an ESP: walk the player list in memory and draw on an overlay
 *
 * WHY SIMULATED MEMORY?
 * Our game is Godot compiled to WebAssembly. Its real memory is one huge,
 * messy array that is not fun to reverse engineer in 20 minutes. So this file
 * keeps a second copy of the game state laid out the way a native (C++) game
 * would: a module loaded at a random base address every launch, global
 * pointers at fixed offsets, a heap with objects, a player list, and fixed
 * offsets inside every player object. The data is real and live (it comes
 * from the game and the server every frame) — only the layout is designed.
 *
 * Reading this source to find the answers is also reverse engineering. Fair game.
 */
(function () {
    'use strict';

    // ------------------------------------------------------------------
    // Layouts (one per game version). Version 1 is the workshop default;
    // a "patch" (admin button) moves to the next version and shuffles them.
    // ------------------------------------------------------------------
    function rng(seed) {
        let a = seed >>> 0;
        return function () {
            a = (a + 0x6D2B79F5) >>> 0;
            let t = a;
            t = Math.imul(t ^ (t >>> 15), t | 1);
            t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }

    function shuffled(list, r) {
        const a = list.slice();
        for (let i = a.length - 1; i > 0; i--) {
            const j = Math.floor(r() * (i + 1));
            [a[i], a[j]] = [a[j], a[i]];
        }
        return a;
    }

    // Every student (browser tab) gets their own layout, so nobody can copy a neighbour's
    // offsets. A teacher "patch" (new version) reshuffles it again for everyone.
    function layoutFor(version, seed = 0) {
        const r = rng((seed ^ (0x5EED0000 + version * 7919)) >>> 0);
        const globals = shuffled([...Array(120).keys()], r).slice(0, 3).map(n => 0x100 + n * 0x20);
        const slots = shuffled([0x08, 0x10, 0x18, 0x20, 0x28, 0x30], r);
        return {
            LOCAL_PLAYER: globals[0], ENTITY_LIST: globals[1], CAMERA: globals[2],
            POS_X: slots[0], POS_Y: slots[0] + 4,
            SCORE: slots[1] + (r() < 0.5 ? 0 : 4),
            CODE: slots[2], FROZEN: slots[3] + Math.floor(r() * 4)
        };
    }

    // Admin page: only expose the answer key, no lab UI.
    if (window.CHEATLAB_ADMIN) {
        window.CheatLabLayout = layoutFor;
        return;
    }

    const MODULE_NAME = 'workshop-game';
    // Stays the same for this tab, so a refresh keeps the student's offsets and answers.
    const LAYOUT_SEED = (() => {
        const key = 'workshop.esp.seed';
        try {
            const saved = Number(sessionStorage.getItem(key));
            if (Number.isInteger(saved) && saved > 0) return saved;
            const fresh = 1 + Math.floor(Math.random() * 0x7FFFFFFE);
            sessionStorage.setItem(key, String(fresh));
            return fresh;
        } catch { return 1 + Math.floor(Math.random() * 0x7FFFFFFE); }
    })();
    const SCAN_START = 'Eat an orb first (a score of 0 matches almost everything). Type the score shown at the top of the screen, then press Enter or First scan.';
    const MODULE_SIZE = 0x4000;
    const HEAP_SIZE = 0x40000;
    const PLAYER_SIZE = 0x40;
    const MAX_PLAYERS = 128;
    const BASE_W = 1152, BASE_H = 648;   // Godot base viewport (stretch mode canvas_items/expand)

    const hex = n => (typeof n === 'number' && Number.isFinite(n))
        ? '0x' + (n >>> 0).toString(16).toUpperCase().padStart(n > 0xFFFF ? 8 : 2, '0')
        : String(n);

    // ------------------------------------------------------------------
    // Simulated process memory
    // ------------------------------------------------------------------
    class AccessViolation extends Error {}

    const mem = {
        version: 0,
        layout: null,
        regions: [],
        moduleBase: 0,
        heapBase: 0,
        heapTop: 0,
        players: new Map(),      // playerId -> address of player object
        entityList: 0,
        hudObj: 0,
        netObj: 0,
        myId: null,
        lastState: {},

        region(addr, len) {
            if (typeof addr !== 'number' || !Number.isFinite(addr)) {
                throw new AccessViolation(`Access violation reading ${addr} (not an address)`);
            }
            for (const r of this.regions) {
                if (addr >= r.base && addr + len <= r.base + r.size) return r;
            }
            throw new AccessViolation(`Access violation reading ${hex(addr)}`);
        },
        i32(a) { const r = this.region(a, 4); return r.view.getInt32(a - r.base, true); },
        f32(a) { const r = this.region(a, 4); return r.view.getFloat32(a - r.base, true); },
        u8(a) { const r = this.region(a, 1); return r.view.getUint8(a - r.base); },
        ptr(a) { const r = this.region(a, 8); return Number(r.view.getBigUint64(a - r.base, true)); },
        setI32(a, v) { const r = this.region(a, 4); r.view.setInt32(a - r.base, v | 0, true); },
        setF32(a, v) { const r = this.region(a, 4); r.view.setFloat32(a - r.base, v, true); },
        setU8(a, v) { const r = this.region(a, 1); r.view.setUint8(a - r.base, v & 0xFF); },
        setPtr(a, v) { const r = this.region(a, 8); r.view.setBigUint64(a - r.base, BigInt(v), true); },
        setStr(a, s) { for (let i = 0; i < s.length; i++) this.setU8(a + i, s.charCodeAt(i)); },

        alloc(size) {
            const gap = Math.floor(Math.random() * 0x30) * 0x10;
            let addr = this.heapTop + gap;
            if (addr + size > this.heapBase + HEAP_SIZE) addr = this.heapBase + 0x1000; // wrap (rare)
            this.heapTop = addr + size;
            const r = this.region(addr, size);
            r.bytes.fill(0, addr - r.base, addr - r.base + size);
            return addr;
        },

        rebuild(version) {
            this.version = version;
            this.layout = layoutFor(version, LAYOUT_SEED);
            // "ASLR": module and heap land somewhere new every launch / patch
            this.moduleBase = (0x10000000 + Math.floor(Math.random() * 0x2FFF) * 0x10000) >>> 0;
            this.heapBase = (0x40000000 + Math.floor(Math.random() * 0x2FFF) * 0x10000) >>> 0;
            this.regions = [this.makeRegion(this.moduleBase, MODULE_SIZE), this.makeRegion(this.heapBase, HEAP_SIZE)];
            this.fillJunk(this.regions[0], 0.10);
            this.fillJunk(this.regions[1], 0.35);
            this.setStr(this.moduleBase, 'MZ');
            this.setStr(this.moduleBase + 0x10, MODULE_NAME + '.exe');

            this.heapTop = this.heapBase + 0x1000 + Math.floor(Math.random() * 0x100) * 0x10;
            this.hudObj = this.alloc(0x20); this.setStr(this.hudObj, 'HUD_');
            this.entityList = this.alloc(0x08 + MAX_PLAYERS * 8);
            this.netObj = this.alloc(0x20); this.setStr(this.netObj, 'NET_');
            this.players.clear();

            const L = this.layout;
            this.setPtr(this.moduleBase + L.ENTITY_LIST, this.entityList);
            this.setPtr(this.moduleBase + L.LOCAL_PLAYER, 0);
            this.applyState(this.lastState);
        },

        makeRegion(base, size) {
            const buf = new ArrayBuffer(size);
            return { base, size, view: new DataView(buf), bytes: new Uint8Array(buf) };
        },

        // Realistic noise: lots of small numbers, so a first scan finds many hits.
        fillJunk(r, smallIntShare) {
            const v = r.view;
            for (let o = 0; o < r.size; o += 4) {
                const x = Math.random();
                if (x < smallIntShare) v.setInt32(o, Math.floor(Math.pow(Math.random(), 2) * 400), true);
                else if (x < smallIntShare + 0.15) v.setFloat32(o, Math.random() * 2000 - 1000, true);
                else if (x < smallIntShare + 0.45) v.setInt32(o, 0, true);
                else v.setUint32(o, Math.floor(Math.random() * 0xFFFFFFFF), true);
            }
        },

        playerObject(id) {
            let a = this.players.get(id);
            if (!a) {
                a = this.alloc(PLAYER_SIZE);
                this.setStr(a, 'PLYR');
                this.players.set(id, a);
            }
            return a;
        },

        // Called with every server snapshot (20x per second)
        applyState(players) {
            if (!this.layout || !players) return;
            const L = this.layout;
            const ids = Object.keys(players);
            for (const id of ids) {
                const p = players[id];
                const a = this.playerObject(id);
                if (id !== this.myId) {
                    this.setF32(a + L.POS_X, Number(p.x) || 0);
                    this.setF32(a + L.POS_Y, Number(p.y) || 0);
                    this.setI32(a + L.SCORE, Number(p.score) || 0);
                }
                this.setStr(a + L.CODE, String(p.code || '??').slice(0, 2));
                this.setU8(a + L.FROZEN, p.frozen ? 1 : 0);
            }
            for (const id of [...this.players.keys()]) {
                if (!players[id]) this.players.delete(id);   // object stays in memory: stale, like real games
            }
            const order = [...this.players.keys()].slice(0, MAX_PLAYERS);
            this.setI32(this.entityList, order.length);
            order.forEach((id, i) => this.setPtr(this.entityList + 0x08 + i * 8, this.players.get(id)));
            if (this.myId && this.players.has(this.myId)) {
                this.setPtr(this.moduleBase + L.LOCAL_PLAYER, this.players.get(this.myId));
            }
        },

        // Called every animation frame with what the game itself shows (window.player)
        applyLocal() {
            const wp = window.player;
            if (!this.layout || !wp || !this.myId || !this.players.has(this.myId)) return;
            const L = this.layout;
            const a = this.players.get(this.myId);
            const score = Number(wp.score) || 0;
            this.setF32(a + L.POS_X, Number(wp.x) || 0);
            this.setF32(a + L.POS_Y, Number(wp.y) || 0);
            this.setI32(a + L.SCORE, score);
            this.setI32(this.hudObj + 0x08, score);     // decoy: the HUD's copy
            this.setI32(this.netObj + 0x0C, score);     // decoy: last score sent to the server
            const cam = this.moduleBase + L.CAMERA;
            this.setF32(cam, Number(wp.x) || 0);
            this.setF32(cam + 4, Number(wp.y) || 0);
            this.setF32(cam + 8, cameraZoom(score));
        },

        scan(value, candidates) {
            const hits = [];
            if (candidates) {
                for (const a of candidates) {
                    try { if (this.i32(a) === value) hits.push(a); } catch (e) { /* gone */ }
                }
                return hits;
            }
            for (const r of this.regions) {
                for (let o = 0; o + 4 <= r.size; o += 4) {
                    if (r.view.getInt32(o, true) === value) hits.push(r.base + o);
                }
            }
            return hits;
        }
    };

    // Same formula as player.gd _update_player_scale()
    function cameraZoom(score) {
        const growth = 1 + Math.sqrt(Math.max(score, 0) / 25);
        return 1 / (1 + (growth - 1) * 0.4);
    }

    // The "process handle" students get from attach()
    const handle = Object.freeze({
        get moduleBase() { return mem.moduleBase; },
        readInt: a => mem.i32(a),
        readFloat: a => mem.f32(a),
        readPtr: a => mem.ptr(a),
        readByte: a => mem.u8(a),
        readString: (a, n = 4) => { let s = ''; for (let i = 0; i < n; i++) { const c = mem.u8(a + i); if (!c) break; s += String.fromCharCode(c); } return s; }
    });

    let attached = false;
    function attach(name) {
        if (String(name).replace(/\.exe$/, '') !== MODULE_NAME) {
            throw new Error(`No process named "${name}". Try attach("${MODULE_NAME}")`);
        }
        attached = true;
        ui.refreshHeader && ui.refreshHeader();
        return handle;
    }
    window.attach = attach;

    // ------------------------------------------------------------------
    // State from the network layer (game-net.js) and the server config
    // ------------------------------------------------------------------
    const lab = {
        enabled: false,
        dumperVersion: 1,
        dumpedLayout: null,      // offsets the student got from the dumper
        offScore: undefined,     // offset the student found in step 2
        step: 0,                 // highest completed step
        joined: false,           // opening Part 3 joins the match for the round
        pendingPlay: null,
        round: null,
        live: false,
        running: false,
        espFrames: 0
    };

    function onServerMessage(msg) {
        if (msg.type === 'init') {
            const reconnect = mem.myId && mem.myId !== msg.playerId;
            mem.myId = msg.playerId;
            bonus.setLastKiller(null);
            bonus.setOrbs(msg.orbs || []);
            if (reconnect && lab.enabled) {
                const progress = lab.joined ? lab.step : Math.min(lab.step, 1);
                for (let step = 1; step <= progress; step++) GameNet.sendLabProgress(step, lab.round);
            }
            board.reset();
        } else if (msg.type === 'esp_debug_play' && Number.isInteger(msg.round)) {
            // The dashboard command can arrive ahead of the first frame of a new round.
            if (lab.enabled && msg.round === lab.round) ui.restoreGuide(true);
            else lab.pendingPlay = msg.round;
        } else if (msg.type === 'esp_last_killer' && lab.enabled && msg.round === lab.round) {
            bonus.setLastKiller(msg.killerId);
        } else if (msg.type === 'orb_moved' && msg.orb && lab.enabled) {
            bonus.moved(msg.orb);
        } else if (msg.type === 'lab_archive' && lab.enabled && lab.step === 3 && msg.round === lab.round) {
            bonus.receive(msg.record, msg.path);
            bonus.snapshot(mem.lastState,mem.myId);
        } else if (msg.type === 'state') {
            const cfg = msg.config || {};
            const version = Number(cfg.gameVersion) || 1;
            lab.dumperVersion = Number(cfg.dumperVersion) || 1;
            mem.lastState = msg.players || {};
            const patched = lab.enabled && version !== mem.version;
            if (version !== mem.version) {
                mem.rebuild(version);
            } else {
                mem.applyState(mem.lastState);
            }
            const enabled = cfg.cheatLab === true && msg.match === 'esp';
            const entering = enabled && !lab.enabled;
            if (enabled !== lab.enabled) {
                lab.enabled = enabled;
                ui.setEnabled && ui.setEnabled(enabled);
            }
            if (enabled && (entering || patched || lab.round !== msg.espRound)) {
                lab.round = msg.espRound;
                ui.resetLesson();
                if (lab.pendingPlay !== null && lab.pendingPlay === lab.round) ui.restoreGuide(true);
                else if (patched) ui.onPatched(version);
                else ui.restoreGuide();
                lab.pendingPlay = null;
                ui.openLesson();
            }
            if (enabled && lab.live) {
                bonus.snapshot(mem.lastState,mem.myId);
                ui.level(mem.lastState[mem.myId]?.espLevel);
            }
            board.update(msg);
        }
    }

    function reportStep(step) {
        if (step <= lab.step) return;
        lab.step = step;
        // The student may keep experimenting in Part 2 until they open Part 3.
        if (step !== 2) GameNet.sendLabProgress(step,lab.round);
        if (step === 3) {
            bonus.snapshot(mem.lastState,mem.myId);
            ui.unlockBonus();
        }
        ui.refreshSteps && ui.refreshSteps();
    }

    // ------------------------------------------------------------------
    // Overlay: a transparent canvas on top of the game (an "external overlay")
    // ------------------------------------------------------------------
    const overlay = {
        canvas: null, ctx: null, cssW: 0, cssH: 0,
        init() {
            const c = document.createElement('canvas');
            c.id = 'cheatlab-overlay';
            c.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:50';
            document.body.appendChild(c);
            this.canvas = c;
            this.ctx = c.getContext('2d');
        },
        begin() {
            const dpr = window.devicePixelRatio || 1;
            const w = window.innerWidth, h = window.innerHeight;
            if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
                this.canvas.width = Math.round(w * dpr);
                this.canvas.height = Math.round(h * dpr);
            }
            this.cssW = w; this.cssH = h;
            this.tags = [];
            this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            this.ctx.clearRect(0, 0, w, h);
        },
        // World -> screen: the camera sits on your player (read from memory, like a view matrix)
        toScreen(x, y) {
            const cam = mem.moduleBase + mem.layout.CAMERA;
            const cx = mem.f32(cam), cy = mem.f32(cam + 4), zoom = mem.f32(cam + 8);
            const s = Math.min(this.cssW / BASE_W, this.cssH / BASE_H) * zoom;
            return [this.cssW / 2 + (x - cx) * s, this.cssH / 2 + (y - cy) * s];
        },
        color(c) {
            return ({ green: '#4CFF7A', lime: '#4CFF7A', red: '#FF4040', yellow: '#FFD740', blue: '#40C4FF', white: '#FFFFFF' })[c] || c || '#FF4040';
        },
        // Public drawing API for the ESP code
        lineTo(x, y, color) {
            const [sx, sy] = this.toScreen(x, y);
            const ctx = this.ctx;
            ctx.strokeStyle = this.color(color); ctx.lineWidth = 2;
            ctx.beginPath(); ctx.moveTo(this.cssW / 2, this.cssH / 2); ctx.lineTo(sx, sy); ctx.stroke();
        },
        box(x, y, size, color) {
            const [sx, sy] = this.toScreen(x, y);
            const half = (Number(size) || 40) / 2;
            this.ctx.strokeStyle = this.color(color); this.ctx.lineWidth = 2;
            this.ctx.strokeRect(sx - half, sy - half, half * 2, half * 2);
        },
        lineLabels(x, y, tag, range, color, badges, boldId) {
            const [sx, sy] = this.toScreen(x, y);
            const cx=this.cssW/2, cy=this.cssH/2, ctx=this.ctx;
            const dx=sx-cx, dy=sy-cy;
            const visible=Math.min(1,cx/(Math.abs(dx)||1),cy/(Math.abs(dy)||1));
            const place=(str,points,tint,icons=[],emphasize=false)=>{
                const id=emphasize ? str.split(' · ')[0] : '';
                ctx.font='bold 17px monospace';
                const idWidth=id ? ctx.measureText(id).width : 0;
                const rest=str.slice(id.length);
                ctx.font='14px monospace';
                const width=idWidth+ctx.measureText(rest).width+12+icons.length*18;
                let left,top;
                for (const [t,shift] of points) {
                    left=Math.round(Math.max(4,Math.min(this.cssW-width-4,cx+dx*visible*t-width/2)));
                    top=Math.round(Math.max(4,Math.min(this.cssH-24,cy+dy*visible*t-10+shift)));
                    if (!this.tags.some(b=>left<b.right+2 && left+width>b.left-2 && Math.abs(top-b.top)<22)) break;
                }
                this.tags.push({left,right:left+width,top});
                ctx.fillStyle='#0a1014f5';
                ctx.fillRect(left,top,width,20);
                let cursor=left+6;
                for (const [icon,ink] of icons) {
                    ctx.fillStyle=this.color(ink);
                    ctx.fillText(icon,cursor,top+15);
                    cursor+=18;
                }
                ctx.fillStyle=this.color(tint);
                if (id) {
                    ctx.font='bold 17px monospace';
                    ctx.fillText(id,cursor,top+16);
                    cursor+=idWidth;
                    ctx.font='14px monospace';
                }
                if (rest) ctx.fillText(rest,cursor,top+15);
            };
            // Use the visible segment for offscreen players. On very short lines,
            // stack the two chips at the midpoint instead of obscuring one another.
            if (Number.isFinite(range)) place(range+' px',[[.5,0],[.44,0],[.56,0],[.5,22],[.5,0]],'white');
            place(tag,[[.83,0],[.91,0],[.74,0],[.96,0],[.83,-23],[.83,23],[.5,-23]],color,badges,boldId);
        }
    };

    // ------------------------------------------------------------------
    // Per-frame loop: sync local player into memory, run the student's ESP
    // ------------------------------------------------------------------
    function frame() {
        try { mem.applyLocal(); } catch (e) { /* memory not ready */ }
        if (overlay.ctx) overlay.begin();
        if (lab.live) bonus.refresh();
        if (lab.running && lab.live && mem.layout && lab.enabled) runEsp();
        requestAnimationFrame(frame);
    }

    function offsetsForScope() {
        const d = lab.dumpedLayout || {};
        return {
            OFF_LOCAL_PLAYER: d.LOCAL_PLAYER, OFF_ENTITY_LIST: d.ENTITY_LIST, OFF_CAMERA: d.CAMERA,
            OFF_POS_X: d.POS_X, OFF_POS_Y: d.POS_Y, OFF_CODE: d.CODE, OFF_SCORE: lab.offScore
        };
    }

    function myPlayerAddress() {
        try { return mem.ptr(mem.moduleBase + mem.layout.LOCAL_PLAYER); } catch (e) { return 0; }
    }

    function runEsp() {
        // The guided exercise only selects fixed game actions. Answers are never executed.
        if (!mem.lastState[mem.myId]) return;
        const count = bonus.draw();
        lab.espFrames = count ? lab.espFrames + 1 : 0;
        ui.espStatus(count ? `Live · ${count} other player${count === 1 ? '' : 's'}` : 'Waiting for another player to join…', false);
        if (lab.espFrames > 90) reportStep(3);
    }

    function friendlyError(e) {
        const m = String(e && e.message || e);
        if (e instanceof AccessViolation) {
            return m + ' — that address isn\'t mapped. Wrong offset, or an offset is still undefined?';
        }
        if (/___/.test(m) || /is not defined/.test(m)) return m + ' — did you fill in every ___ blank?';
        return m;
    }

    // ------------------------------------------------------------------
    // UI: a floating, draggable window
    // ------------------------------------------------------------------
    const ESP_TEMPLATE =
`const list    = game.readPtr(base + ___);     // 1. player list offset
const count   = game.readInt(list);           // number of players
const myScore = game.readInt(me + OFF_SCORE); // from step 2

for (let i = 0; i < count; i++) {
  // 2. each entry is one pointer: how many bytes?
  const p = game.readPtr(list + 0x08 + i * ___);
  if (p === me) continue;                     // skip yourself

  const x     = game.readFloat(p + OFF_POS_X);
  const y     = game.readFloat(p + OFF_POS_Y);
  const score = game.readInt(p + ___);        // 3. their score

  overlay.___(x, y, "white");                 // 4. line to them
}`;

    const ui = {};
    let board, bonus;

    function el(tag, attrs, ...children) {
        const e = document.createElement(tag);
        for (const [k, v] of Object.entries(attrs || {})) {
            if (k === 'style') e.style.cssText = v;
            else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
            else e.setAttribute(k, v);
        }
        for (const c of children) e.append(c instanceof Node ? c : document.createTextNode(String(c)));
        return e;
    }

    function buildLeaderboard() {
        const hint = el('div', { id: 'rank-hint' }, 'Hold Tab · Top 10');
        const title = el('strong', {});
        const rows = el('tbody', {});
        const panel = el('section', { id: 'rank-board', 'aria-label': 'Top 10 players' }, title,
            el('table', {}, el('thead', {}, el('tr', {},
                ...['#', 'Player', 'Score', 'Kills', 'Deaths'].map(label => el('th', {}, label)))), rows),
            el('small', {}, 'Ranked by kills, then orbs, then score'));
        document.body.append(hint, panel);
        let match, standings = [], held = false;
        const available = () => match === 'intro' || (match === 'esp' && lab.joined);
        function paint() {
            if (!available()) held = false;
            hint.hidden = held || !available();
            panel.hidden = !held;
            if (!held) return;
            title.textContent = match === 'intro' ? 'Multiplayer · Top 10' : 'ESP · Top 10';
            const myCode = mem.lastState[mem.myId]?.code;
            rows.replaceChildren(...standings.slice(0, 10).map((p, i) => {
                const self = p.code === myCode;
                return el('tr', { class: self ? 'self' : '' },
                    ...[i + 1, p.code + (p.ghostBadge ? ' 👻' : '') + (self ? ' (you)' : ''), p.score, p.kills, p.deaths]
                        .map(value => el('td', {}, value)));
            }));
        }
        function hide() { held = false; paint(); }
        window.addEventListener('keydown', e => {
            if (e.key !== 'Tab' || !available() || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey ||
                e.target?.isContentEditable || e.target?.closest?.('input, textarea, select')) return;
            e.preventDefault();
            e.stopPropagation();
            if (!e.repeat) { held = true; paint(); }
        }, true);
        window.addEventListener('keyup', e => {
            if (e.key === 'Tab' && held) { e.preventDefault(); e.stopPropagation(); hide(); }
        }, true);
        window.addEventListener('blur', hide);
        document.addEventListener('visibilitychange', hide);
        hide();
        return {
            hide,
            reset() { match = undefined; standings = []; hide(); },
            update(msg) {
                const changed = match !== msg.match;
                if (changed) { match = msg.match; standings = []; held = false; }
                if (msg.standings) standings = msg.standings;
                if (changed || (held && msg.standings)) paint();
            }
        };
    }

    function buildUi() {
        const css = `
#rank-board,#rank-hint{position:fixed;z-index:90;pointer-events:none;color:#eee;background:#161616f5;border:1px solid #444;border-radius:10px;font:14px Arial,sans-serif;box-shadow:0 6px 24px #0006}
#rank-hint{bottom:14px;right:14px;padding:8px 12px;font-size:12px}
#rank-board{top:50%;left:50%;transform:translate(-50%,-50%);width:min(440px,93vw);box-sizing:border-box;padding:16px;font-variant-numeric:tabular-nums}
#rank-board strong{font-size:17px}
#rank-board table{width:100%;margin:10px 0;border-collapse:collapse;text-align:right}
#rank-board th,#rank-board td{padding:min(0.9vh,8px) 4px;border-bottom:1px solid #333}
#rank-board :is(th,td):nth-child(-n+2){text-align:left}
#rank-board th,#rank-board small{color:#bbb;font-size:12px}
#rank-board .self{background:#203b29;color:#82eda8;font-weight:bold}
#cheatlab-btn{position:fixed;left:14px;bottom:14px;z-index:60;background:#1e1e1e;color:#fff;border:1px solid #4CAF50;border-radius:8px;padding:8px 14px;font:bold 14px Arial,sans-serif;cursor:pointer}
#cheatlab{position:fixed;top:60px;left:20px;width:min(540px,95vw);height:auto;min-width:340px;min-height:160px;max-width:98vw;max-height:88vh;resize:both;overflow:hidden;display:flex;flex-direction:column;z-index:60;background:#161616f2;color:#eee;border:1px solid #333;border-radius:10px;font:13px Arial,sans-serif;box-shadow:0 6px 24px #0008}
#cheatlab .hd{flex:0 0 auto;display:flex;justify-content:space-between;align-items:center;padding:8px 12px;background:#222;border-radius:10px 10px 0 0;cursor:move;user-select:none;position:sticky;top:0;z-index:2}
#cheatlab .hd b{font-size:14px}
#cheatlab .sub{color:#9e9e9e;font-size:12px}
#cheatlab .bd{flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column}
#cheatlab .card{margin:10px;padding:10px;border:1px solid #333;border-radius:8px;background:#1c1c1c;display:none;flex-direction:column}
#cheatlab .card.shown{display:flex;flex:1 0 auto}
#cheatlab .guide{display:flex;gap:4px;flex-wrap:wrap;margin:6px 0}
#cheatlab .guide button{margin:0;flex:auto;padding:6px}
#cheatlab .guide button[aria-current="step"]{border-color:#69f0ae;background:#203b29}
#cheatlab button:disabled{opacity:.45;cursor:default}
#cheatlab .snippet{font-size:13px;line-height:1.75;padding:12px;white-space:pre-wrap;overflow-wrap:anywhere}
#cheatlab .snippet input{width:15ch;border-color:#69f0ae}
#cheatlab.finale{height:auto;min-height:0;width:min(470px,95vw);max-height:85vh}
#cheatlab.finale .hd .steps,#cheatlab.finale .hd .sub,#cheatlab.finale .card.shown>:not(.esp-tools){display:none}
#cheatlab.finale .card.shown{border-color:#333;justify-content:center;padding:16px}
#cheatlab.finale .bd{flex:1 1 auto}
#cheatlab.welcome-mode{width:min(420px,95vw)}
#cheatlab .welcome{text-align:center;padding:8px 0 0}
#cheatlab .welcome h2{font:600 21px Arial,sans-serif;margin:12px 0 6px}
#cheatlab .welcome .seal{margin:auto;border-radius:50%;border:1px solid #45ab65;color:#80eb9a;background:#1f3926;width:40px;font:bold 24px/40px Arial}
#cheatlab .level-count{font-size:12px;color:#91e4aa;margin-top:8px}
#cheatlab .choices{margin:18px 0 6px;display:flex;gap:8px}
#cheatlab .choices button{font-weight:bold;font-size:14px;flex:1;margin:0;padding:13px 4px}
#cheatlab button.more{background:#213628;color:#a6f1b6;border:1px solid #4caf50}
#cheatlab button.plain{background:none;color:#b9b9b9;border:none;text-decoration:underline}
#cheatlab .esp-tools button:hover{filter:brightness(1.25)}
#cheatlab .level-nav,#cheatlab .bonus-actions{display:flex;gap:5px;margin-bottom:8px}
#cheatlab .level-nav{justify-content:space-between}
#cheatlab .level-title{font-size:17px;font-weight:bold;margin:12px 0 6px}
#cheatlab .level-title span{color:#ffd740}
#cheatlab .level-title small{float:right;color:#bbb;font-size:13px}
#cheatlab .esp-tools p{line-height:1.45}
#cheatlab .bonus-code{white-space:pre-wrap;overflow-wrap:anywhere;border:1px solid #444;border-radius:6px;background:#0d0d0d;padding:12px;margin:12px 0;font:13px/1.8 monospace;color:#cde9d5}
#cheatlab .bonus-code input{width:23ch;max-width:95%;border-color:#69f0ae;padding:4px 6px}
#cheatlab .bonus-code textarea{display:block;color:#f1f1f1;background:#141a16;border:0;border-left:2px solid #4caf50;font:13px/1.6 monospace;padding:6px 10px;width:100%;box-sizing:border-box;resize:vertical;min-height:128px;max-height:42vh;tab-size:2}
#cheatlab .bonus-actions button{padding:7px 12px}
#cheatlab .bonus-actions button:nth-child(3){margin-left:auto}
#cheatlab .esp-tools details{margin-top:14px;border-top:1px solid #333;padding-top:10px}
#cheatlab .esp-tools .console{display:flex;gap:8px;margin:6px 0}
#cheatlab .console input{min-width:0;flex:1}
#cheatlab .esp-tools :is(input,textarea):focus{outline:1px solid #69f0ae}
#cheatlab .api button{font-family:monospace;color:#b9e6d0}
#cheatlab .esp-tools summary{cursor:pointer;color:#a8c9ef}
#cheatlab .esp-tools pre{white-space:pre-wrap;overflow-wrap:anywhere}
#cheatlab .watch{border-left:2px solid #4caf50;color:#9be9bd;min-height:18px}
#cheatlab .watch.err{border-color:#ff8a80;color:#ff8a80}
#cheatlab .ghost-card{margin:8px 0;padding:10px;border:1px solid #8661c0;background:#251937;color:#debdff;border-radius:6px}
#cheatlab .ghost-card canvas{display:block;width:100%;height:auto}
#cheatlab .steps{display:flex;gap:4px;margin-left:10px}
#cheatlab .steps button{width:26px;height:22px;padding:0;margin:0;border-radius:11px}
#cheatlab .steps button.done{background:#2e7d32;border-color:#4CAF50}
#cheatlab .steps button.cur{border-color:#fff;border-width:2px}
#cheatlab .steps button.locked{opacity:.35;cursor:not-allowed}
#cheatlab .next{align-self:flex-end;margin-top:8px}
#cheatlab .card.active{border-color:#4CAF50}
#cheatlab .card h3{margin:0 0 6px;font-size:13px;display:flex;justify-content:space-between}
#cheatlab .ok{color:#69f0ae}
#cheatlab .err{color:#ff8a80}
#cheatlab button{background:#2f2f2f;color:#fff;border:1px solid #555;border-radius:6px;padding:4px 10px;font-size:12px;cursor:pointer;margin:2px 4px 2px 0}
#cheatlab button.go{background:#2e7d32;border-color:#4CAF50}
#cheatlab input{background:#0d0d0d;color:#e0e0e0;border:1px solid #444;border-radius:6px;padding:4px 6px;font:12px monospace}
#cheatlab pre,#cheatlab .mono{font:11.5px/1.5 monospace;margin:6px 0;white-space:pre;overflow-x:auto}
#cheatlab pre{background:#0d0d0d;border-radius:6px;padding:6px 8px}
#cheatlab .res a{color:#64b5f6;cursor:pointer;margin-left:6px}
#cheatlab .hl{background:#4CAF50;color:#000}
#cheatlab .tag{color:#ffd740}
#cheatlab .hint{color:#ffd740;font-size:12px;margin-top:4px}
#cheatlab p{margin:4px 0;color:#bdbdbd}`;
        document.head.append(el('style', {}, css));
        board = buildLeaderboard();

        const btn = el('button', { id: 'cheatlab-btn', style: 'display:none', onclick: () => toggle() }, 'Challenge 2: ESP (F2)');
        const win = el('div', { id: 'cheatlab', style: 'display:none' });
        document.body.append(btn, win);

        // Header (drag handle)
        const status = el('span', { class: 'sub' }, 'not attached');
        const pills = [1, 2, 3].map(n => el('button', { title: 'Step ' + n, onclick: () => showStep(n) }, n));
        const hd = el('div', { class: 'hd' },
            el('div', { style: 'display:flex;align-items:center;min-width:0' },
                el('b', {}, 'Challenge 2: ESP'), el('span', { class: 'steps' }, ...pills)),
            el('div', { style: 'display:flex;align-items:center;gap:6px;min-width:0' }, status,
                el('button', { onclick: () => toggleBig(), title: 'Bigger / smaller' }, '⤢'),
                el('button', { onclick: () => toggle(false), title: 'Minimise' }, '–')));
        const bd = el('div', { class: 'bd' });
        win.append(hd, bd);
        makeDraggable(win, hd);

        // While the mouse is on the lab, "park" the game's mouse in the middle of the screen,
        // otherwise your player keeps running towards the last mouse position while you type.
        // (Godot listens for "pointermove" on window, so we stop those events at the lab window.)
        ['pointermove', 'pointerdown', 'pointerup', 'wheel'].forEach(t => win.addEventListener(t, e => e.stopPropagation()));
        win.addEventListener('pointerenter', () => {
            const canvas = document.getElementById('canvas');
            if (!canvas) return;
            const r = canvas.getBoundingClientRect();
            window.dispatchEvent(new PointerEvent('pointermove', {
                clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, pointerType: 'mouse', isPrimary: true
            }));
        });

        // Keep typing in the lab away from the game
        ['keydown', 'keyup', 'keypress'].forEach(t => win.addEventListener(t, e => e.stopPropagation()));

        // ---------- Step 1 ----------
        const dumpOut = el('pre', { style: 'display:none' });
        const attachBtn = el('button', { class: 'go', onclick: () => { try { attach(MODULE_NAME); } catch (e) { /* noop */ } } }, '① Attach to workshop-game');
        const dumpBtn = el('button', { onclick: () => runDumper() }, '② Run dumper');
        const c1 = el('div', { class: 'card' },
            el('h3', {}, el('span', {}, '1 · Attach and dump offsets'), el('span', { id: 'cl-s1' })),
            el('p', {}, 'A cheat first gets access to the game\'s memory, then grabs the offsets a dumper found. Click the buttons in order.'),
            attachBtn, dumpBtn,
            dumpOut);

        // ---------- Step 2 ----------
        const scanVal = el('input', { type: 'number', style: 'width:90px', placeholder: 'value' });
        const scanInfo = el('div', { class: 'sub' }, SCAN_START);
        const results = el('div', { class: 'mono res' });
        const viewer = el('pre', { style: 'display:none' });
        const conIn = el('input', { style: 'width:100%;box-sizing:border-box', placeholder: 'hex(0x40001234 - me)' });
        const conOut = el('pre', { style: 'display:none' });
        const ansIn = el('input', { style: 'width:80px', placeholder: '0x__' });
        const ansMsg = el('span', {});
        const hint2 = el('div', { class: 'hint' });
        let hits = null;
        scanVal.addEventListener('keydown', e => { if (e.key === 'Enter') doScan(!hits); });
        ansIn.addEventListener('keydown', e => { if (e.key === 'Enter') checkAnswer(); });

        const c2 = el('div', { class: 'card' },
            el('h3', {}, el('span', {}, '2 · Find OFF_SCORE yourself'), el('span', { id: 'cl-s2' })),
            el('p', {}, 'Scan for your score, change it in the game (eat an orb), scan again. Then: offset = address − start of your player (me).'),
            el('div', {}, scanVal,
                el('button', { onclick: () => doScan(true) }, 'First scan'),
                el('button', { onclick: () => doScan(false) }, 'Next scan'),
                el('button', { onclick: () => { hits = null; results.textContent = ''; viewer.style.display = 'none'; scanInfo.textContent = 'Reset.'; } }, 'Reset')),
            scanInfo, results, viewer,
            el('div', { class: 'sub', style: 'margin-top:6px' }, 'Read-only console · me, base, hex(number), game.readInt(address) · Enter to inspect'),
            conIn, conOut,
            el('div', { style: 'margin-top:8px' }, 'OFF_SCORE = ', ansIn, ' ', el('button', { class: 'go', onclick: checkAnswer }, 'Check'), ' ', ansMsg),
            el('div', {},
                el('button', { onclick: () => { hint2.textContent = 'Hint: only one result lives inside your player object (between me and me + 0x40). Use "view" and look for the PLYR tag.'; } }, 'Hint 1'),
                el('button', { onclick: () => { hint2.textContent = 'Hint: in the console type hex(RESULT - me), where RESULT is the address from the results list (the green bytes) — not the PLYR row and not the row start.'; } }, 'Hint 2')),
            hint2);

        function doScan(first) {
            if (!attached) { scanInfo.textContent = 'Attach first (step 1).'; return; }
            const v = Math.trunc(Number(scanVal.value));
            if (scanVal.value === '' || !Number.isFinite(v)) { scanInfo.textContent = 'Enter a number first.'; return; }
            if (!first && !hits) { scanInfo.textContent = 'Do a First scan first.'; return; }
            hits = mem.scan(v, first ? null : hits);
            scanInfo.textContent = `${hits.length} result${hits.length === 1 ? '' : 's'}` + (hits.length > 12 ? ' — change your score and Next scan' : '');
            results.textContent = '';
            hits.slice(0, 12).forEach(a => {
                let val = '?'; try { val = mem.i32(a); } catch (e) { /* noop */ }
                results.append(el('div', {}, `${hex(a)} = ${val}`, el('a', { onclick: () => showMemory(a) }, 'view')));
            });
        }

        function showMemory(addr) {
            const start = (addr - 0x18) & ~0x7;
            viewer.textContent = '';
            viewer.style.display = '';
            for (let row = start; row < start + 0x40; row += 0x08) {
                const line = el('div', {});
                line.append(hex(row) + '  ');
                let ascii = '';
                for (let i = 0; i < 8; i++) {
                    let b = 0; try { b = mem.u8(row + i); } catch (e) { b = -1; }
                    const txt = b < 0 ? '??' : b.toString(16).padStart(2, '0').toUpperCase();
                    const inSel = row + i >= addr && row + i < addr + 4;
                    line.append(inSel ? el('span', { class: 'hl' }, txt) : txt, ' ');
                    ascii += b >= 32 && b < 127 ? String.fromCharCode(b) : '.';
                }
                line.append(' ', ascii.includes('PLYR') || ascii.includes('HUD_') || ascii.includes('NET_')
                    ? el('span', { class: 'tag' }, ascii) : ascii);
                viewer.append(line);
            }
            const rowStart = addr & ~0x7;
            viewer.append(el('div', { class: 'tag', style: 'margin-top:4px' },
                `Green = ${hex(addr)}` + (addr !== rowStart ? `  (row ${hex(rowStart)} + ${addr - rowStart}) — use this address, not the row` : '')));
        }

        conIn.addEventListener('keydown', e => {
            if (e.key !== 'Enter') return;
            conOut.style.display = '';
            const expr = conIn.value.trim();
            try {
                const read = window.WorkshopExpressions.compile(expr, {
                    hex, 'game.readInt':handle.readInt, 'game.readFloat':handle.readFloat,
                    'game.readByte':handle.readByte, 'game.readPtr':handle.readPtr,
                    'game.readString':address => handle.readString(address)
                });
                const r = read({base:mem.moduleBase, me:myPlayerAddress(), ...offsetsForScope()});
                conOut.textContent = `> ${expr}\n${typeof r === 'number' ? `${r}  (${hex(r)})` : String(r)}`;
            } catch (err) {
                conOut.textContent = `> ${expr}\n${friendlyError(err)}`;
            }
        });

        function checkAnswer() {
            const raw = ansIn.value.trim();
            const v = raw.toLowerCase().startsWith('0x') ? parseInt(raw, 16) : Number(raw);
            if (!Number.isFinite(v)) { ansMsg.className = 'err'; ansMsg.textContent = 'Enter a number like 0x10'; return; }
            if (v === mem.layout.SCORE) {
                lab.offScore = v;
                ansMsg.className = 'ok'; ansMsg.textContent = '✓ OFF_SCORE unlocked. Next step joins your class at 0 points.';
                reportStep(2);
            } else {
                ansMsg.className = 'err'; ansMsg.textContent = '✗ not the score offset (yet)';
            }
        }

        // Each student builds the same workshop example, one blank at a time.
        const tasks = [
            { name: 'List', prompt: 'Which name from your dump points to the player list?',
              answer: 'OFF_ENTITY_LIST', hint: 'Look for the row labelled “ptr to player list” in Step 1.' },
            { name: 'Entry', prompt: 'The workshop stores one 64-bit entry per player. How many bytes separate two entries?',
              answer: '8', hint: 'One byte holds 8 bits. Divide 64 by 8.' },
            { name: 'Score', prompt: 'Use the name you unlocked in Step 2 to read the other player’s score.',
              answer: 'OFF_SCORE', hint: 'Use the same name as the myScore line.' },
            { name: 'Line', prompt: 'Which drawing function connects you to the other player?',
              answer: 'lineTo', hint: 'Choose between box, text and lineTo. Enter just the name.' }
        ];
        const source = ESP_TEMPLATE.split('___');
        const answers = tasks.map(() => '');
        let part = 0, unlocked = 0;
        const guide = el('div', { class: 'guide' });
        const tabs = [...tasks.map(t => t.name), 'Play'].map((name, i) =>
            el('button', { onclick: () => selectPart(i) }, (i + 1) + ' · ' + name));
        guide.append(...tabs);
        const prompt = el('p', {});
        const snippet = el('pre', { class: 'snippet' });
        const answer = el('input', { spellcheck: 'false', autocomplete: 'off', 'aria-label': 'Fill in the blank' });
        const espMsg = el('div', { class: 'sub' });
        const hint3 = el('div', { class: 'hint' });
        const actions = el('div', {});
        bonus = window.createEspWorkshop({el,overlay,
            play: (enabled, stayOpen=false) => {
                if (enabled) lab.running=true;
                else stopOverlay();
                if (!stayOpen) toggle(false);
            },
            resize: welcome => {
                win.classList.toggle('welcome-mode',welcome);
                bd.scrollTop=0;
            },
            discovery: () => GameNet.sendLabProgress(3,lab.round,'archive')
        });
        ui.unlockBonus = () => {
            btn.textContent='ESP · Play (F2)';
            saveGuide();
        };
        ui.level = n => {
            if (!n) return;
            const {speed,points}=window.EspRewards;
            const caption='Lv '+n+' · '+speed(n).toFixed(1)+'× speed · '+points(n)+'× orbs (F2)';
            if (btn.textContent!==caption) btn.textContent=caption;
        };
        const c3 = el('div', { class: 'card' },
            el('h3', {}, el('span', {}, '3 · Build the ESP · Multiplayer'), el('span', { id: 'cl-s3' })),
            guide, prompt, snippet, actions, bonus.panel, espMsg, hint3);

        function stopOverlay() {
            lab.running = false;
            lab.espFrames = 0;
        }
        function syncLive() {
            lab.live = lab.enabled && view === 3 && part === tasks.length;
            win.classList.toggle('finale',lab.live);
            if (!lab.live) { stopOverlay(); bonus.show(false); }
            board.hide();
        }
        function selectPart(i) {
            if (i > unlocked) return;
            part = i;
            saveGuide();
            syncLive();
            renderGuide();
        }
        // Keep only completed steps for this tab and round. A reload never starts drawing.
        function saveGuide() {
            try {
                sessionStorage.setItem('workshop.esp', JSON.stringify({round:lab.round, part, unlocked, done:lab.step===3}));
            } catch { /* Storage may be disabled in a classroom browser. */ }
        }
        ui.restoreGuide = (testing = false) => {
            let saved;
            if (testing) saved = {round:lab.round, part:tasks.length, unlocked:tasks.length, done:true};
            else try { saved = JSON.parse(sessionStorage.getItem('workshop.esp')); } catch { return; }
            if (!saved || saved.round !== lab.round || (!testing && lab.dumperVersion < mem.version) ||
                !Number.isInteger(saved.unlocked) || saved.unlocked < 0 || saved.unlocked > tasks.length ||
                !Number.isInteger(saved.part) || saved.part < 0 || saved.part > saved.unlocked) return;
            attach(MODULE_NAME);
            runDumper(testing);
            ansIn.value = hex(mem.layout.SCORE);
            checkAnswer();
            unlocked = saved.unlocked;
            part = saved.part;
            for (let i = 0; i < unlocked; i++) answers[i] = tasks[i].answer;
            showStep(3);
            if (saved.done && unlocked===tasks.length) reportStep(3);
            if (testing) {
                lab.running=true;
                toggle(true);
                bd.scrollTop=0;
            }
        };
        function checkPart() {
            if (part < unlocked) return selectPart(part + 1);
            const task = tasks[part];
            if (answer.value.trim() !== task.answer) {
                ui.espStatus('Try again. Check the spelling and capital letters, or use Hint.', true);
                answer.focus();
                return;
            }
            answers[part] = task.answer;
            unlocked++;
            saveGuide();
            renderGuide();
            ui.espStatus('✓ Correct. This line is saved.', false);
        }
        answer.addEventListener('input', () => { answers[part] = answer.value; });
        answer.addEventListener('keydown', e => { if (e.key === 'Enter') checkPart(); });

        function renderGuide() {
            tabs.forEach((tab, i) => {
                tab.disabled = i > unlocked;
                tab.setAttribute('aria-current', i === part ? 'step' : 'false');
            });
            hint3.textContent = '';
            ui.espStatus('', false);
            actions.replaceChildren();
            bonus.show(lab.live);
            if (lab.live) { bonus.snapshot(mem.lastState,mem.myId); return; }
            const task = tasks[part];
            const done = part < unlocked;
            prompt.textContent = task.prompt;
            answer.value = answers[part];
            answer.readOnly = done;
            // Keep previous lines for context. Leave future blanks out of view.
            const before = source.slice(0, part + 1).map((s, i) => s + (i < part ? answers[i] : '')).join('');
            snippet.replaceChildren(before, answer, source[part + 1].split('\n')[0]);
            actions.append(el('button', { class: 'go', onclick: checkPart },
                done ? (part === tasks.length - 1 ? 'Try it live →' : 'Next step →') : 'Check answer'),
                el('button', { onclick: () => { hint3.textContent = task.hint; } }, 'Hint'));
        }

        // One step at a time, with a "Next step" button once a step is done
        const cards = [c1, c2, c3];
        const nextBtns = cards.map((card, i) => {
            if (i === 2) return null;
            const b = el('button', { class: 'go next', style: 'display:none', onclick: () => showStep(i + 2) }, 'Next step →');
            card.append(b);
            return b;
        });
        bd.append(c1, c2, c3);
        let view = 1;

        function showStep(n) {
            if (lab.step < n - 1) return;          // locked
            if (n === 3 && !lab.joined) {
                lab.joined = true;
                GameNet.sendLabProgress(2, lab.round);
            }
            view = n;
            syncLive();
            if (n === 3) { saveGuide(); renderGuide(); }
            ui.refreshSteps();
        }

        function runDumper(testing = false) {
            if (!attached) { dumpOut.style.display = ''; dumpOut.textContent = 'Attach to the game first.'; return; }
            const v = testing === true ? mem.version : Math.min(lab.dumperVersion, mem.version);
            const d = layoutFor(v, LAYOUT_SEED);
            lab.dumpedLayout = d;
            const stale = v < mem.version;
            dumpOut.style.display = '';
            const line = (name, v, note) => `${name.padEnd(17)}= ${String(v).padEnd(7)}// ${note}`;
            dumpOut.textContent = [
                `// offsets — dumped from ${MODULE_NAME} build v${v}`,
                ...(stale ? [`// WARNING: game is now v${mem.version}. Dumper update not out yet!`] : []),
                line('OFF_LOCAL_PLAYER', hex(d.LOCAL_PLAYER), 'base + this -> ptr to your player'),
                line('OFF_ENTITY_LIST', hex(d.ENTITY_LIST), 'base + this -> ptr to player list'),
                line('OFF_CAMERA', hex(d.CAMERA), 'base + this -> camera x, y, zoom'),
                line('OFF_POS_X', hex(d.POS_X), 'player + this -> x (float)'),
                line('OFF_POS_Y', hex(d.POS_Y), 'player + this -> y (float)'),
                line('OFF_CODE', hex(d.CODE), 'player + this -> code (2 chars)'),
                line('OFF_SCORE', '???', 'not found — step 2!')
            ].join('\n');
            if (!stale) reportStep(1);
        }

        ui.refreshHeader = () => {
            attachBtn.textContent = attached ? '✓ Attached to workshop-game' : '① Attach to workshop-game';
            attachBtn.className = attached ? '' : 'go';
            dumpBtn.className = attached ? 'go' : '';
            status.textContent = attached
                ? `attached · base ${hex(mem.moduleBase)} · v${mem.version}`
                : 'not attached';
        };
        ui.refreshSteps = () => {
            cards.forEach((card, i) => {
                const n = i + 1;
                const done = lab.step >= n;
                const unlocked = lab.step >= n - 1;
                card.classList.toggle('shown', n === view);
                card.classList.toggle('active', !done);
                document.getElementById('cl-s' + n).innerHTML = done ? '<span class="ok">✓ done</span>' : '';
                if (nextBtns[i]) nextBtns[i].style.display = done ? '' : 'none';
                pills[i].className = [done ? 'done' : '', n === view ? 'cur' : '', unlocked ? '' : 'locked'].join(' ');
                pills[i].textContent = done ? '✓' : n;
            });
        };

        let big = false;
        function toggleBig() {
            big = !big;
            win.style.width = big ? 'min(1000px, 96vw)' : 'min(540px, 95vw)';
            win.style.height = big ? '90vh' : 'auto';
            fitPanel();
        }
        function fitPanel() {
            const r = win.getBoundingClientRect();
            if (r.right > window.innerWidth) win.style.left = Math.max(0, window.innerWidth - r.width - 10) + 'px';
            if (r.bottom > window.innerHeight) win.style.top = Math.max(0, window.innerHeight - r.height - 10) + 'px';
        }
        if (window.ResizeObserver) new window.ResizeObserver(fitPanel).observe(win);
        window.addEventListener('resize', fitPanel);
        ui.espStatus = (msg, isErr) => {
            if (espMsg.textContent === msg) return;
            espMsg.className = isErr ? 'err' : 'sub';
            espMsg.textContent = msg;
        };
        ui.resetLesson = () => {
            bonus.reset(lab.round);
            btn.textContent='Challenge 2: ESP (F2)';
            attached = false;
            lab.step = part = unlocked = 0;
            lab.joined = false;
            lab.dumpedLayout = lab.offScore = undefined;
            answers.fill('');
            hits = null;
            scanVal.value = ansIn.value = conIn.value = '';
            results.textContent = hint2.textContent = ansMsg.textContent = '';
            scanInfo.textContent = SCAN_START;
            dumpOut.style.display = viewer.style.display = conOut.style.display = 'none';
            showStep(1);
            ui.refreshHeader();
        };
        ui.onPatched = version => {
            dumpOut.style.display = '';
            dumpOut.textContent = `Game patched to v${version}. Attach and run the updated dumper again.`;
        };
        ui.setEnabled = on => {
            btn.style.display = on ? '' : 'none';
            if (!on) { win.style.display = 'none'; syncLive(); }
        };
        ui.openLesson = () => toggle(true);

        function toggle(force) {
            if (!lab.enabled) return;
            const show = force === undefined ? win.style.display === 'none' : force;
            win.style.display = show ? '' : 'none';
            btn.style.display = show ? 'none' : '';
            if (show && !win.dataset.placed) {
                win.dataset.placed = '1';
                win.style.left = Math.max(0, window.innerWidth - win.getBoundingClientRect().width - 20) + 'px';
            }
            ui.refreshHeader();
        }
        window.addEventListener('keydown', e => { if (e.key === 'F2') { e.preventDefault(); toggle(); } }, true);

        setInterval(ui.refreshHeader, 1000);
        ui.refreshSteps();
    }

    function makeDraggable(win, handleEl) {
        let dx = 0, dy = 0, dragging = false;
        handleEl.addEventListener('mousedown', e => {
            if (e.target.tagName === 'BUTTON') return;
            dragging = true;
            const r = win.getBoundingClientRect();
            dx = e.clientX - r.left; dy = e.clientY - r.top;
            e.preventDefault();
        });
        window.addEventListener('mousemove', e => {
            if (!dragging) return;
            win.style.left = Math.max(0, Math.min(window.innerWidth - 60, e.clientX - dx)) + 'px';
            win.style.top = Math.max(0, Math.min(window.innerHeight - 30, e.clientY - dy)) + 'px';
            win.style.right = 'auto';
        });
        window.addEventListener('mouseup', () => { dragging = false; });
    }

    // ------------------------------------------------------------------
    // Boot
    // ------------------------------------------------------------------
    function boot() {
        overlay.init();
        buildUi();
        if (window.GameNet && GameNet.onMessage) GameNet.onMessage(onServerMessage);
        requestAnimationFrame(frame);
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
})();
