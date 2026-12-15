// AHOY 3D world (Agent W). Full-window WebGL renderer, ocean/sky, ships, swimmers & props from snapshots,
// event effects, chase camera, keyboard + touch sea input and graphics quality levels. Entry point called by main.ts.
// v4 Phase C: two camera rigs write into scratch poses — the external chase rig (always updated: it also drives the
// ocean patch, crew budget and effect focus) and the on-board DeckCameraRig — and the render camera blends between them
// over 0.45 s (smoothstep: lerped position / FOV / far, slerped rotation, log-lerped near plane). The on-board
// controller (onboard.ts) is registered for the UI via onboard-api.ts `getOnboardApi()`.
import * as THREE from 'three';
import { ShaderWarmup } from './shader-warmup';
import { ShadowRange } from './shadow-range';
import type { Connection } from '../net/connection';
import type { Mode, Store } from '../state/store';
import { SHIP_CLASSES, groundY } from '@ahoy/shared';
import { CameraRig, DeckCameraRig, ONBOARD_FAR, ONBOARD_FOV, ONBOARD_NEAR, type CameraObstacle } from './camera';
import { CAMERA_STATES, nextCameraState, shipStateFor, swimStateFor, type CameraState } from './camera-states';
import { Effects } from './effects';
import { EntityManager } from './entities';
import { HarborLayer, LobbyShip } from './harbors';
import { SailingInput } from './input';
import { Labels } from './labels';
import { IslandLayer } from './islands';
import { Ocean } from './ocean';
import { Underwater } from './underwater';
import { AnimalLayer } from './animals';
import { CaveLayer } from './caves';
import { QuestPropsLayer } from './quest-props';
import { setNpcClock } from './npc-clock';
import { CastawayLayer } from './castaway-props';
import { GearPropsLayer } from './gear-props';
import { getQuestWorld } from './quest-world';
import { currentSky } from './islandlife';
import { createAtmosphere } from './atmosphere';
import { Fish } from './fish';
import { OnBoardController } from './onboard';
import { setOnboardApi } from './onboard-api';
import { interactRegistry } from './interact';
import { mountInteractPrompt } from '../ui/interact-prompt';
import { mountCombat } from './combat-wiring';
import { OnFootController, setOnFoot } from './onfoot';
import { PALETTE } from './palette';
import { QualityManager, type QualityPreset } from './quality';
import { Sky } from './sky';
import { TouchControls } from './touch';
import { director, DEMO_CUTSCENE, type Cutscene } from './cutscene';
import { CutsceneStage } from './cutscene-stage';
import { clearFor, introFor, markCutsceneSeen, seenCutscenes } from './cutscenes';
import { CutsceneOverlay } from '../ui/cutscene';
import { feedPitMessage } from './pit-eruption';
import { keyMatches } from '../state/controls';

const FOV = 55;
/** Extra field of view (deg) while sprinting flat out on foot. */
const SPRINT_FOV = 6;
const prefersReducedMotion = (): boolean => { try { return !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches; } catch { return false; } };
const NEAR = 0.5;
const FAR = 6000;
/** External ⇄ on-board camera blend (s). */
const BLEND_SEC = 0.45;

