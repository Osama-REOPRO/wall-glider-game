import './style.css';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { CONFIG } from './config';
import { Renderer } from './renderer';
import { SteerInput } from './input';
import { Ship } from './ship';
import { Tube } from './tube';
import { Obstacles, ZONES } from './obstacles';
import { Particles, Dust } from './particles';
import { checkCollision } from './collision';
import { Hud } from './hud';
import { Space } from './space';
import { SkyLevel } from './skylevel';
import { applyPreset, type Preset } from './presets';
import { WallShadow, TargetMarker, predict, hitRadius, type Prediction } from './aids';
import { WorldCues } from './worldcues';
import { SpeedLines } from './boost';
import { BoostPads } from './boostpads';

type State = 'title' | 'playing' | 'dead';
/** 'tunnel' is the game. 'free' is open space with no obstacles, for testing the controls. */
/** 'free' is open space; 'sky' is the sky-castle test level. Both are open flight with no collisions. */
type Mode = 'tunnel' | 'free' | 'sky';

const canvas = document.getElementById('game') as HTMLCanvasElement;

// --- Scene -----------------------------------------------------------------
const scene = new THREE.Scene();
const fogColor = new THREE.Color(0x05060d);
const tunnelFog = new THREE.FogExp2(fogColor, 0.0048);
scene.background = fogColor;
scene.fog = tunnelFog;

const camera = new THREE.PerspectiveCamera(CONFIG.camera.fov, window.innerWidth / window.innerHeight, 0.05, 900);
const renderer = new Renderer(canvas, scene, camera);

// A faint image-based environment gives the metal surfaces some reflections.
const pmrem = new THREE.PMREMGenerator(renderer.gl);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.18;
scene.add(new THREE.HemisphereLight(0x6a8cff, 0x120818, 0.35));

const tube = new Tube();
const ship = new Ship();
const obstacles = new Obstacles();
const particles = new Particles();
const dust = new Dust();
// Short-lived light for explosions.
const blastLight = new THREE.PointLight(0xff9a40, 0, 80, 1.3);
scene.add(tube.mesh, ship.group, obstacles.group, particles.points, dust.points, blastLight);
const shadow = new WallShadow();
const marker = new TargetMarker();
scene.add(shadow.group, marker.group);
const cues = new WorldCues(scene, particles);
const speedLines = new SpeedLines();
scene.add(speedLines.mesh);
const pads = new BoostPads(fogColor, tunnelFog.density);
scene.add(pads.group);
const padGap = new THREE.Vector2();
obstacles.onSpawn = (o, index, stretchStartZ) => pads.onWallSpawned(o, index, stretchStartZ, o.gapCenter(padGap));
const space = new Space();
space.group.visible = false;
scene.add(space.group);
const sky = new SkyLevel();
sky.group.visible = false;
scene.add(sky.group);

const input = new SteerInput(canvas);
const hud = new Hud();

function applyViewport(): void {
  const h = renderer.gl.domElement.height;
  particles.setViewport(h, camera.fov);
  dust.setViewport(h, camera.fov);
  space.setViewport(h, camera.fov);
}
hud.onQualityChange = (q) => {
  renderer.setQuality(q);
  applyViewport();
};
renderer.setQuality(hud.savedQuality());
hud.setQualityLabel(hud.savedQuality());
window.addEventListener('resize', applyViewport);
applyViewport();

// --- Game state ------------------------------------------------------------
let state: State = 'title';
let mode: Mode = 'tunnel';
let readoutTimer = 0;
let prediction: Prediction | null = null;
// Boost: distance left to travel at full boost, the smoothed 0..1 boost level, and time since the run began.
let boostLeft = 0;
let boostLevel = 0;
/** 0..1 how reduced steering is. Recovers on its own, slower and lagged, after a boost ends. */
let steerLow = 0;
let steerHold = 0;
let runTime = 0;
/** Speed before the boost multiplier (drives the normal speed-based camera widening). */
let baseSpeed: number = CONFIG.ship.startSpeed;
/** Debug: freezes the simulation while rendering continues (used by automated screenshots). */
let paused = false;
/** Points. A gap passed while boosting is worth double. */
let score = 0;
/** Gaps passed this run. Drives speed and zone colour, so double points don't speed the game up. */
let rings = 0;
let deadTime = 0;
let timeScale = 1;
let shake = 0;
let zone = -1;
let trailAccumulator = 0;

