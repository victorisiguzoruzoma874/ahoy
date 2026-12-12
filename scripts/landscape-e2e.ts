/** The island landscape in the real game (Development Update 04): headless Chrome (software GL) + real server + Vite.
 * Run: npx tsx scripts/landscape-e2e.ts [outDir] [--islands=id,id] [--quality=low|medium|high] [--times=0.5,0.764] [--w=800 --h=450]
 *
 * Starts a voyage, takes a deck view at each time of day (the islands and the mountain ranges on the horizon), then for every
 * island puts the player ashore inland of the village and WALKS (server movement, the real collision) across the island past
 * its centre in three legs, with a screenshot and the frame's triangle / draw-call count at the end of each leg. Finally it
 * asks the server where every sea creature is and checks none is over dry ground.
 * Writes <outDir>/<shot>.jpg and results.json. Ports: game 8852, Vite 5452, CDP 9352, control 8862. */
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import type { WebSocket as WS } from 'ws';

const GAME_PORT = 8852, VITE_PORT = 5452, CDP_PORT = 9352, CTL_PORT = 8862;

if (process.argv.includes('--fixture-server')) {
  assert(process.env.PORT === String(GAME_PORT) && process.env.AHOY_LANDSCAPE_FIXTURE === '1', 'Fixture child only');
  const { game } = await import('../packages/server/src/index.ts');
  const { jumpOverboard } = await import('../packages/server/src/world/swimmers.ts');
  const shared = await import('../packages/shared/src/index.ts');
  const ship = () => [...game.world.ships.values()].find(s => !s.isNpc);
  const me = () => ship()?.crew[0];
  createServer((req, res) => {
    const u = new URL(req.url!, 'http://x'), q = (k: string) => Number(u.searchParams.get(k));
    let out: unknown = { ok: true };
    try {
      if (u.pathname === '/ashore') {
        const s = ship()!, c = me()!;
        // The ship waits at anchor off the shore (sx, sz) if given: left on dry land it would run aground and sink.
        const sx = u.searchParams.has('sx') ? q('sx') : q('x'), sz = u.searchParams.has('sz') ? q('sz') : q('z');
        s.x = sx; s.z = sz; s.speed = 0; s.sail = 0;
        if (!game.world.swimmers.has(c.playerId)) jumpOverboard(game.world, s, c, { x: q('x'), z: q('z') });
        const sw = game.world.swimmers.get(c.playerId)!;
        sw.state.x = q('x'); sw.state.z = q('z'); sw.ashore = true; sw.dir = { x: 0, z: 0 };
      } else if (u.pathname === '/dir') {
        const sw = game.world.swimmers.get(me()!.playerId)!; sw.dir = { x: q('x'), z: q('z') };
      } else if (u.pathname === '/where') {
        const pid = me()?.playerId, sw = pid ? game.world.swimmers.get(pid) : undefined;
        const cave = sw ? shared.caveAt(sw.state.x, sw.state.z) : null;
        out = { pid, x: sw?.state.x, z: sw?.state.z, hp: sw?.state.hp, cave: cave?.id ?? null, items: pid ? game.land.progress(pid).items : {}, gold: pid ? game.store.get(pid)?.gold : 0 };
      } else if (u.pathname === '/fish') {
        // Every sea creature the server would place (shared.creaturesNear, the same list divers and the client get) round
        // every island's shoreline, over a minute of game time, with the ground height under it (must be under water).
        const all: { x: number; z: number; ground: number; species: string }[] = [];
        for (const d of shared.ISLANDS) for (let a = 0; a < 24; a++) {
          const th = (a / 24) * Math.PI * 2, r = shared.shoreRadius(d, th);
          for (const k of [0.9, 1.05, 1.3]) for (const t of [0, 20, 40, 60]) {
            for (const c of shared.creaturesNear(d.x + Math.cos(th) * r * k, d.z + Math.sin(th) * r * k, t, 40)) all.push({ x: c.x, z: c.z, ground: shared.groundY(c.x, c.z), species: c.species });
          }
        }
        out = all;
      } else if (u.pathname === '/islands') {
        out = shared.ISLANDS.map(d => {
          const lay = shared.islandLayout(d);
          return { id: d.id, x: d.x, z: d.z, radius: d.radius, peak: d.peak, village: lay.settlements.find(s => s.kind === 'village'), pois: lay.pois.map(p => ({ kind: p.kind, x: p.x, z: p.z })) };
        });
      } else if (u.pathname === '/caves') {
        out = shared.allCaves().map(c => ({ id: c.id, x: c.x, z: c.z, yaw: c.yaw, enter: c.enter, outside: c.outside, nodes: c.nodes, edges: c.edges, containers: c.containers.map(k => ({ id: k.id, x: k.x, z: k.z, tier: k.tier, kind: k.kind })), snakes: c.snakes, creatures: c.creatures.map(k => ({ kind: k.kind, x: k.x, z: k.z })) }));
      } else if (u.pathname === '/npc') {
        const n = shared.SALTBORN_NPCS.find(n => n.id === u.searchParams.get('id'))!; out = shared.npcPosition(n);
      }
    } catch (e) { out = { error: String(e) }; }
    res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(out));
  }).listen(CTL_PORT, '127.0.0.1');
} else {
  await main();
}

