/** Island caves in the real game: headless Chrome (software GL) + real server + Vite.
 * Run: npx tsx scripts/cave-e2e.ts [outDir] [--caves=id,id] [--all] [--size=WxH] [--shots-only]
 *
 * The --fixture-server child imports the normal server entry and, ONLY in this process, exposes a tiny control port that
 *  - puts the player ashore at a point (the same swimmer record a real disembark makes),
 *  - sets the walk direction (what the client's movement input sends), and reports position / inventory.
 * Everything else is the real game: the server's movement, cave collision and entrance crossing, the snapshot, the client's
 * cave rendering, the fade, the interaction prompt and the F key, and the quest/reward messages.
 * Writes <outDir>/<shot>.png and results.json. Ports: game 8851, Vite 5451, CDP 9351, control 8861. */
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import type { WebSocket as WS } from 'ws';

const GAME_PORT = 8851, VITE_PORT = 5451, CDP_PORT = 9351, CTL_PORT = 8861;

if (process.argv.includes('--fixture-server')) {
  assert(process.env.PORT === String(GAME_PORT) && process.env.AHOY_CAVE_FIXTURE === '1', 'Fixture child only');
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
        s.x = q('x'); s.z = q('z'); s.speed = 0; s.sail = 0;
        if (!game.world.swimmers.has(c.playerId)) jumpOverboard(game.world, s, c, { x: q('x'), z: q('z') });
        const sw = game.world.swimmers.get(c.playerId)!;
        sw.state.x = q('x'); sw.state.z = q('z'); sw.ashore = true; sw.dir = { x: 0, z: 0 };
      } else if (u.pathname === '/dir') {
        const sw = game.world.swimmers.get(me()!.playerId)!; sw.dir = { x: q('x'), z: q('z') };
      } else if (u.pathname === '/where') {
        const pid = me()?.playerId, sw = pid ? game.world.swimmers.get(pid) : undefined;
        const cave = sw ? shared.caveAt(sw.state.x, sw.state.z) : null;
        out = { pid, x: sw?.state.x, z: sw?.state.z, hp: sw?.state.hp, cave: cave?.id ?? null, items: pid ? game.land.progress(pid).items : {}, gold: pid ? game.store.get(pid)?.gold : 0 };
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
  const out = resolve(positional[0] ?? join(root, 'work/cave-e2e'));
  mkdirSync(out, { recursive: true });
  const opt = (k: string, d: string) => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
  const only = opt('caves', '').split(',').filter(Boolean), shotsOnly = process.argv.includes('--shots-only');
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
    const env = { ...process.env, PORT: String(GAME_PORT), AHOY_DATA_DIR: join(out, 'data'), AHOY_PERSIST: '', AHOY_WAR_SECONDS: '', AHOY_CAVE_FIXTURE: '1' };
    child(process.execPath, ['--import', 'tsx', 'scripts/cave-e2e.ts', '--fixture-server'], env);
    child(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', String(VITE_PORT), '--strictPort'], process.env, join(root, 'packages/client'));
    child(process.env.CHROME_PATH ?? '/home/codespace/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome', [
      '--headless=new', `--remote-debugging-port=${CDP_PORT}`, '--remote-debugging-address=127.0.0.1', '--no-sandbox',
      '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--in-process-gpu', '--no-first-run', '--no-default-browser-check',
      '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
      `--user-data-dir=${join(out, 'chrome')}`, 'about:blank',
    ]);
    await until(async () => (await fetch(`http://127.0.0.1:${GAME_PORT}/health`)).ok && (await fetch(`http://127.0.0.1:${VITE_PORT}`)).ok && (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).ok && (await fetch(`http://127.0.0.1:${CTL_PORT}/caves`)).ok, 'services ready', 90000);
    const version = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).json() as { webSocketDebuggerUrl: string };
    const browser = new CDP(version.webSocketDebuggerUrl, 'browser'); await browser.ready();
    const ctx = await browser.call('Target.createBrowserContext');
    const target = await browser.call('Target.createTarget', { url: 'about:blank', browserContextId: ctx.browserContextId });
    const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json() as { id: string; webSocketDebuggerUrl: string }[];
    const page = new CDP(targets.find(t => t.id === target.targetId)!.webSocketDebuggerUrl, 'page'); await page.ready();
    await page.call('Runtime.enable'); await page.call('Network.enable'); await page.call('Page.enable');
    const [vw, vh] = opt('size', '560x350').split('x').map(Number) as [number, number];
    await page.call('Emulation.setDeviceMetricsOverride', { width: vw, height: vh, deviceScaleFactor: 1, mobile: false });
    await page.call('Page.addScriptToEvaluateOnNewDocument', { source: `window.__ahoyNoAutoQuality=true;localStorage.setItem('ahoy.name','Spelunker');localStorage.setItem('ahoy.settings',JSON.stringify({quality:'low',muted:true,tutorialPromptDismissed:true}));` });
    await page.call('Page.navigate', { url: `http://127.0.0.1:${VITE_PORT}/?server=ws://localhost:${GAME_PORT}&autoquality=0` });
    await page.click('Pledge', 0); await page.click('Join ');
    await until(async () => !!page.faction, 'faction acknowledged');
    await delay(8000);
    await page.click('Launch');
    await until(async () => page.inVoyage, 'voyage start', 60000);
    await delay(4000);
    const hideUi = (on: boolean) => page.evaluate(`for (const id of ['ui','tutorial']) { const e = document.getElementById(id); if (e) e.style.visibility = ${on ? "'hidden'" : "''"}; } true`);
    const caves = await ctl('/caves') as any[];
    const pick = only.length ? caves.filter(c => only.includes(c.id)) : process.argv.includes('--all') ? caves : caves.filter(c => ['saltborn_cay.dune_cave', 'sleepers_isle.echo_hollow', 'rumour_rock.whisper_cave'].includes(c.id));

    /** Walk (server-side movement) toward a point until `done()`; steering is what the client's input would send. */
    const walk = async (tx: number, tz: number, within: number, maxMs: number, stop?: (w: any) => boolean) => {
      const end = Date.now() + maxMs;
      while (Date.now() < end) {
        const w = await ctl('/where');
        if (stop?.(w)) { await ctl('/dir?x=0&z=0'); return w; }
        const dx = tx - w.x, dz = tz - w.z, d = Math.hypot(dx, dz);
        if (d < within) { await ctl('/dir?x=0&z=0'); return w; }
        await ctl(`/dir?x=${dx / d}&z=${dz / d}`); await delay(120);
      }
      await ctl('/dir?x=0&z=0'); return ctl('/where');
    };
    const pathTo = (c: any, target: number): number[] => {
      const prev = new Map<number, number>([[0, -1]]), q = [0];
      while (q.length) { const n = q.shift()!; for (const [a, b] of c.edges) for (const [u, v] of [[a, b], [b, a]]) if (u === n && !prev.has(v)) { prev.set(v, n); q.push(v); } }
      const o: number[] = []; for (let n = target; n !== -1; n = prev.get(n)!) o.unshift(n); return o;
    };

    for (const c of pick) {
      console.log(`[${c.id}]`);
      const r: Record<string, unknown> = {};
      const ox = Math.sin(c.yaw), oz = Math.cos(c.yaw);
      await ctl(`/ashore?x=${c.x + ox * 12}&z=${c.z + oz * 12}`);
      await delay(shotsOnly ? 7000 : 2500); await hideUi(true);
      if (shotsOnly) { await page.shot(`${c.id}-1-approach`); await walk(c.x + ox * 7, c.z + oz * 7, 0.8, 8000); await delay(2500); await page.shot(`${c.id}-1b-front`); }
      // Walk right up to the mouth (still outside).
      await walk(c.x + ox * 3, c.z + oz * 3, 0.8, 8000);
      await delay(shotsOnly ? 3000 : 800);
      await page.shot(`${c.id}-2-mouth`);
      // Through the recess, into the dark.
      const entered = await walk(c.enter.x, c.enter.z, 0.1, 12000, w => !!w.cave);
      r.entered = entered.cave === c.id;
      await delay(1800);
      await page.shot(`${c.id}-3-just-inside`);
      if (shotsOnly) {
        // Two chambers in, then back out: enough to judge the interior without the full wildlife / treasure tour.
        for (const k of pathTo(c, Math.min(2, c.nodes.length - 1)).filter(i => i !== 0)) await walk(c.nodes[k].x, c.nodes[k].z, 1.4, 14000);
        await delay(1500); await page.shot(`${c.id}-4-chamber`);
        results[c.id] = r; console.log('  ', JSON.stringify(r)); continue;
      }
      // Walk the deepest route, shooting each chamber.
      let deepest = 0; c.nodes.forEach((n: any, i: number) => { if (n.z > c.nodes[deepest].z) deepest = i; });
      const route = pathTo(c, deepest).filter(k => k !== 0);
      let reached = 0;
      for (const k of route) {
        const w = await walk(c.nodes[k].x, c.nodes[k].z, 1.4, 14000, w => !w.cave);
        if (!w.cave) { r.fellOut = true; break; }
        reached++;
        if (k === route[route.length - 1]) { await delay(700); await page.shot(`${c.id}-4-node${k}`); }
      }
      r.nodesReached = `${reached}/${route.length}`;
      // Wildlife: stand near the first of each kind and look.
      const seenKinds = new Set<string>();
      for (const cr of [...c.creatures, ...c.snakes.map((s: any) => ({ kind: 'snake', x: s.x, z: s.z }))]) {
        if (seenKinds.has(cr.kind)) continue; seenKinds.add(cr.kind);
        let nn = 0; c.nodes.forEach((n: any, i: number) => { if (Math.hypot(n.x - cr.x, n.z - cr.z) < Math.hypot(c.nodes[nn].x - cr.x, c.nodes[nn].z - cr.z)) nn = i; });
        for (const k of pathTo(c, nn).filter((i: number) => i !== 0)) await walk(c.nodes[k].x, c.nodes[k].z, 1.4, 14000);
        const hp0 = (await ctl('/where')).hp;
        await walk(cr.x, cr.z, cr.kind === 'snake' ? 3.2 : 4.5, 8000);
        await delay(cr.kind === 'snake' ? 9000 : 2500);
        await page.shot(`${c.id}-4-wild-${cr.kind}`);
        (r.wildlife ??= {} as any)[cr.kind] = { hpLost: Math.round(hp0 - (await ctl('/where')).hp) };
      }
      // Treasure: walk to each container, check the prompt, press F.
      for (const k of c.containers) {
        for (const n of pathTo(c, c.nodes.reduce((b: number, n: any, i: number) => Math.hypot(n.x - k.x, n.z - k.z) < Math.hypot(c.nodes[b].x - k.x, c.nodes[b].z - k.z) ? i : b, 0)).filter((i: number) => i !== 0)) await walk(c.nodes[n].x, c.nodes[n].z, 1.4, 14000);
        await walk(k.x, k.z, 1.3, 8000);
        await delay(900);
        const prompt = await page.evaluate(`(document.body.innerText.match(/(Take the rusted blade|Open treasure chest|Search (old )?(crate|barrel))/)||[null])[0]`);
        if (k.tier === 'sword') await page.shot(`${c.id}-5-${k.id}-prompt`);
        const before = await ctl('/where');
        await page.key('KeyF', 'f'); await delay(1500);
        const after = await ctl('/where');
        if (k.tier === 'sword') await page.shot(`${c.id}-6-${k.id}-after`);
        (r.treasure ??= {} as any)[k.id] = { prompt, goldGain: after.gold - before.gold, sword: after.items?.old_rusty_sword ?? 0 };
      }
      // And back out through the mouth.
      for (const k of [...route].reverse()) await walk(c.nodes[k].x, c.nodes[k].z, 1.4, 14000, w => !w.cave);
      const left = await walk(c.nodes[0].x, c.nodes[0].z, 0.1, 15000, w => !w.cave);
      await delay(1200);
      const w = await ctl('/where');
      r.exited = !w.cave && Math.hypot(w.x - c.outside.x, w.z - c.outside.z) < 3;
      await page.shot(`${c.id}-7-outside-again`);
      results[c.id] = r;
      console.log('  ', JSON.stringify(r));
    }
    writeFileSync(join(out, 'results.json'), JSON.stringify({ results, dialogues }, null, 1));
    assert.equal(errors.length, 0, errors.join('\n'));
    console.log('No console errors');
  } catch (e) { console.error('FAIL cave-e2e:', e); process.exitCode = 1; }
  finally {
    writeFileSync(join(out, 'results.json'), JSON.stringify({ results, dialogues, errors }, null, 1));
    writeFileSync(join(out, 'process.log'), logs.join(''));
    console.log(`Output: ${out}`);
    clearTimeout(watchdog); await stop();
  }
}