const camPos = new THREE.Vector3(0, CONFIG.camera.height, CONFIG.camera.distance);
const camLook = new THREE.Vector3(0, 0, -20);
const tmpA = new THREE.Vector3();
const tmpB = new THREE.Vector3();
const tmpC = new THREE.Vector3();
const tmpD = new THREE.Vector3();
const tmpGap = new THREE.Vector2();

const COLORS = {
  trailHot: new THREE.Color(0.45, 0.85, 1.5),
  trailCool: new THREE.Color(0.35, 0.08, 0.9),
  contrail: new THREE.Color(0.5, 0.8, 1.2),
  boostHot: new THREE.Color(1.3, 1.2, 1.6),
  boostCool: new THREE.Color(0.9, 0.2, 0.9),
  fire: new THREE.Color(4.0, 2.6, 1.0),
  ember: new THREE.Color(1.2, 0.15, 0.05),
  spark: new THREE.Color(3.0, 3.0, 3.0),
};

function setZone(n: number): void {
  const z = Math.floor(n / 10) % ZONES.length;
  if (z === zone) return;
  zone = z;
  tube.setAccent(ZONES[z].tube);
}

function resetWorld(): void {
  ship.reset();
  input.reset();
  pads.clear(); // before the walls respawn, since each spawn may place a pad
  obstacles.reset(ship.position.z);
  particles.clear();
  dust.reset(ship.position.z);
  score = 0;
  rings = 0;
  zone = -1;
  setZone(0);
  hud.setScore(0);
  timeScale = 1;
  boostLeft = 0;
  boostLevel = 0;
  steerLow = 0;
  steerHold = 0;
  runTime = 0;
  input.steerScale = 1;
  ship.boost = 0;
  speedLines.clear();
  blastLight.intensity = 0;
  clearAids();
  // Snap the camera behind the ship so a mode change doesn't swoop across the world.
  camPos.set(0, CONFIG.camera.height, CONFIG.camera.distance);
  camLook.set(0, 0, -CONFIG.camera.lookAhead);
  renderer.setAberration(0);
}

/** Show the scenery for a mode and set the matching control limits. */
function setMode(m: Mode): void {
  mode = m;
  const tunnel = m === 'tunnel';
  tube.mesh.visible = tunnel;
  obstacles.group.visible = tunnel;
  pads.group.visible = tunnel;
  dust.points.visible = tunnel;
  space.group.visible = m === 'free';
  sky.group.visible = m === 'sky';
  scene.fog = tunnel ? tunnelFog : m === 'sky' ? sky.fog : null;
  scene.background = m === 'sky' ? sky.fog.color : fogColor;
  // The sky level is kilometres across; the tunnel needs fine depth precision up close.
  camera.near = m === 'sky' ? 0.3 : 0.05;
  camera.far = m === 'sky' ? 12000 : 900;
  camera.updateProjectionMatrix();
  // Daylight: only the sun and the brightest highlights should bloom.
  if (m === 'sky') renderer.setBloom(0.3, 1.1);
  else renderer.setBloom(0.6, 0.85);
  input.limits = tunnel ? 'cone' : 'free';
  ship.axisBank = tunnel;
}

/** Which game preset is active: Classic (the original, default) or Fast. */
let preset: Preset = 'classic';