async function main() {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const positional = process.argv.slice(2).filter(a => !a.startsWith('--'));
  const out = resolve(positional[0] ?? join(root, 'work/landscape-e2e'));
  mkdirSync(out, { recursive: true });
  const opt = (k: string, d: string) => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
    const require = createRequire(new URL('../packages/server/package.json', import.meta.url));
  const WebSocket = require('ws') as typeof WS;
  const children: ChildProcess[] = [], sockets: WS[] = [];
  const logs: string[] = [], errors: string[] = [];
  const results: Record<string, unknown> = {};
  const dialogues: string[] = [];
  let stopping = false;

  function child(exe: string, args: string[], env = process.env, cwd = root) {
    const proc = spawn(exe, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    children.push(proc);
    proc.on('error', e => logs.push(String(e)));
    for (const s of [proc.stdout, proc.stderr]) s?.on('data', b => { logs.push(b.toString()); if (logs.length > 400) logs.shift(); });
    return proc;
  }
  async function until(test: () => Promise<boolean>, label: string, timeout = 30000) {
    const end = Date.now() + timeout;
    while (!stopping && Date.now() < end) {
      if (await test().catch(() => false)) return;
      if (children.some(p => p.exitCode !== null)) throw new Error(`Child exited during ${label}: ${logs.join('').slice(-3000)}`);
      await delay(150);
    }
    throw new Error(`Timed out: ${label}`);
  }
  const ctl = async (path: string) => (await fetch(`http://127.0.0.1:${CTL_PORT}${path}`)).json() as Promise<any>;
  class CDP {
    ws: WS; id = 0; faction?: string; inVoyage = false;
    pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
    constructor(url: string, readonly label: string) {
      this.ws = new WebSocket(url); sockets.push(this.ws);
      this.ws.on('error', e => errors.push(`${label}: transport ${e.message}`));
      this.ws.on('message', raw => {
        const m = JSON.parse(raw.toString());
        if (m.id) { const p = this.pending.get(m.id); if (p) { clearTimeout(p.timer); this.pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); } }
        if (m.method === 'Runtime.exceptionThrown') errors.push(`${label}: ${JSON.stringify(m.params.exceptionDetails).slice(0, 700)}`);
        if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(`${label}: ${JSON.stringify(m.params.args).slice(0, 500)}`);
        if (m.method === 'Network.webSocketFrameReceived') {
          try {
            const msg = JSON.parse(m.params.response.payloadData);
            if (msg.t === 'profile' || msg.t === 'welcome') this.faction = msg.profile.faction ?? undefined;
            if (msg.t === 'voyage_start') this.inVoyage = true;
            if (msg.t === 'dialogue' && msg.view?.text) dialogues.push(msg.view.text);
          } catch { /* not JSON */ }
        }
      });
    }
    async ready() { await until(async () => this.ws.readyState === WebSocket.OPEN, `${this.label} CDP open`); }
    call(method: string, params: object = {}, timeout = 20000): Promise<any> {
      const id = ++this.id;
      return new Promise((res, rej) => {
        const timer = setTimeout(() => { this.pending.delete(id); rej(new Error(`CDP timeout ${method}`)); }, timeout);
        this.pending.set(id, { resolve: res, reject: rej, timer }); this.ws.send(JSON.stringify({ id, method, params }));
      });
    }
    async evaluate(expression: string) {
      const r = await this.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, 30000);
      if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 1500));
      return r.result.value;
    }
    async click(text: string, index = 0) {
      const sel = `Array.from(document.querySelectorAll('button')).filter(b => !b.disabled && b.getClientRects().length && b.textContent.trim().startsWith(${JSON.stringify(text)}))[${index}]`;
      await until(async () => !!await this.evaluate(`!!(${sel})`), `button ${text}`, 150000);
      const box = await this.evaluate(`(() => { const b = ${sel}; b.scrollIntoView({block:'center'}); const r = b.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`);
      await this.call('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...box });
      await this.call('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...box });
    }
    async key(code: string, key: string) {
      await this.call('Input.dispatchKeyEvent', { type: 'keyDown', code, key, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0) });
      await this.call('Input.dispatchKeyEvent', { type: 'keyUp', code, key, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0) });
    }
    async shot(name: string) {
      const full = await this.call('Page.captureScreenshot', { format: 'jpeg', quality: 80 }, 500000);
      writeFileSync(join(out, `${name}.jpg`), Buffer.from(full.data, 'base64'));
      console.log(`  shot ${name}`);
    }
  }
  async function stop() {
    if (stopping) return; stopping = true;
    for (const s of sockets) s.terminate();
    for (const p of children.reverse()) { if (p.exitCode !== null || !p.pid) continue; p.kill('SIGTERM'); await delay(300); if (p.exitCode === null) p.kill('SIGKILL'); }
  }
  process.once('SIGINT', () => { void stop().then(() => process.exit(1)); });
  const watchdog = setTimeout(() => { console.error('Watchdog: aborting'); void stop().then(() => process.exit(1)); }, 3500000);
  try {
    for (const port of [GAME_PORT, VITE_PORT, CDP_PORT, CTL_PORT]) {
      let busy = false;
      try { await fetch(`http://127.0.0.1:${port}`, { signal: AbortSignal.timeout(500) }); busy = true; } catch { /* free */ }
      assert(!busy, `Port ${port} already in use`);
    }
    const env = { ...process.env, PORT: String(GAME_PORT), AHOY_DATA_DIR: join(out, 'data'), AHOY_PERSIST: '', AHOY_WAR_SECONDS: '', AHOY_LANDSCAPE_FIXTURE: '1' };
    child(process.execPath, ['--import', 'tsx', 'scripts/landscape-e2e.ts', '--fixture-server'], env);
    child(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', String(VITE_PORT), '--strictPort'], process.env, join(root, 'packages/client'));
    child(process.env.CHROME_PATH ?? '/home/codespace/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome', [
      '--headless=new', `--remote-debugging-port=${CDP_PORT}`, '--remote-debugging-address=127.0.0.1', '--no-sandbox',
      '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--in-process-gpu', '--no-first-run', '--no-default-browser-check',
      '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
      `--user-data-dir=${join(out, 'chrome')}`, 'about:blank',
    ]);
    await until(async () => (await fetch(`http://127.0.0.1:${GAME_PORT}/health`)).ok && (await fetch(`http://127.0.0.1:${VITE_PORT}`)).ok && (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).ok && (await fetch(`http://127.0.0.1:${CTL_PORT}/islands`)).ok, 'services ready', 90000);
    const version = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).json() as { webSocketDebuggerUrl: string };
    const browser = new CDP(version.webSocketDebuggerUrl, 'browser'); await browser.ready();
    const ctx = await browser.call('Target.createBrowserContext');
    const target = await browser.call('Target.createTarget', { url: 'about:blank', browserContextId: ctx.browserContextId });
    const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json() as { id: string; webSocketDebuggerUrl: string }[];
    const page = new CDP(targets.find(t => t.id === target.targetId)!.webSocketDebuggerUrl, 'page'); await page.ready();
    await page.call('Runtime.enable'); await page.call('Network.enable'); await page.call('Page.enable');
    await page.call('Emulation.setDeviceMetricsOverride', { width: Number(opt('w', '800')), height: Number(opt('h', '450')), deviceScaleFactor: 1, mobile: false });
    await page.call('Page.addScriptToEvaluateOnNewDocument', { source: `window.__ahoyNoAutoQuality=true;localStorage.setItem('ahoy.name','Wanderer');localStorage.setItem('ahoy.settings',JSON.stringify({quality:'${opt('quality', 'high')}',muted:true,tutorialPromptDismissed:true}));` });
    await page.call('Page.navigate', { url: `http://127.0.0.1:${VITE_PORT}/?server=ws://localhost:${GAME_PORT}&autoquality=0&ahoy-debug-characters=on` });
    await page.click('Pledge', 0); await page.click('Join ');
    await until(async () => !!page.faction, 'faction acknowledged');
    await delay(8000);
    await page.click('Launch');
    await until(async () => page.inVoyage, 'voyage start', 60000);
    await delay(4000);
    const hideUi = (on: boolean) => page.evaluate(`for (const id of ['ui','tutorial']) { const e = document.getElementById(id); if (e) e.style.visibility = ${on ? "'hidden'" : "''"}; } true`);
    const islands = await ctl('/islands') as any[];
    const only = opt('islands', '').split(',').filter(Boolean);
    const times = opt('times', '0.5,0.764').split(',').map(Number);
    const setTime = (tod: number) => page.evaluate(`(window.__ahoyAtmo?.set?.({ tod: ${tod}, weather: 'clear', instant: true }), true)`);
    /** Frame stats from the renderer (triangles, draw calls) and the client's FPS, if exposed. */
    // Sum every pass of one whole frame (main view, shadows, post): three resets the counters per render() otherwise.
    const stats = () => page.evaluate(`new Promise(res => { const r = window.__ahoyRenderer; if (!r) return res({ tris: null, calls: null });
      r.info.autoReset = false; r.info.reset();
      requestAnimationFrame(() => requestAnimationFrame(() => { const i = r.info.render; const o = { tris: i.triangles, calls: i.calls }; r.info.autoReset = true; res(o); })); })`);
    const walk = async (tx: number, tz: number, within: number, maxMs: number) => {
      const end = Date.now() + maxMs;
      while (Date.now() < end) {
        const w = await ctl('/where');
        const dx = tx - w.x, dz = tz - w.z, d = Math.hypot(dx, dz);
        if (d < within) break;
        await ctl(`/dir?x=${dx / d}&z=${dz / d}`); await delay(120);
      }
      await ctl('/dir?x=0&z=0'); return ctl('/where');
    };
    // At sea first: the expanded islands and the mountain ranges from the deck, at each time of day.
    hideUi(true);
    for (const tod of times) { await setTime(tod); await delay(2500); await page.shot(`sea-${tod}`); }
    for (const isl of islands.filter((i: any) => !only.length || only.includes(i.id))) {
      const r: Record<string, unknown> = {};
      // Ashore on the inland side of the village, then walk across the island toward (and past) its centre.
      const v = isl.village ?? { x: isl.x, z: isl.z };
      const ang = Math.atan2(v.z - isl.z, v.x - isl.x);
      const sx = isl.x + Math.cos(ang) * isl.radius * 0.62, sz = isl.z + Math.sin(ang) * isl.radius * 0.62;
      const anchor = { x: isl.x + Math.cos(ang) * isl.radius * 1.7, z: isl.z + Math.sin(ang) * isl.radius * 1.7 };
      await ctl(`/ashore?x=${sx}&z=${sz}&sx=${anchor.x}&sz=${anchor.z}`);
      await delay(2500);
      const p0 = await ctl('/where');
      const far = { x: isl.x - Math.cos(ang) * isl.radius * 0.4, z: isl.z - Math.sin(ang) * isl.radius * 0.4 };
      const legs: { x: number; z: number }[] = [];
      for (let k = 1; k <= 3; k++) legs.push({ x: p0.x + (far.x - p0.x) * k / 3, z: p0.z + (far.z - p0.z) * k / 3 });
      const reached: number[] = [];
      for (const [i, leg] of legs.entries()) {
        const w = await walk(leg.x, leg.z, 3, 45000);
        reached.push(Math.round(Math.hypot(w.x - leg.x, w.z - leg.z)));
        await setTime(times[i % times.length]); await delay(2500);
        await page.shot(`${isl.id}-${i + 1}-t${times[i % times.length]}`);
        (r.frames ??= [] as unknown[]) as unknown[];
        (r.frames as unknown[]).push({ leg: i + 1, ...(await stats()) });
      }
      r.walkedTo = reached;
      r.distance = Math.round(Math.hypot(far.x - p0.x, far.z - p0.z));
      results[isl.id] = r;
      console.log('  ', isl.id, JSON.stringify(r));
    }
    // Sea life must be in the water.
    const fish = await ctl('/fish') as { x: number; z: number; ground: number }[];
    const dry = fish.filter(f => f.ground > -0.3);
    assert(fish.length > 50, 'expected sea creatures round the islands');
    assert.equal(dry.length, 0, 'sea creatures over dry ground');
    results.fish = { total: fish.length, onLand: dry.length, sample: dry.slice(0, 5) };
    console.log('   fish', JSON.stringify(results.fish));
    writeFileSync(join(out, 'results.json'), JSON.stringify({ results, dialogues }, null, 1));
    assert.equal(errors.length, 0, errors.join('\n'));
    console.log('No console errors');
  } catch (e) { console.error('FAIL landscape-e2e:', e); process.exitCode = 1; }
  finally {
    writeFileSync(join(out, 'results.json'), JSON.stringify({ results, dialogues, errors }, null, 1));
    writeFileSync(join(out, 'process.log'), logs.join(''));
    console.log(`Output: ${out}`);
    clearTimeout(watchdog); await stop();
  }
}