export function createWorld(host: HTMLElement, store: Store, net: Connection): void {
  Object.assign(host.style, {
    position: 'fixed', inset: '0', zIndex: '0', overflow: 'hidden', background: PALETTE.skyHorizon,
  } satisfies Partial<CSSStyleDeclaration>);

  const quality = new QualityManager(store);
  let preset: QualityPreset = quality.preset;
  const pixelRatio = () => quality.pixelRatio(window.devicePixelRatio || 1);

  // Antialias is fixed at context creation: enable it unless we start on a dense (≥2x) screen or at 'low'.
  const renderer = new THREE.WebGLRenderer({ antialias: pixelRatio() < 2, powerPreference: 'high-performance' });
  renderer.setPixelRatio(pixelRatio());
  // Shader-status queries (getShaderInfoLog/getProgramInfoLog) are synchronous GPU round trips that stall the main
  // thread on every program link; only pay for them when debugging shaders (?debugShaders).
  renderer.debug.checkShaderErrors = new URLSearchParams(location.search).has('debugShaders');
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  const canvas = renderer.domElement;
  canvas.style.cssText = 'display:block;width:100%;height:100%;touch-action:none;outline:none;';
  host.appendChild(canvas);
  host.addEventListener('contextmenu', (e) => e.preventDefault());

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(FOV, 1, NEAR, FAR);
  camera.position.set(0, 30, 60);
  /** The external chase rig's pose (the render camera blends from it to the on-board pose). */
  const extCam = new THREE.PerspectiveCamera(FOV, 1, NEAR, FAR);
  extCam.position.copy(camera.position);

  const sky = new Sky(scene);
  sky.createEnvironment(renderer, scene);
  const ocean = new Ocean(scene);
  // Islands (shared terrain → meshes) and the underwater look for divers (seabed, sea life, fog).
  const islands = new IslandLayer(scene);
  islands.setQuality(quality.quality);
  const caves = new CaveLayer(scene, () => quality.quality); // island cave entrances + interiors (caves.ts)
  caves.subscribe = (cb) => store.onMessage(cb as Parameters<typeof store.onMessage>[0]); // the Empress (empress-view.ts) listens for isl_boss
  store.onMessage(feedPitMessage); // the Mound's eruption (pit-eruption.ts) listens for isl_boss about the Mound King
  const underwater = new Underwater(scene);
  // Island animals (shared fauna.ts positions, animated here).
  const animals = new AnimalLayer(scene);
  const gearProps = new GearPropsLayer(scene, getQuestWorld); // storm wall + rock barrier for the voyage-loop gear (gear-props.ts)
  const castaways = new CastawayLayer(scene);                   // the stranded soul by the fire on each island without a village (castaway-props.ts)
  const questProps = new QuestPropsLayer(scene, getQuestWorld); // Saltborn NPC figures, wreck, containers, repaired stage (quest-props.ts)
  // Day/night cycle, weather fronts, rain/lightning, clouds, gulls, distant islands (world/atmosphere.ts).
  const atmosphere = createAtmosphere(scene, renderer, store);
  const fish = new Fish(scene);
  setNpcClock(() => store.serverNow() ?? Date.now()); // named NPCs walk by the server's clock (shared/npc-walk.ts)
  const harbors = new HarborLayer(scene);
  const lobbyShip = new LobbyShip(scene);
  const labels = new Labels(host);
  let effects: Effects | null = null;
  const entities = new EntityManager(scene, labels, () => effects!);
  entities.setMarine(fish); // hunting sharks swim in the marine renderer's instanced shark layer
  effects = new Effects(scene, entities);
  const fx = effects;
  store.onEvent(e => { if (e.e === 'cave_pass' && e.playerId === store.playerId) caves.flash(); });
  const rig = new CameraRig(extCam, host, () => store.mode === 'sea' && ob.view === 'external');
  const deckRig = new DeckCameraRig(host, () => store.mode === 'sea' && ob.view === 'onboard');
  const ob = new OnBoardController(store, net, entities, deckRig, () => rig.forwardXZ());
  setOnboardApi(ob);
  // Camera states (camera-states.ts): C / touch VIEW cycles Overview → Close → On deck → Overview. On deck is the
  // on-board DeckCameraRig (V still toggles it directly); the other two are CameraRig states. The render camera blends.
  // Swimming: the same three states at character scale, all in CameraRig (there 'deck' is the Character view). One
  // shared state carries over: deck → jump → Character → climb back → deck (if available, else Close).
  const swimmingNow = (): boolean => !!store.snapshot?.you?.swimmer;
  const cameraState = (): CameraState => swimmingNow() ? rig.swimState : ob.view === 'onboard' ? 'deck' : rig.state;
  const cycleCamera = (): void => {
    if (store.mode !== 'sea') return;
    if (swimmingNow()) {
      const next = nextCameraState(rig.swimState, true);
      rig.setSwimState(next);
      store.toast(`Camera: ${CAMERA_STATES[next].swimLabel}`, 'info');
      return;
    }
    deckReturnUntil = 0; // an explicit choice wins over a pending return to the deck view
    const cur = cameraState(), next = nextCameraState(cur, ob.available);
    if (next === cur) return;
    if (cur === 'deck') ob.toggle();
    if (next === 'deck') ob.toggle();
    else rig.setState(next);
    if (cameraState() === next) store.toast(`Camera: ${CAMERA_STATES[next].label}`, 'info');
  };
  window.addEventListener('keydown', e => {
    const el = document.activeElement;
    if (!keyMatches('ui.camera', e.code) || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    if (el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
    cycleCamera();
  });
  // Swimming is camera-relative in the rig's (latched) input frame, so travel alignment can't spiral (camera.ts).
  const input = new SailingInput(store, net, () => rig.inputForwardXZ());
  input.onboard = ob;
  const onFoot = new OnFootController(store, net, interactRegistry, undefined, () => ob.view === 'onboard' && !store.snapshot?.you?.swimmer, () => rig.forwardXZ()); // sea-to-land: state, prompts, sprint (onfoot.ts)
  onFoot.attach(); setOnFoot(onFoot); input.onFoot = onFoot;
  mountInteractPrompt(onFoot);
  const combat = mountCombat({ scene, host, store, net, camera, quality: () => quality.quality, local: () => entities.ownCharacter(), characterOf: (id) => entities.characterOf(id) }); // land combat: client, on-foot handler, touch buttons, HUD (combat-wiring.ts)
  caves.onShake = (a) => combat.shake(a); // Gorgath's blows jolt the combat camera shake (gorgath-view.ts)
  input.camera = { cycle: cycleCamera, label: () => CAMERA_STATES[cameraState()][swimmingNow() ? 'swimLabel' : 'label'] };
  new TouchControls(store, input);
  let blend = 0; // 0 = external … 1 = on board (linear progress; eased below)
  // Shared camera state across ship ⇄ water: the last on-ship state, the swim edge, and a pending "back on deck".
  let shipCamState: CameraState = 'overview';
  let wasSwimming = false;
  let deckReturnUntil = 0;
  const obstacles: CameraObstacle[] = [];
  const MERCHANT_HULL = { length: 22, beam: 8 };
  /** Hulls within 60 m of the swimmer (interpolated ship poses; merchants from the snapshot). */
  const nearHulls = (x: number, z: number): CameraObstacle[] => {
    obstacles.length = 0;
    const snap = store.snapshot;
    for (const s of snap?.ships ?? []) {
      const p = entities.shipPose(s.id) ?? s;
      const c = SHIP_CLASSES[s.shipClass];
      if (c && Math.hypot(p.x - x, p.z - z) < 60) obstacles.push({ x: p.x, z: p.z, heading: p.heading, length: c.length, beam: c.beam });
    }
    for (const m of snap?.merchants ?? []) {
      if (Math.hypot(m.x - x, m.z - z) < 60) obstacles.push({ x: m.x, z: m.z, heading: m.heading, ...MERCHANT_HULL });
    }
    return obstacles;
  };

  let width = 1, height = 1;
  let scaleFov = -1;
  let sprintFov = 0;
  const setFxScale = () => {
    scaleFov = camera.fov;
    fx.setScale((height * renderer.getPixelRatio()) / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)));
  };
  const resize = () => {
    width = Math.max(1, host.clientWidth || window.innerWidth);
    height = Math.max(1, host.clientHeight || window.innerHeight);
    renderer.setPixelRatio(pixelRatio());
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    extCam.aspect = width / height;
    extCam.updateProjectionMatrix();
    setFxScale();
  };
  window.addEventListener('resize', resize);
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(resize).observe(host);

  quality.onResolutionChange(() => resize());
  // Last resort on a weak GPU (resolution already at its floor): the sun-shadow map drops to half resolution per side, and comes back first on recovery.
  quality.onShadowTier(tier => sky.setShadowQuality(tier > 0 ? Math.max(512, preset.shadowSize >> 1) : preset.shadowSize));
  quality.onChange((p) => {
    preset = p;
    renderer.shadowMap.enabled = p.shadowSize > 0;
    sky.setShadowQuality(p.shadowSize);
    ocean.setQuality(p.oceanSegments, p.oceanDetail);
    islands.setQuality(quality.quality);
    fish.setCount(80); // same fish on every quality level (fairness: quality never changes what is in the world)
    fx.normal.setBudget(p.particles);
    fx.glow.setBudget(p.glowParticles);
    fx.emitScale = p.emitScale;
    labels.distScale = p.labelDist;
    labels.maxShown = p.maxLabels;
    resize();
  });

  store.onEvent((e) => {
    if (store.mode === 'sea') fx.push(e, performance.now(), entities.delayMs);
  });

  // ── post-processing hook (game-aa) ──
  // Post-processing stack and combat camera shake/FOV kick live in world/post.ts and world/camerafx.ts. installPostFx
  // wraps renderer.render for the main scene and follows the quality level (auto-drop included) and the canvas size.
  // Shader warm-up (world/shader-warmup.ts): compiles the scene's materials a few at a time ahead of their first draw. `?nowarm` turns it off.
  const warmup = new ShaderWarmup(renderer, scene, () => camera);
  warmup.enabled = !new URLSearchParams(location.search).has('nowarm');
  (window as unknown as { __ahoyWarm?: unknown }).__ahoyWarm = warmup.stats;
  void import('./post').then(({ installPostFx }) => installPostFx({
    renderer, scene, camera, store, quality, focus: () => rig.focus, delayMs: () => entities.delayMs,
    beforeScene: () => warmup.tick(),
    cutscene: () => { const c = director.state(); return { shard: c.shard, ripple: c.ripple, active: c.active }; },
  }));
  // ── cutscenes (docs/CUTSCENES.md) ──
  // The director drives the render camera while a cutscene plays; the overlay draws bars, captions and the skip hint.
  // Try it: ?cutscene=demo, or window.__ahoyCutscene('intro-1' | 'clear-3' | 'demo') in the console (ignores the seen list).
  const cutsceneUi = new CutsceneOverlay();
  try { director.setReducedMotion(!!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches); } catch { /* keep motion */ }
  const stage = new CutsceneStage(scene);
  director.onDone(() => stage.end());
  /** Your ship at sea (standing height = your own feet on deck), or the captain on the lobby quay. */
  const anchorNow = () => {
    const own = store.mode === 'sea' ? entities.ownPose() : null;
    if (own) return { x: own.x, z: own.z, heading: own.heading ?? 0, y: entities.ownFigurePose()?.y ?? 1 };
    const sub = lobbyShip.focus.subject;
    return { x: sub?.x ?? rig.focus.x, z: sub?.z ?? rig.focus.z, heading: lobbyShip.focus.yaw ?? 0, y: sub?.y ?? 1 };
  };
  const playCut = (cs: Cutscene) => {
    const a = anchorNow();
    director.play(cs, a);
    stage.begin(cs, a, a.y);
  };
  const playDemo = () => playCut(DEMO_CUTSCENE);
  // Story triggers: a stage's intro plays once when the voyage starts, its clear cutscene once on the first clear.
  // Both wait for the world to be ready (your ship at sea / the harbour in the lobby), then play once per device.
  let pendingCut: { cs: Cutscene; mode: 'sea' | 'lobby'; since: number } | null = null;
  let introStage = 0;
  const queueCut = (cs: Cutscene | null, mode: 'sea' | 'lobby') => {
    if (!cs || seenCutscenes().has(cs.id)) return;
    pendingCut = { cs, mode, since: performance.now() };
  };
  store.subscribe(() => {
    const run = store.campaignRun;
    if (run && store.mode === 'sea' && run.stage !== introStage) { introStage = run.stage; queueCut(introFor(run.stage), 'sea'); }
    if (!run && store.mode === 'lobby') introStage = 0;
    const r = store.stageClear?.stage;
    if (r && r.cleared && r.firstClear && (!pendingCut || pendingCut.cs.id !== `clear-${r.stage}`)) queueCut(clearFor(r.stage), 'lobby');
  });
  const tickPending = () => {
    const pc = pendingCut;
    if (!pc || director.active) return;
    if (store.mode !== pc.mode || performance.now() - pc.since > 15000) { if (store.mode !== pc.mode && performance.now() - pc.since < 15000) return; pendingCut = null; return; }
    if (pc.mode === 'sea' && !entities.ownPose()) return;
    if (pc.mode === 'lobby' && performance.now() - pc.since < 600) return; // let the harbour render a moment first
    pendingCut = null;
    markCutsceneSeen(pc.cs.id);
    playCut(pc.cs);
  };
  (window as unknown as { __ahoyCutscene?: (id?: string) => void }).__ahoyCutscene = (id?: string) => {
    if (!id || id === 'demo') { playDemo(); return; }
    const m = /^(intro|clear)-(\d+)$/.exec(id);
    const cs = m ? (m[1] === 'intro' ? introFor(+m[2]) : clearFor(+m[2])) : null;
    if (cs) playCut(cs);
  };
  (window as unknown as { __ahoyCutsceneSeek?: (t: number) => void }).__ahoyCutsceneSeek = (t: number) => director.seek(t);
  (window as unknown as { __ahoyCutsceneDebug?: () => unknown }).__ahoyCutsceneDebug = () => ({ pose: director.pose, state: director.state(), shot: director.shotIndex, cam: camera.position.toArray(), stage: stage.debug() });
  const autoCut = new URLSearchParams(location.search).get('cutscene');
  if (autoCut) setTimeout(() => (window as unknown as { __ahoyCutscene: (id?: string) => void }).__ahoyCutscene(autoCut), 2500);
  // ── end cutscenes ──
  // ── end post-processing hook (game-aa) ──

  const start = performance.now();
  let last = start;
  let lastMode: Mode | null = null;
  const shadowConfigured = new WeakSet<THREE.Object3D>();
  // Casters outside the sun-shadow box are switched off (world/shadow-range.ts). `?noshadowrange` turns it off.
  const shadowRange = new ShadowRange(sky.sunLight);
  shadowRange.enabled = !new URLSearchParams(location.search).has('noshadowrange');
  (window as unknown as { __ahoyShadowRange?: unknown }).__ahoyShadowRange = shadowRange.stats;
  let nextShadowScan = 0;

  const walkerAt = new THREE.Vector3();
  const frame = (now: number) => {
    requestAnimationFrame(frame);
    const raw = (now - last) / 1000;
    const dt = Math.min(0.1, Math.max(0, raw));
    last = now;
    const t = (now - start) / 1000;
    quality.sample(raw);

    if (store.mode !== lastMode) {
      lastMode = store.mode;
      rig.resetNext();
      fx.clear();
      entities.clear();
      blend = 0; // voyage start / end: never blend into or out of the lobby
    }

    harbors.sync(store);
    harbors.animate(t, dt, camera.position);

    if (store.mode === 'sea') {
      lobbyShip.hide();
      entities.sailOverride = input.atHelm ? input.localSail : null;
      entities.ownSteer = input.atHelm ? input.sentSteer : null;
      entities.ownWalk = input.ownWalkIntent();
      entities.ownFaceAim = combat.installed.client.aimFacing();
      const blendBefore = blend;
      onFoot.frame(dt);
      ob.preUpdate(dt, now);
      entities.ownOnboard = ob.view === 'onboard';
      entities.update(store, now, t, dt, rig.focus);
      const swimmer = store.snapshot?.you?.swimmer ? entities.ownSwimmerPose() : null;
      const own = entities.ownPose();
      const swimming = swimmingNow();
      if (swimming && !wasSwimming) {
        // Into the water: the matching swim state (on deck → Character). From the on-deck view, start the swimming
        // camera at the deck camera so it glides (the render camera also blends out of the frozen deck pose).
        rig.setSwimState(swimStateFor(shipCamState));
        if (blendBefore > 0) rig.seedFrom(camera.position);
        deckReturnUntil = 0;
      } else if (!swimming && wasSwimming) {
        // Back aboard: the state you had; Character → on deck once it is available (else Close).
        // (The deck needs a moment to become available after the climb: show Close meanwhile, for up to 4 s.)
        const s = shipStateFor(rig.swimState, true);
        rig.setState(shipStateFor(s, false) as Exclude<CameraState, 'deck'>);
        deckReturnUntil = s === 'deck' ? t + 4 : 0;
      }
      wasSwimming = swimming;
      if (deckReturnUntil > 0 && !swimming && ob.view === 'external' && ob.available) { ob.toggle(); deckReturnUntil = 0; }
      else if (deckReturnUntil > 0 && t > deckReturnUntil) deckReturnUntil = 0;
      if (swimmer) {
        rig.followSwimmer(swimmer, dt, t, own ? own.heading + Math.PI : undefined, swimmer.phase === 'swimming' ? undefined : 0.55,
          { steering: input.swimSteering, obstacles: nearHulls(swimmer.x, swimmer.z) });
      } else if (own) rig.follow(own, dt, t);
      else rig.idle(dt, t);
    } else {
      ob.preUpdate(dt, now);
      lobbyShip.update(store, harbors, t, dt);
      const f = lobbyShip.focus;
      rig.orbit(f.x, f.z, f.length, dt, t, f.yaw, f.subject);
    }

    // On-board camera pose (only while on board or blending), then blend into the render camera.
    let deckPose = false;
    if (store.mode === 'sea' && (ob.view === 'onboard' || blend > 0)) {
      const od = entities.ownDeck();
      const fig = entities.ownFigurePose();
      if (od && fig) {
        od.vis.root.updateMatrixWorld(true);
        const m = od.vis.motion;
        deckRig.update({
          deck: od.vis.deck, heading: od.heading, length: od.vis.length, feet: fig, layout: od.vis.layout,
          halfBeamAt: (z) => od.vis.halfBeamAt(z),
          motion: { pitch: m.pitch, roll: m.roll, heel: m.heel - od.list, list: od.list, floodPitch: m.floodPitch, floodRoll: m.floodRoll },
          sway: store.settings.cameraSway ?? 'reduced',
        }, dt);
        deckPose = true;
      }
    }
    // Leaving the deck without a deck pose (jumped overboard: your figure is gone): blend out from the last deck pose.
    const fadeOut = !deckPose && store.mode === 'sea' && ob.view === 'external' && blend > 0;
    blend = deckPose || fadeOut ? Math.max(0, Math.min(1, blend + (ob.view === 'onboard' ? dt : -dt) / BLEND_SEC)) : 0;
    const w = blend * blend * (3 - 2 * blend);
    entities.ownHidden = ob.view === 'onboard' && w > 0.5 && deckRig.firstPerson;
    if (w <= 0) {
      camera.position.copy(extCam.position);
      camera.quaternion.copy(extCam.quaternion);
    } else if (w >= 1) {
      camera.position.copy(deckRig.position);
      camera.quaternion.copy(deckRig.quaternion);
    } else {
      camera.position.lerpVectors(extCam.position, deckRig.position, w);
      camera.quaternion.slerpQuaternions(extCam.quaternion, deckRig.quaternion, w);
    }
    if (store.mode === 'sea' && !swimmingNow() && !rig.swimming) shipCamState = cameraState();
    // External FOV comes from the camera state (overview 80 deg, close 60 deg; damped), on deck ONBOARD_FOV (52 deg).
    // Swimming: the swim state's FOV (80 / 60 / 52 deg), also through rig.fov.
    const extFov = store.mode === 'sea' ? rig.fov : FOV;
    // A flat-out sprint on foot widens the view a little (eased in and out; not with reduced motion).
    sprintFov += ((onFoot.fullSprint && !prefersReducedMotion() ? SPRINT_FOV : 0) - sprintFov) * (1 - Math.exp(-dt * 5));
    const fov = extFov + (ONBOARD_FOV - extFov) * w + sprintFov;
    const near = Math.exp(Math.log(NEAR) + (Math.log(ONBOARD_NEAR) - Math.log(NEAR)) * w);
    const far = FAR + (ONBOARD_FAR - FAR) * w;
    // Cutscene camera: takes over the pose and FOV after every rig and blend has run.
    tickPending();
    cutsceneUi.update(dt);
    director.update(dt);
    stage.update(director.shotIndex, director.elapsedSec, (i) => director.shotStart(i));
    const cutscene = director.active;
    if (cutscene) {
      const p = director.pose;
      camera.position.set(p.position.x, p.position.y, p.position.z);
      camera.lookAt(p.lookAt.x, p.lookAt.y, p.lookAt.z);
    }
    const fovNow = cutscene ? director.pose.fov : fov;
    const nearNow = cutscene ? 0.3 : near;
    const farNow = cutscene ? FAR : far;
    if (camera.fov !== fovNow || camera.near !== nearNow || camera.far !== farNow) {
      camera.fov = fovNow; camera.near = nearNow; camera.far = farNow;
      camera.updateProjectionMatrix();
    }
    if (camera.fov !== scaleFov) setFxScale();

    // Keep the camera out of the ground ashore, and under the surface (above the seabed) while diving.
    const ownSwim = store.mode === 'sea' ? store.snapshot?.you?.swimmer : undefined;
    const diving = !!ownSwim?.diving;
    if (store.mode === 'sea') {
      const floor = groundY(camera.position.x, camera.position.z) + 0.8;
      if (!diving && camera.position.y < floor && floor > 0) camera.position.y = floor;
    }
    underwater.clampCamera(camera, diving);

    ocean.update(t, rig.focus.x, rig.focus.z);
    {
      // Grass thins with distance from the camera and parts around your figure while you walk ashore.
      const me = ownSwim?.ashore ? entities.ownSwimmerPose() : null;
      islands.update(t, rig.focus, camera.position, me ? walkerAt.set(me.x, me.y, me.z) : null);
    }
    {
      // Animals follow the server clock (so they match what the server counts as spotted) and react to your own body.
      const own = store.mode === 'sea' ? entities.ownSwimmerPose() : null;
      animals.update({
        t, worldT: (store.serverNow(now) ?? t * 1000) / 1000,
        focus: { x: rig.focus.x, z: rig.focus.z }, self: own ? { x: own.x, z: own.z } : null, quality: quality.quality, atmo: currentSky(),
      });
    }
    questProps.update(dt, t, rig.focus, quality.quality);
    castaways.update(dt, t, rig.focus, quality.quality);
    gearProps.update(dt, rig.focus, quality.quality);
    combat.update(dt, t, width, height);
    fish.update(t, rig.focus, store.harbors, store.mode === 'sea' ? store.snapshot : null, id => entities.shipPose(id));
    sky.followFocus(rig.focus.x, rig.focus.z);
    // Register newly spawned ships and crew at a bounded frequency.
    if (t >= nextShadowScan) {
      shadowRange.begin();
      scene.traverse((object) => {
        if (!(object instanceof THREE.Mesh)) return;
        if (shadowConfigured.has(object) || object.userData.skipAutoShadow) { shadowRange.visit(object); return; }
        shadowConfigured.add(object);
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        if (materials.some(m => m instanceof THREE.MeshStandardMaterial || m instanceof THREE.MeshLambertMaterial)) {
          object.castShadow = materials.every(m => !m.transparent);
          object.receiveShadow = true;
        }
        shadowRange.visit(object);
      });
      shadowRange.end();
      nextShadowScan = t + 0.5;
    }
    atmosphere.update(dt, t, camera);
    sky.update(t, camera);
    {
      // Caves: after the atmosphere (which rewrites fog and lights every frame), before the render. Inside, the island is hidden.
      const own = store.mode === 'sea' ? entities.ownSwimmerPose() : null;
      const inCave = caves.update({ t, dt, camera, own: own && own.phase === 'swimming' ? own : null });
      if (inCave && own) caves.clampCamera(camera, own);
      labels.range = inCave ? 40 : Infinity;
    }
    // Underwater look: after the atmosphere (which rewrites fog and background every frame), before the render.
    const pose = diving ? entities.ownSwimmerPose() : null;
    underwater.update({
      diving, camera, x: pose?.x ?? camera.position.x, z: pose?.z ?? camera.position.z, depth: ownSwim?.depth ?? 0, t,
      worldT: (store.serverNow(now) ?? t * 1000) / 1000, dt, quality: quality.quality, surface: store.mode === 'sea' && !diving,
    });
    fx.update(now, dt);
    renderer.render(scene, camera);
    labels.render(camera, width, height);
  };
  requestAnimationFrame(frame);
}