/** Switch presets: overwrite the config, and rebuild what was built from it (tunnel, pads, view). */
function usePreset(p: Preset): void {
  const radius = CONFIG.tube.radius;
  preset = p;
  applyPreset(p);
  if (CONFIG.tube.radius !== radius) {
    tube.rebuild();
    pads.rebuild();
  }
  camera.fov = CONFIG.camera.fov;
  camera.updateProjectionMatrix();
  applyViewport();
  hud.setBestFor(p);
}

/** Start a tunnel run; with no preset given, replays the current one (retry). */
function startGame(p: Preset = preset): void {
  usePreset(p);
  setMode('tunnel');
  resetWorld();
  applyControls();
  state = 'playing';
  input.enabled = true;
  input.lockPointer(canvas);
  hud.showRun();
}

function startFreeFlight(): void {
  usePreset('classic'); // open levels fly with Classic handling
  setMode('free');
  resetWorld();
  ship.speed = CONFIG.space.speed;
  applyControls();
  state = 'playing';
  input.enabled = true;
  input.lockPointer(canvas);
  hud.showFreeFlight();
}

/** The sky-castle test level: open flight near a giant floating citadel above a sea of clouds. */
function startSky(): void {
  usePreset('classic');
  setMode('sky');
  resetWorld();
  ship.position.copy(sky.start);
  ship.prevPosition.copy(sky.start);
  camPos.copy(sky.start).add(tmpA.set(0, CONFIG.camera.height, CONFIG.camera.distance));
  ship.speed = CONFIG.space.speed;
  applyControls();
  state = 'playing';
  input.enabled = true;
  input.lockPointer(canvas);
  hud.showFreeFlight();
}

function toMenu(): void {
  input.unlockPointer();
  usePreset('classic'); // the title screen and a tap-to-start run are Classic
  setMode('tunnel');
  resetWorld();
  state = 'title';
  input.enabled = false;
  hud.showTitle();
}

hud.onTunnel = () => startGame('classic');
hud.onFast = () => startGame('fast');
hud.onFree = startFreeFlight;
hud.onSky = startSky;
hud.onExit = toMenu;
// Pressing Escape under pointer lock releases the lock (the browser keeps that key), so treat losing
// the lock during a run as "back to the menu", the same as Escape.
document.addEventListener('pointerlockchange', () => {
  if (!document.pointerLockElement && state !== 'title') toMenu();
});
input.onEscape = () => {
  if (state !== 'title') toMenu();
};

function crash(point: THREE.Vector3): void {
  state = 'dead';
  deadTime = 0;
  input.enabled = false;
  ship.group.visible = false;
  shake = 1;
  timeScale = 0.35;
  blastLight.position.copy(point).addScaledVector(ship.direction, -1.5);
  blastLight.intensity = 900;
  tmpA.copy(ship.direction).multiplyScalar(ship.speed * 0.15);
  particles.burst(point, 320, 22, { life: 1.4, size: 0.5, endSize: 0.05, color: COLORS.fire, endColor: COLORS.ember, drag: 2.2 }, tmpA);
  particles.burst(point, 120, 30, { life: 0.6, size: 0.18, endSize: 0, color: COLORS.spark, endColor: COLORS.fire, drag: 1.2 });
  try {
    navigator.vibrate?.(120);
  } catch {
    /* vibration not allowed */
  }
}

/**
 * Double tap: boost for one wall's spacing (the distance from the next wall to the one after it).
 * Ignored if already boosting, or right after a run starts (the start tap shouldn't count).
 */
function tryBoost(): void {
  if (state !== 'playing' || boostLeft > 0 || runTime < 0.4) return;
  igniteBoost(mode === 'tunnel' ? obstacles.spacingAhead(ship.position.z) : CONFIG.boost.freeFlightDistance);
}

/**
 * A boost pad or bonus gap fired: start a boost, or extend the one already running by a wall spacing.
 * Unlike the double tap it has no start-of-run guard, and it does stack.
 */
function autoBoost(): void {
  if (state !== 'playing') return;
  const spacing = obstacles.spacingAhead(ship.position.z);
  if (boostLeft > 0) {
    boostLeft += spacing * CONFIG.pads.extendSpacings;
    // A smaller kick, so the extension is felt as well as seen.
    shake = Math.max(shake, 0.25);
    const tail = ship.tailPosition(tmpA);
    particles.burst(tail, 40, 10, { life: 0.4, size: 0.16, endSize: 0, color: COLORS.boostHot, endColor: COLORS.boostCool, drag: 3 });
  } else {
    igniteBoost(spacing);
  }
}

function igniteBoost(distance: number): void {
  boostLeft = distance;
  // Ignition: a white-hot burst from the engines, a kick of camera shake, a buzz.
  const tail = ship.tailPosition(tmpA);
  tmpB.copy(ship.direction).multiplyScalar(-ship.speed * 0.3);
  particles.burst(tail, 70, 12, { life: 0.45, size: 0.18, endSize: 0, color: COLORS.boostHot, endColor: COLORS.boostCool, drag: 3 }, tmpB);
  shake = Math.max(shake, 0.35);
  try {
    navigator.vibrate?.(25);
  } catch {
    /* vibration not allowed */
  }
}

/** Ease the boost level in and out, and apply it to speed, steering and the engine. */
function updateBoost(dt: number): void {
  const B = CONFIG.boost;
  if (boostLeft > 0) {
    boostLeft = Math.max(0, boostLeft - ship.speed * dt);
    boostLevel = Math.min(1, boostLevel + dt / B.rampUp);
    steerLow = Math.min(1, steerLow + dt / B.rampUp);
    steerHold = B.steerHoldAfter;
  } else {
    boostLevel = Math.max(0, boostLevel - dt / B.rampDown);
    // Steering lags the speed: hold it low for a moment, then ease it back.
    if (steerHold > 0) steerHold = Math.max(0, steerHold - dt);
    else steerLow = Math.max(0, steerLow - dt / B.steerRecover);
  }
  const eased = boostLevel * boostLevel * (3 - 2 * boostLevel);
  ship.speed = baseSpeed * (1 + (B.speedMultiplier - 1) * eased);
  const steerEased = steerLow * steerLow * (3 - 2 * steerLow);
  input.steerScale = 1 + (B.steerScale - 1) * steerEased;
  ship.boost = eased;
}

input.onDoubleTap = tryBoost;
hud.onControlsChange = applyControls;

input.onPress = () => {
  if (mode !== 'tunnel') return;
  if (state === 'title') startGame();
  else if (state === 'dead' && deadTime > 0.9) startGame();
};

// --- Effects -----------------------------------------------------------------
function emitTrail(dt: number): void {
  trailAccumulator += CONFIG.particles.trailRate * (1 + ship.boost) * dt;
  const n = Math.floor(trailAccumulator);
  trailAccumulator -= n;
  if (n <= 0) return;
  // Spawn along the path travelled this frame so the trail has no gaps at high speed.
  const tailNow = ship.tailPosition(tmpA);
  const tailPrev = tmpB.copy(ship.prevPosition).addScaledVector(ship.direction, -CONFIG.ship.tailOffset);
  const back = tmpC.copy(ship.direction).multiplyScalar(-5);
  for (let i = 0; i < n; i++) {
    const f = (i + Math.random()) / n;
    particles.emit(
      tailPrev.x + (tailNow.x - tailPrev.x) * f + (Math.random() - 0.5) * 0.07,
      tailPrev.y + (tailNow.y - tailPrev.y) * f + (Math.random() - 0.5) * 0.07,
      tailPrev.z + (tailNow.z - tailPrev.z) * f,
      back.x + (Math.random() - 0.5) * 0.9,
      back.y + (Math.random() - 0.5) * 0.9,
      back.z + (Math.random() - 0.5) * 0.9,
      ship.boost > 0.3 ? BOOST_TRAIL : TRAIL,
    );
  }
  // Thin contrails from the wing tips.
  ship.wingTips(tmpC, tmpD);
  for (const p of [tmpC, tmpD]) {
    particles.emit(p.x, p.y, p.z, 0, 0, 0, CONTRAIL);
  }
}
const TRAIL = { life: 0.5, size: 0.1, endSize: 0.26, color: COLORS.trailHot, endColor: COLORS.trailCool, drag: 1.5 };
/** Nitro flame: hotter, fatter and longer-lived than the normal trail. */
const BOOST_TRAIL = { life: 0.55, size: 0.16, endSize: 0.3, color: COLORS.boostHot, endColor: COLORS.boostCool, drag: 1.2 };
const CONTRAIL = { life: 0.4, size: 0.055, endSize: 0.012, color: COLORS.contrail, endColor: COLORS.trailCool };

function passBurst(o: (typeof obstacles.items)[number], boosted = false): void {
  o.flash = 1;
  // A boosted pass bursts in the boost's violet, bigger, so double points read in the world too.
  const color = boosted ? COLORS.boostCool.clone().multiplyScalar(2.2) : o.baseColor.clone().multiplyScalar(3);
  for (let i = 0; i < (boosted ? 200 : 120); i++) {
    o.randomRimPoint(tmpA);
    particles.emit(tmpA.x, tmpA.y, tmpA.z, (Math.random() - 0.5) * 6, (Math.random() - 0.5) * 6, (Math.random() - 0.5) * 6, {
      life: 0.8,
      size: 0.32,
      endSize: 0,
      color,
      drag: 1,
    });
  }
}

/**
 * Flight aids: predict where the ship crosses the next wall at the heading it's steering to,
 * then drive the projected shadow and the rim warning from that one prediction.
 */
function updateAids(heading: THREE.Vector3): void {
  const radius = hitRadius(hud.aids);
  prediction = predict(ship.position, heading, ship.speed, obstacles, radius);
  for (const o of obstacles.items) o.warn = 0;
  if (!prediction) {
    shadow.hide();
    marker.hide();
    return;
  }
  if (hud.aids.rim && prediction.outcome === 'wall') prediction.obstacle.warn = prediction.strength;
  if (hud.aids.shadow) shadow.show(prediction, ship.position, ship.bank, hud.aids.shadowDistance);
  else shadow.hide();
  if (hud.aids.markers) marker.show(prediction, ship.bank, radius, ship.speed);
  else marker.hide();
}

function clearAids(): void {
  prediction = null;
  shadow.hide();
  marker.hide();
  cues.clear();
  for (const o of obstacles.items) o.warn = 0;
}

const BONUS_SPARK = new THREE.Color(3.2, 2.4, 0.6);
const BONUS_EMBER = new THREE.Color(1.4, 0.5, 0.05);

/** Gold burst from the bonus ring; the ring flashes and goes dark. */
function bonusBurst(o: (typeof obstacles.items)[number]): void {
  o.bonusTaken = true;
  o.bonusFlash = 1;
  for (let i = 0; i < 160; i++) {
    o.randomBonusPoint(tmpA);
    const a = Math.random() * Math.PI * 2;
    const sp = 3 + Math.random() * 9;
    particles.emit(tmpA.x, tmpA.y, tmpA.z, Math.cos(a) * sp, Math.sin(a) * sp, (Math.random() - 0.5) * 4, {
      life: 0.9,
      size: 0.26,
      endSize: 0,
      color: BONUS_SPARK,
      endColor: BONUS_EMBER,
      drag: 1.6,
    });
  }
}

const aimDir = new THREE.Vector3();
/** Smoothed camera up vector (rolls with the ship in the roll + pitch scheme). */
const camUp = new THREE.Vector3(0, 1, 0);
const WORLD_UP = new THREE.Vector3(0, 1, 0);

/** Fly the player's ship with the chosen control scheme. */
function fly(dt: number): void {
  if (input.scheme === 'rollpitch') ship.updateOriented(dt, input.target);
  else ship.update(dt, input.yaw, input.pitch);
}

/** Ease the camera's up vector toward `target`. */
function easeCamUp(target: THREE.Vector3, dt: number): void {
  camUp.lerp(target, 1 - Math.exp(-8 * dt)).normalize();
  camera.up.copy(camUp);
}

/** Switch control scheme, carrying the current heading over. */
function applyControls(): void {
  input.setScheme(hud.aids.controls, ship.orientation, ship.yaw, ship.pitch);
}

/** Attract mode: steer toward the next gap so the title screen shows the game being played. */
function autopilot(): [number, number] {
  const next = obstacles.nextAhead(ship.position.z);
  if (!next) return [0, 0];
  next.gapCenter(tmpGap);
  const dist = Math.max(4, ship.position.z - next.z);
  const max = CONFIG.ship.maxAngle * 0.8;
  const yaw = THREE.MathUtils.clamp(Math.atan2(tmpGap.x - ship.position.x, dist) * 1.6, -max, max);
  const pitch = THREE.MathUtils.clamp(Math.atan2(tmpGap.y - ship.position.y, dist) * 1.6, -max, max);
  return [yaw, pitch];
}

/** Free flight: a plain chase camera behind and above the ship's heading. */
function updateFreeCamera(dt: number, realDt: number): void {
  const C = CONFIG.camera;
  const p = ship.position;
  // Roll + pitch: the camera rides with the ship (above its own wings), so loops work.
  const rolling = input.scheme === 'rollpitch' && state === 'playing';
  const up = rolling ? ship.up : WORLD_UP;
  tmpA.copy(p).addScaledVector(ship.direction, -C.distance).addScaledVector(up, C.height);
  easeCamUp(up, dt);
  camPos.lerp(tmpA, 1 - Math.exp(-9 * dt));
  aimThroughShip();
  camera.position.copy(camPos);
  applyShake(realDt);
  camera.lookAt(camLook);
}

/**
 * Keep the ship at the centre of the screen: aim the camera along the line from the camera through
 * the ship. Computed from the smoothed camera position every frame (not smoothed itself), so the ship
 * never drifts off centre while the camera eases around.
 */
function aimThroughShip(): void {
  const p = ship.position;
  camLook.subVectors(p, camPos);
  if (camLook.lengthSq() < 1e-6) camLook.copy(ship.direction);
  camLook.normalize().multiplyScalar(CONFIG.camera.lookAhead).add(p);
}

function applyShake(realDt: number): void {
  if (shake <= 0) return;
  const s = shake * shake * 0.6;
  camera.position.x += (Math.random() - 0.5) * s;
  camera.position.y += (Math.random() - 0.5) * s;
  shake = Math.max(0, shake - realDt * 1.6);
}

function updateReadout(dt: number): void {
  readoutTimer -= dt;
  if (readoutTimer > 0) return;
  readoutTimer = 0.1;
  const deg = THREE.MathUtils.radToDeg;
  const heading = ((deg(ship.yaw) % 360) + 360) % 360;
  hud.setReadout(`HDG ${heading.toFixed(0).padStart(3, '0')}° · PITCH ${deg(ship.pitch).toFixed(0)}° · ${ship.speed.toFixed(0)} u/s`);
}

function updateCamera(dt: number, realDt: number): void {
  if (mode !== 'tunnel') {
    updateFreeCamera(dt, realDt);
    return;
  }
  const C = CONFIG.camera;
  const f = C.follow;
  const p = ship.position;
  const behind = input.scheme === 'rollpitch' && state !== 'title';
  if (behind) {
    // Roll + pitch: directly behind the ship and above its own wings, a rigid chase camera.
    tmpA.copy(p).addScaledVector(ship.direction, -C.distance).addScaledVector(ship.up, C.height);
    const maxR = CONFIG.tube.radius - 0.6;
    const r = Math.hypot(tmpA.x, tmpA.y);
    if (r > maxR) {
      tmpA.x *= maxR / r;
      tmpA.y *= maxR / r;
    }
  } else {
    // Sit behind the ship, pulled toward the tube axis so the way ahead stays readable.
    tmpA.set(p.x * f, p.y * f + C.height, p.z + C.distance);
    const R = CONFIG.tube.radius - 1.2;
    const rad = Math.hypot(tmpA.x, tmpA.y);
    if (rad > R) tmpA.multiplyScalar(R / rad).setZ(p.z + C.distance);
  }

  const k = state === 'dead' ? 1 - Math.exp(-2 * dt) : 1 - Math.exp(-9 * dt);
  camPos.lerp(tmpA, k);
  aimThroughShip();
  camera.position.copy(camPos);
  applyShake(realDt);
  if (input.scheme === 'rollpitch' && state !== 'title') {
    // Roll + pitch: the camera rolls with the ship, so "up" on screen is always the ship's up.
    easeCamUp(tmpC.copy(WORLD_UP).lerp(ship.up, CONFIG.controls.cameraRollFollow).normalize(), dt);
    camera.lookAt(camLook);
  } else {
    easeCamUp(WORLD_UP, dt);
    camera.lookAt(camLook);
    // Roll the camera slightly with the ship's turn for extra motion feel.
    camera.rotateZ(-ship.yaw * 0.25);
  }

}

/** Widen the field of view with speed, plus a kick while boosting (faster to open than to close). */
function updateFov(dt: number): void {
  const speedT = (baseSpeed - CONFIG.ship.startSpeed) / (CONFIG.ship.maxSpeed - CONFIG.ship.startSpeed);
  const fov = CONFIG.camera.fov + (mode === 'tunnel' ? THREE.MathUtils.clamp(speedT, 0, 1) * 12 : 0) + ship.boost * CONFIG.boost.fovKick;
  if (Math.abs(camera.fov - fov) > 0.01) {
    camera.fov += (fov - camera.fov) * (1 - Math.exp((fov > camera.fov ? -8 : -3) * dt));
    camera.updateProjectionMatrix();
    applyViewport();
  }
}

// --- Main loop -------------------------------------------------------------
let last = performance.now();
const frameTimes: number[] = [];

function frame(now: number): void {
  const realDt = Math.min(0.05, (now - last) / 1000);
  last = now;
  frameTimes.push(realDt);
  if (frameTimes.length > 120) frameTimes.shift();

  if (state === 'dead') {
    deadTime += realDt;
    timeScale += (1 - timeScale) * (1 - Math.exp(-1.5 * realDt));
    if (deadTime > 0.9 && deadTime - realDt <= 0.9) hud.showGameOver(score);
  }
  const dt = paused ? 0 : realDt * timeScale;
  input.update(dt);

  if (state === 'playing') runTime += dt;
  if (mode !== 'tunnel') {
    baseSpeed = CONFIG.space.speed;
    updateBoost(dt);
    fly(dt); // no collisions in free flight
    updateReadout(realDt);
  } else if (state === 'title') {
    const [yaw, pitch] = autopilot();
    ship.speed = CONFIG.ship.startSpeed * 0.8;
    ship.update(dt, yaw, pitch); // attract mode: always the steer scheme, no collisions
    const cp = Math.cos(pitch);
    updateAids(aimDir.set(Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp));
  } else if (state === 'playing') {
    baseSpeed = Math.min(CONFIG.ship.maxSpeed, CONFIG.ship.startSpeed + rings * CONFIG.ship.speedPerRing);
    updateBoost(dt);
    fly(dt);
    updateAids(input.targetDirection(aimDir));
    const hit = checkCollision(ship.prevPosition, ship.position, obstacles.items, hitRadius(hud.aids));
    if (hit.type === 'wall' || hit.type === 'obstacle') {
      crash(hit.point);
    } else if (hit.type === 'passed') {
      // Boosting through a gap scores double: the reward for committing to a line at speed.
      // It counts while the boost is running, or still at least half on as it winds down.
      const boosted = boostLeft > 0 || boostLevel > 0.5;
      rings++;
      if (hit.bonus) {
        // Bonus gap: 10 points (doubled if boosting) and an automatic boost, or an extension.
        score += CONFIG.obstacles.bonusPoints * (boosted ? CONFIG.boost.gapPoints : 1);
        hud.setScore(score, true, 'bonus');
        bonusBurst(hit.obstacle);
        autoBoost();
      } else {
        score += boosted ? CONFIG.boost.gapPoints : 1;
        hud.setScore(score, true, boosted ? 'double' : 'normal');
        passBurst(hit.obstacle, boosted);
      }
      setZone(rings);
    }
  }

  if (state === 'dead' || mode !== 'tunnel') clearAids();
  else cues.update({ dt, ship, obstacles, prediction, camera, aids: hud.aids });
  if (state !== 'dead') emitTrail(dt);

  if (mode === 'tunnel') {
    if (pads.update(dt, ship.position, state === 'playing')) autoBoost();
    const next = obstacles.nextAhead(ship.position.z);
    ship.dimForWall(next ? ship.position.z - (next.z + CONFIG.obstacles.thickness / 2) : null);
    obstacles.update(dt, ship.position.z);
    tube.update(ship.position.z);
    dust.update(ship.position.z);
  }
  particles.update(dt);
  if (blastLight.intensity > 0) blastLight.intensity = Math.max(0, blastLight.intensity * Math.exp(-3.5 * realDt) - 0.5);
  updateCamera(dt, realDt);
  updateFov(dt);
  speedLines.update(state === 'dead' ? 0 : ship.boost, ship.position, ship.direction, camera, mode === 'tunnel');
  if (mode === 'free') {
    ship.dimForWall(null);
    space.update(dt, camera, ship.position);
  } else if (mode === 'sky') {
    ship.dimForWall(null);
    sky.update(dt, camera);
  }
  renderer.setAberration(state === 'dead' ? shake * 0.08 : 0.004 + (baseSpeed - CONFIG.ship.startSpeed) * 0.0006 + ship.boost * 0.03);
  renderer.render();
  requestAnimationFrame(frame);
}

// A link ending in #free opens straight into free flight, #sky into the sky-castle level.
if (location.hash === '#free') startFreeFlight();
else if (location.hash === '#sky') startSky();
else if (location.hash === '#fast') startGame('fast');
else toMenu();
window.addEventListener('hashchange', () => {
  if (location.hash === '#free' && mode !== 'free') startFreeFlight();
  if (location.hash === '#fast') startGame('fast');
  if (location.hash === '#sky' && mode !== 'sky') startSky();
});
requestAnimationFrame(frame);

// Debug/test hooks (used by automated browser tests).
(window as unknown as { __game: unknown }).__game = {
  get state() {
    return state;
  },
  get score() {
    return score;
  },
  get rings() {
    return rings;
  },
  get mode() {
    return mode;
  },
  get prediction() {
    return (
      prediction && {
        outcome: prediction.outcome,
        tti: prediction.timeToImpact,
        strength: prediction.strength,
        x: prediction.point.x,
        y: prediction.point.y,
        z: prediction.obstacle.z,
      }
    );
  },
  aids: hud.aids,
  shadow,
  marker,
  cues,
  ship,
  camera,
  input,
  obstacles,
  fps: () => frameTimes.length / frameTimes.reduce((a, b) => a + b, 0),
  start: (p?: Preset) => startGame(p),
  get tubeRadius() {
    return CONFIG.tube.radius;
  },
  get preset() {
    return preset;
  },
  boost: tryBoost,
  pads,
  get boostState() {
    return { left: boostLeft, level: boostLevel, hold: steerHold, steerScale: input.steerScale, speed: ship.speed, base: baseSpeed };
  },
  pause: (on: boolean) => {
    paused = on;
  },
  startFree: startFreeFlight,
  startSky,
  menu: toMenu,
};
