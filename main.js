import * as THREE from "three";
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js";

const DEV_MODE = new URLSearchParams(window.location.search).has("dev");
const APP_VERSION = "1.2.0";

const CONFIG = {
  nTargets: 9,
  amplitude: 0.3,
  depthOffset: 0.08,
  widths: [0.05, 0.08],
  practiceBlocks: 1,
  acquisitionBlocks: 4,
  retentionBlocks: 2,
  trailMaxPoints: 96,
  trailSampleM: 0.004,
  trailSmoothDiv: 2,
  trailRadial: 5,
  trailWidthMax: 0.009,
  trailWidthMin: 0.0012,
  trailAlphaMax: 0.9,
  trailAlphaMin: 0.06,
  // Deviation color vs target radius R = width/2:
  //   d < 1R  green
  //   1R–2R   green to yellow
  //   2R–3R   yellow to red
  //   d >= 3R red
  trailGreenRadius: 1,
  trailYellowRadius: 2,
  trailRedRadius: 3,
  cursorRadius: 0.012,
  viewDistance: 0.58,
  viewDrop: -0.12,
  rayLength: 0.22,
};

const TLX_ITEMS = [
  { id: "mental", label: "Mental demand", left: "Low", right: "High" },
  { id: "physical", label: "Physical demand", left: "Low", right: "High" },
  { id: "temporal", label: "Temporal demand", left: "Low", right: "High" },
  { id: "performance", label: "Performance", left: "Good", right: "Poor" },
  { id: "effort", label: "Effort", left: "Low", right: "High" },
  { id: "frustration", label: "Frustration", left: "Low", right: "High" },
];

const PHASE_LABEL = {
  practice: "Practice",
  acquisition: "Acquisition",
  retention: "Retention",
};

const GROUP_LABEL = {
  trail: "Trail",
  "no-trail": "No Trail",
};

const COL_GREEN = new THREE.Color(0x3dcc73);
const COL_YELLOW = new THREE.Color(0xf0c14a);
const COL_RED = new THREE.Color(0xe05a5a);

const state = {
  participantId: "P01",
  condition: "trail",
  posture: "seated",
  inputMode: DEV_MODE ? "dev-desktop" : "quest-webxr",
  phase: "setup",
  block: 0,
  blocksTotal: 1,
  targetIndex: 0,
  widthIndex: 0,
  sequence: [],
  seqPos: 0,
  trialActive: false,
  trailEnabled: false,
  waitingForTrigger: false,
  startPos: new THREE.Vector3(),
  startTime: 0,
  pathLength: 0,
  lastCursor: new THREE.Vector3(),
  idealA: new THREE.Vector3(),
  idealB: new THREE.Vector3(),
  targetRadius: 0.04,
  maxDeviation: 0,
  devSum: 0,
  devCount: 0,
  trials: [],
  tlx: { acquisition: null, retention: null },
  nausea: { acquisition: "none", retention: "none" },
  afterBreak: null,
  pendingPhase: null,
  startedAt: null,
  sessionComplete: false,
};

let camera, scene, renderer, taskRoot, cursor, tipHelper, rayLine;
let trailMesh, trailGeom, trailCount = 0;
let trailRaw, trailPosArr, trailColorArr, trailAlphaArr;
let hudPlate, pausePlate;
let targets = [];
let controllers = [];
let activeController = null;
let supabaseClient = null;
const mouseNdc = new THREE.Vector2();
const raycaster = new THREE.Raycaster();
const depthPlane = new THREE.Plane();
const hitPoint = new THREE.Vector3();
const tmpPos = new THREE.Vector3();
const tmpQuat = new THREE.Quaternion();
const tmpFwd = new THREE.Vector3();
const worldUp = new THREE.Vector3(0, 1, 0);
const tmpLine = new THREE.Vector3();
const tmpTo = new THREE.Vector3();
const tmpClosest = new THREE.Vector3();
const tmpColor = new THREE.Color();
const tmpTangent = new THREE.Vector3();
const tmpNormal = new THREE.Vector3();
const tmpBinormal = new THREE.Vector3();
const cr0 = new THREE.Vector3();
const cr1 = new THREE.Vector3();
const cr2 = new THREE.Vector3();
const cr3 = new THREE.Vector3();
const trailSmoothMax = (CONFIG.trailMaxPoints - 1) * CONFIG.trailSmoothDiv + 1;
const trailSmoothPts = Array.from({ length: trailSmoothMax }, () => new THREE.Vector3());

const $ = (id) => document.getElementById(id);

function fittsId(amplitude, width) {
  return Math.log2(amplitude / width + 1);
}

function isoSequence(n) {
  const step = Math.floor(n / 2);
  const order = [];
  let i = 0;
  for (let k = 0; k < n; k += 1) {
    order.push(i);
    i = (i + step) % n;
  }
  return order;
}

function startingWidthIndex() {
  const match = String(state.participantId).match(/(\d+)/);
  const n = match ? Number(match[1]) : 1;
  return n % 2 === 1 ? 0 : 1;
}

function widthIndexForBlock(phase, block) {
  if (phase === "practice") return 1;
  return (startingWidthIndex() + (block - 1)) % CONFIG.widths.length;
}

function makeLapSequence(widthIndex) {
  const width = CONFIG.widths[widthIndex];
  return isoSequence(CONFIG.nTargets).map((targetIndex) => ({
    targetIndex,
    width,
    widthIndex,
  }));
}

function expectedTrialCount() {
  return CONFIG.nTargets * (CONFIG.practiceBlocks + CONFIG.acquisitionBlocks + CONFIG.retentionBlocks);
}

function blocksForPhase(phase) {
  if (phase === "practice") return CONFIG.practiceBlocks;
  if (phase === "acquisition") return CONFIG.acquisitionBlocks;
  return CONFIG.retentionBlocks;
}

function targetPosition(index) {
  const r = CONFIG.amplitude / 2;
  const angle = (index / CONFIG.nTargets) * Math.PI * 2 - Math.PI / 2;
  const z = (index % 2 === 0 ? -1 : 1) * CONFIG.depthOffset;
  return new THREE.Vector3(Math.cos(angle) * r, Math.sin(angle) * r, z);
}

function makeCanvasPlate(widthM, heightM, wpx, hpx) {
  const canvas = document.createElement("canvas");
  canvas.width = wpx;
  canvas.height = hpx;
  const ctx = canvas.getContext("2d");
  const tex = new THREE.CanvasTexture(canvas);
  tex.minFilter = THREE.LinearFilter;
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(widthM, heightM),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false })
  );
  return { canvas, ctx, tex, mesh };
}

function drawPlate(plate, lines, options = {}) {
  const { ctx, canvas, tex } = plate;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = options.bg || "rgba(8, 12, 20, 0.78)";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = options.fill || "#f4f7fb";
  ctx.font = options.font || "bold 36px sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const startY = canvas.height / 2 - ((lines.length - 1) * 46) / 2;
  lines.forEach((line, i) => ctx.fillText(line, canvas.width / 2, startY + i * 46));
  tex.needsUpdate = true;
}

function colorForDeviation(d, radius, out) {
  const r = Math.max(radius, 1e-6);
  if (d <= CONFIG.trailGreenRadius * r) {
    out.copy(COL_GREEN);
    return out;
  }
  if (d >= CONFIG.trailRedRadius * r) {
    out.copy(COL_RED);
    return out;
  }
  if (d <= CONFIG.trailYellowRadius * r) {
    const t = (d - CONFIG.trailGreenRadius * r) / r;
    out.copy(COL_GREEN).lerp(COL_YELLOW, THREE.MathUtils.clamp(t, 0, 1));
    return out;
  }
  const t = (d - CONFIG.trailYellowRadius * r) / r;
  out.copy(COL_YELLOW).lerp(COL_RED, THREE.MathUtils.clamp(t, 0, 1));
  return out;
}

function perpDistance(point, a, b) {
  tmpLine.subVectors(b, a);
  const lenSq = tmpLine.lengthSq();
  if (lenSq < 1e-12) return point.distanceTo(a);
  const t = tmpTo.subVectors(point, a).dot(tmpLine) / lenSq;
  tmpClosest.copy(a).addScaledVector(tmpLine, t);
  return point.distanceTo(tmpClosest);
}

function rawPoint(i, out) {
  const j = Math.max(0, Math.min(trailCount - 1, i)) * 3;
  out.set(trailRaw[j], trailRaw[j + 1], trailRaw[j + 2]);
}

function catmullRomVec(p0, p1, p2, p3, t, out) {
  const t2 = t * t;
  const t3 = t2 * t;
  out.x = 0.5 * ((2 * p1.x) + (-p0.x + p2.x) * t + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3);
  out.y = 0.5 * ((2 * p1.y) + (-p0.y + p2.y) * t + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 + (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3);
  out.z = 0.5 * ((2 * p1.z) + (-p0.z + p2.z) * t + (2 * p0.z - 5 * p1.z + 4 * p2.z - p3.z) * t2 + (-p0.z + 3 * p1.z - 3 * p2.z + p3.z) * t3);
  return out;
}

function makeTrailMaterial() {
  const mat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  mat.customProgramCacheKey = () => "trail-alpha";
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute float alpha;\nvarying float vTrailAlpha;")
      .replace("#include <color_vertex>", "#include <color_vertex>\nvTrailAlpha = alpha;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying float vTrailAlpha;")
      .replace("vec4 diffuseColor = vec4( diffuse, opacity );", "vec4 diffuseColor = vec4( diffuse, opacity * vTrailAlpha );");
  };
  return mat;
}

function initTrailMesh() {
  const radial = CONFIG.trailRadial;
  const maxVerts = trailSmoothMax * radial;
  trailRaw = new Float32Array(CONFIG.trailMaxPoints * 3);
  trailPosArr = new Float32Array(maxVerts * 3);
  trailColorArr = new Float32Array(maxVerts * 3);
  trailAlphaArr = new Float32Array(maxVerts);

  const indices = [];
  for (let i = 0; i < trailSmoothMax - 1; i += 1) {
    for (let k = 0; k < radial; k += 1) {
      const a = i * radial + k;
      const b = i * radial + ((k + 1) % radial);
      const c = (i + 1) * radial + k;
      const d = (i + 1) * radial + ((k + 1) % radial);
      indices.push(a, b, c, b, d, c);
    }
  }

  trailGeom = new THREE.BufferGeometry();
  trailGeom.setAttribute("position", new THREE.BufferAttribute(trailPosArr, 3));
  trailGeom.setAttribute("color", new THREE.BufferAttribute(trailColorArr, 3));
  trailGeom.setAttribute("alpha", new THREE.BufferAttribute(trailAlphaArr, 1));
  trailGeom.setIndex(indices);
  trailGeom.setDrawRange(0, 0);
  trailGeom.computeBoundingSphere();

  trailMesh = new THREE.Mesh(trailGeom, makeTrailMaterial());
  trailMesh.frustumCulled = false;
  trailMesh.visible = false;
  trailMesh.renderOrder = 2;
  scene.add(trailMesh);
}

function rebuildTrailMesh() {
  if (!trailMesh) return;
  if (!state.trailEnabled || trailCount < 2) {
    trailMesh.visible = false;
    trailGeom.setDrawRange(0, 0);
    return;
  }

  const div = CONFIG.trailSmoothDiv;
  let n = 0;
  for (let i = 0; i < trailCount - 1; i += 1) {
    rawPoint(i - 1, cr0);
    rawPoint(i, cr1);
    rawPoint(i + 1, cr2);
    rawPoint(i + 2, cr3);
    const lastSeg = i === trailCount - 2;
    const kMax = lastSeg ? div : div;
    for (let k = 0; k < kMax; k += 1) {
      catmullRomVec(cr0, cr1, cr2, cr3, k / div, trailSmoothPts[n]);
      n += 1;
    }
  }
  rawPoint(trailCount - 1, trailSmoothPts[n]);
  n += 1;

  const radial = CONFIG.trailRadial;
  tmpTangent.subVectors(trailSmoothPts[Math.min(1, n - 1)], trailSmoothPts[0]);
  if (tmpTangent.lengthSq() < 1e-12) tmpTangent.set(0, 0, -1);
  tmpTangent.normalize();
  tmpNormal.crossVectors(worldUp, tmpTangent);
  if (tmpNormal.lengthSq() < 1e-12) tmpNormal.set(1, 0, 0);
  tmpNormal.normalize();
  tmpBinormal.crossVectors(tmpTangent, tmpNormal).normalize();

  let v = 0;
  for (let i = 0; i < n; i += 1) {
    const p = trailSmoothPts[i];
    if (i < n - 1) {
      tmpTangent.subVectors(trailSmoothPts[i + 1], p);
      if (tmpTangent.lengthSq() > 1e-12) tmpTangent.normalize();
    }
    tmpNormal.crossVectors(worldUp, tmpTangent);
    if (tmpNormal.lengthSq() < 1e-12) tmpNormal.crossVectors(tmpFwd.set(1, 0, 0), tmpTangent);
    if (tmpNormal.lengthSq() < 1e-12) tmpNormal.set(0, 0, 1);
    tmpNormal.normalize();
    tmpBinormal.crossVectors(tmpTangent, tmpNormal).normalize();

    const u = n === 1 ? 1 : i / (n - 1);
    const width = CONFIG.trailWidthMin + (CONFIG.trailWidthMax - CONFIG.trailWidthMin) * u;
    const alpha = CONFIG.trailAlphaMin + (CONFIG.trailAlphaMax - CONFIG.trailAlphaMin) * u;
    const dev = perpDistance(p, state.idealA, state.idealB);
    colorForDeviation(dev, state.targetRadius, tmpColor);

    for (let k = 0; k < radial; k += 1) {
      const a = (k / radial) * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      trailPosArr[v * 3] = p.x + (tmpNormal.x * ca + tmpBinormal.x * sa) * width;
      trailPosArr[v * 3 + 1] = p.y + (tmpNormal.y * ca + tmpBinormal.y * sa) * width;
      trailPosArr[v * 3 + 2] = p.z + (tmpNormal.z * ca + tmpBinormal.z * sa) * width;
      trailColorArr[v * 3] = tmpColor.r;
      trailColorArr[v * 3 + 1] = tmpColor.g;
      trailColorArr[v * 3 + 2] = tmpColor.b;
      trailAlphaArr[v] = alpha;
      v += 1;
    }
  }

  trailGeom.attributes.position.needsUpdate = true;
  trailGeom.attributes.color.needsUpdate = true;
  trailGeom.attributes.alpha.needsUpdate = true;
  trailGeom.setDrawRange(0, Math.max(0, n - 1) * radial * 6);
  trailMesh.visible = true;
}

function initScene() {
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0b0d12);

  camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.01, 20);
  camera.position.set(0, 1.4, 0.9);

  scene.add(new THREE.AmbientLight(0xffffff, 0.6));
  const key = new THREE.DirectionalLight(0xffffff, 1.05);
  key.position.set(0.3, 1.6, 0.6);
  scene.add(key);

  const floor = new THREE.GridHelper(3, 12, 0x243044, 0x1a2230);
  floor.position.y = 0;
  scene.add(floor);

  taskRoot = new THREE.Group();
  taskRoot.position.set(0, 1.25, -0.58);
  scene.add(taskRoot);

  const workspace = new THREE.GridHelper(0.7, 14, 0x2c3a50, 0x1a2230);
  workspace.rotation.x = Math.PI / 2;
  workspace.position.z = 0.16;
  taskRoot.add(workspace);

  for (let i = 0; i < CONFIG.nTargets; i += 1) {
    const mat = new THREE.MeshStandardMaterial({
      color: 0x6b778c,
      roughness: 0.45,
      metalness: 0.05,
      emissive: 0x000000,
      transparent: true,
    });
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.5, 32, 24), mat);
    mesh.userData.index = i;
    taskRoot.add(mesh);
    targets.push(mesh);
  }

  cursor = new THREE.Mesh(
    new THREE.SphereGeometry(CONFIG.cursorRadius, 20, 16),
    new THREE.MeshStandardMaterial({
      color: 0x7ed0ff,
      emissive: 0x12384a,
      roughness: 0.3,
    })
  );
  scene.add(cursor);

  tipHelper = new THREE.Mesh(
    new THREE.ConeGeometry(0.01, 0.03, 12),
    new THREE.MeshStandardMaterial({ color: 0x7ed0ff, emissive: 0x0a3044 })
  );
  tipHelper.rotation.x = -Math.PI / 2;
  scene.add(tipHelper);

  const rayGeom = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0, 0, -CONFIG.rayLength),
  ]);
  rayLine = new THREE.Line(rayGeom, new THREE.LineBasicMaterial({ color: 0x7ed0ff }));
  scene.add(rayLine);

  initTrailMesh();

  hudPlate = makeCanvasPlate(0.5, 0.12, 1024, 256);
  hudPlate.mesh.position.set(0, 0.28, 0);
  taskRoot.add(hudPlate.mesh);

  pausePlate = makeCanvasPlate(0.55, 0.2, 1024, 384);
  pausePlate.mesh.position.set(0, 0.02, 0.12);
  pausePlate.mesh.visible = false;
  taskRoot.add(pausePlate.mesh);

  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.xr.enabled = true;
  renderer.xr.setReferenceSpaceType("local-floor");
  $("canvas-host").appendChild(renderer.domElement);

  for (let i = 0; i < 2; i += 1) {
    const controller = renderer.xr.getController(i);
    controller.addEventListener("select", onSelect);
    controller.addEventListener("connected", () => {
      if (!activeController) activeController = controller;
    });
    scene.add(controller);
    controllers.push(controller);
  }

  renderer.xr.addEventListener("sessionstart", () => {
    state.inputMode = "quest-webxr";
    window.setTimeout(recenterTask, 120);
    if (state.pendingPhase) {
      const phase = state.pendingPhase;
      state.pendingPhase = null;
      startPhase(phase);
    }
  });
  renderer.xr.addEventListener("sessionend", () => {
    pausePlate.mesh.visible = false;
    state.waitingForTrigger = false;
    updateEnterVrButton();
  });

  window.addEventListener("resize", onResize);
  window.addEventListener("mousemove", onMouseMove);
  window.addEventListener("wheel", onWheel, { passive: false });
  window.addEventListener("mousedown", onMouseDown);
  renderer.setAnimationLoop(animate);
}

function onResize() {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
}

function recenterTask() {
  const cam = renderer.xr.getCamera();
  cam.updateMatrixWorld();
  cam.getWorldPosition(tmpPos);
  cam.getWorldQuaternion(tmpQuat);
  tmpFwd.set(0, 0, -1).applyQuaternion(tmpQuat);
  tmpFwd.y = 0;
  if (tmpFwd.lengthSq() < 1e-6) tmpFwd.set(0, 0, -1);
  tmpFwd.normalize();
  const pos = tmpPos.clone().addScaledVector(tmpFwd, CONFIG.viewDistance);
  pos.y = tmpPos.y + CONFIG.viewDrop;
  taskRoot.position.copy(pos);
  const look = tmpPos.clone();
  look.y = pos.y;
  taskRoot.lookAt(look);
}

function pointerWorld() {
  return cursor.position.clone();
}

function updatePointerFromXR() {
  let source = activeController;
  if (!source || source.position.lengthSq() === 0) {
    source = controllers.find((c) => c.visible) || controllers[0];
  }
  if (!source) return;
  source.getWorldPosition(tmpPos);
  source.getWorldQuaternion(tmpQuat);
  cursor.position.copy(tmpPos);
  tipHelper.position.copy(tmpPos);
  tipHelper.quaternion.copy(tmpQuat);
  rayLine.position.copy(tmpPos);
  rayLine.quaternion.copy(tmpQuat);
  activeController = source;
}

function onMouseMove(event) {
  if (!DEV_MODE || renderer.xr.isPresenting) return;
  const rect = renderer.domElement.getBoundingClientRect();
  mouseNdc.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
  mouseNdc.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
  depthPlane.set(new THREE.Vector3(0, 0, 1), -cursor.position.z);
  raycaster.setFromCamera(mouseNdc, camera);
  if (raycaster.ray.intersectPlane(depthPlane, hitPoint)) {
    cursor.position.x = hitPoint.x;
    cursor.position.y = hitPoint.y;
  }
}

function onWheel(event) {
  if (!DEV_MODE || renderer.xr.isPresenting) return;
  if (!$("panel").classList.contains("hidden")) return;
  event.preventDefault();
  cursor.position.z = THREE.MathUtils.clamp(cursor.position.z - event.deltaY * 0.00045, -0.2, 0.2);
}

function onMouseDown(event) {
  if (!DEV_MODE || event.button !== 0 || renderer.xr.isPresenting) return;
  if (!$("panel").classList.contains("hidden")) return;
  event.preventDefault();
  onSelect();
}

function onSelect() {
  if (state.waitingForTrigger) {
    const next = state.afterBreak;
    state.afterBreak = null;
    state.waitingForTrigger = false;
    pausePlate.mesh.visible = false;
    if (typeof next === "function") next();
    return;
  }
  if (state.trialActive) endTrial();
}

function layoutTargets(activeWidth) {
  targets.forEach((mesh, i) => {
    mesh.position.copy(targetPosition(i));
    mesh.scale.setScalar(activeWidth);
  });
}

function setTargetAppearance(activeIndex) {
  targets.forEach((mesh, i) => {
    const active = i === activeIndex;
    mesh.material.color.set(active ? 0xf0c14a : 0x6b778c);
    mesh.material.emissive.set(active ? 0x5a3a00 : 0x000000);
    mesh.material.opacity = active ? 1 : 0.55;
    mesh.material.transparent = !active;
  });
}

function clearTrail() {
  trailCount = 0;
  if (trailGeom) trailGeom.setDrawRange(0, 0);
  if (trailMesh) trailMesh.visible = false;
}

function pushTrail(point) {
  if (trailCount >= CONFIG.trailMaxPoints) {
    trailRaw.copyWithin(0, 3);
    trailCount -= 1;
  }
  const i = trailCount * 3;
  trailRaw[i] = point.x;
  trailRaw[i + 1] = point.y;
  trailRaw[i + 2] = point.z;
  trailCount += 1;
  rebuildTrailMesh();
}

function noteDeviation(point) {
  const d = perpDistance(point, state.idealA, state.idealB);
  if (d > state.maxDeviation) state.maxDeviation = d;
  state.devSum += d;
  state.devCount += 1;
  return d;
}

function startPhase(phase) {
  state.phase = phase;
  state.block = 1;
  state.blocksTotal = blocksForPhase(phase);
  if (phase === "practice") {
    state.trailEnabled = false;
    if (!state.startedAt) state.startedAt = new Date().toISOString();
  } else if (phase === "acquisition") {
    state.trailEnabled = state.condition === "trail";
  } else {
    state.trailEnabled = false;
  }
  state.sequence = makeLapSequence(widthIndexForBlock(phase, state.block));
  state.seqPos = 0;
  if (trailMesh) trailMesh.visible = false;
  showHud();
  startTrial();
}

function startTrial() {
  const item = state.sequence[state.seqPos];
  state.targetIndex = item.targetIndex;
  state.widthIndex = item.widthIndex;
  layoutTargets(item.width);
  setTargetAppearance(item.targetIndex);
  clearTrail();
  state.startPos.copy(cursor.position);
  state.lastCursor.copy(cursor.position);
  state.pathLength = 0;
  state.maxDeviation = 0;
  state.devSum = 0;
  state.devCount = 0;
  state.targetRadius = item.width / 2;
  state.idealA.copy(state.startPos);
  state.idealB.copy(targetWorld(item.targetIndex));
  state.startTime = performance.now();
  state.trialActive = true;
  noteDeviation(cursor.position);
  if (state.trailEnabled) pushTrail(cursor.position);
  updateHud();
}

function targetWorld(index) {
  return taskRoot.localToWorld(targetPosition(index));
}

function endTrial() {
  if (!state.trialActive) return;
  state.trialActive = false;
  const item = state.sequence[state.seqPos];
  const target = targetWorld(item.targetIndex);
  const end = pointerWorld();
  const error = end.distanceTo(target);
  const hit = error <= item.width / 2;
  const mt = performance.now() - state.startTime;
  const straight = state.startPos.distanceTo(target);
  const pathEfficiency = state.pathLength > 1e-6 ? straight / state.pathLength : 0;
  const meanDev = state.devCount > 0 ? state.devSum / state.devCount : 0;

  state.trials.push({
    participant_id: state.participantId,
    condition: state.condition,
    posture: state.posture,
    input_mode: state.inputMode,
    phase: state.phase,
    block: state.block,
    trial: state.seqPos + 1,
    target_id: item.targetIndex,
    target_x: round(target.x),
    target_y: round(target.y),
    target_z: round(target.z),
    width: item.width,
    amplitude: CONFIG.amplitude,
    id_bits: round(fittsId(CONFIG.amplitude, item.width), 4),
    start_x: round(state.startPos.x),
    start_y: round(state.startPos.y),
    start_z: round(state.startPos.z),
    end_x: round(end.x),
    end_y: round(end.y),
    end_z: round(end.z),
    endpoint_error: round(error, 5),
    hit: hit ? 1 : 0,
    movement_time_ms: Math.round(mt),
    path_length: round(state.pathLength, 5),
    path_efficiency: round(pathEfficiency, 4),
    max_deviation: round(state.maxDeviation, 5),
    mean_deviation: round(meanDev, 5),
    timestamp: new Date().toISOString(),
  });

  flashTarget(item.targetIndex, hit);
  state.seqPos += 1;

  if (state.seqPos >= state.sequence.length) {
    const finishedBlock = state.block;
    const lastBlock = state.block >= state.blocksTotal;
    if (lastBlock) {
      afterPhaseComplete();
    } else {
      offerVrContinue(
        `Block ${finishedBlock} of ${state.blocksTotal} done`,
        "If you feel fine, press the trigger to continue. If you feel nauseous, take off the headset.",
        () => {
          state.block += 1;
          state.sequence = makeLapSequence(widthIndexForBlock(state.phase, state.block));
          state.seqPos = 0;
          startTrial();
        }
      );
    }
    return;
  }
  window.setTimeout(startTrial, DEV_MODE ? 40 : 250);
}

function afterPhaseComplete() {
  if (state.phase === "practice") {
    offerVrContinue(
      "Practice done",
      state.condition === "trail"
        ? "Follow the controller trail. Press the trigger for the training blocks."
        : "Now with no trail. Press the trigger for the training blocks.",
      () => startPhase("acquisition")
    );
    return;
  }
  endXrSession().then(() => {
    if (state.phase === "acquisition") {
      openTlx("acquisition", () => {
        showBreak(
          "Retention test",
          "Enter VR again. Everyone now does the task with no trail. Try to be as accurate as before.",
          () => prepareXrPhase("retention")
        );
      });
    } else {
      openTlx("retention", () => {
        state.sessionComplete = true;
        showDone();
      });
    }
  });
}

function offerVrContinue(title, body, onContinue) {
  state.trialActive = false;
  state.waitingForTrigger = true;
  state.afterBreak = onContinue;
  pausePlate.mesh.visible = true;
  drawPlate(pausePlate, [title, body, "Press the trigger to continue"], { font: "bold 30px sans-serif" });
  updateHud();
}

function flashTarget(index, hit) {
  const mesh = targets[index];
  mesh.material.emissive.set(hit ? 0x0d5a24 : 0x5a1010);
  mesh.material.color.set(hit ? 0x3dcc73 : 0xe05a5a);
}

function animate() {
  if (renderer.xr.isPresenting) {
    updatePointerFromXR();
    rayLine.visible = true;
    tipHelper.visible = true;
  } else {
    rayLine.visible = false;
    tipHelper.visible = DEV_MODE;
  }

  if (state.trialActive) {
    const cursorPos = cursor.position;
    const step = cursorPos.distanceTo(state.lastCursor);
    if (step > 0) state.pathLength += step;
    if (step >= CONFIG.trailSampleM) {
      noteDeviation(cursorPos);
      if (state.trailEnabled) pushTrail(cursorPos);
    }
    state.lastCursor.copy(cursorPos);
  }
  renderer.render(scene, camera);
}

function round(n, d = 4) {
  const f = 10 ** d;
  return Math.round(n * f) / f;
}

function showHud() {
  if (DEV_MODE && !renderer.xr.isPresenting) $("hud").classList.remove("hidden");
  updateHud();
}

function hideHud() {
  $("hud").classList.add("hidden");
}

function updateHud() {
  const trail = state.trailEnabled ? "Trail ON" : "Trail OFF";
  const block = state.sequence.length
    ? `Block ${state.block}/${state.blocksTotal}`
    : "";
  const trial = state.sequence.length
    ? `Trial ${Math.min(state.seqPos + 1, state.sequence.length)}/${state.sequence.length}`
    : "";
  const phase = PHASE_LABEL[state.phase] || "";
  $("hud-phase").textContent = phase;
  $("hud-block").textContent = block;
  $("hud-trial").textContent = trial;
  $("hud-status").textContent = `${trail}. Controller tip + trigger`;
  if (hudPlate) {
    drawPlate(hudPlate, [phase, `${block}   ${trial}`, trail]);
  }
}

function hidePanel() {
  $("panel").classList.add("hidden");
}

function showPanel(viewId) {
  $("panel").classList.remove("hidden");
  ["view-setup", "view-instructions", "view-break", "view-tlx", "view-done"].forEach((id) => {
    $(id).classList.toggle("hidden", id !== viewId);
  });
  updateEnterVrButton();
}

function showBreak(title, body, onContinue) {
  hideHud();
  $("break-title").textContent = title;
  $("break-body").textContent = body;
  state.afterBreak = onContinue;
  showPanel("view-break");
}

function openTlx(which, then) {
  hideHud();
  $("tlx-title").textContent =
    which === "acquisition"
      ? "Workload: after the training blocks"
      : "Workload: after the retention test";
  $("nausea-check").value = "none";
  const host = $("tlx-scales");
  host.innerHTML = "";
  TLX_ITEMS.forEach((item) => {
    const lab = document.createElement("label");
    lab.innerHTML = `${item.label} <span class="val" id="tlx-val-${item.id}">50</span>
      <input type="range" min="0" max="100" value="50" id="tlx-${item.id}" />
      <div class="scale-ends"><span>${item.left}</span><span>${item.right}</span></div>`;
    host.appendChild(lab);
    lab.querySelector("input").addEventListener("input", (e) => {
      $(`tlx-val-${item.id}`).textContent = e.target.value;
    });
  });
  $("btn-tlx").onclick = () => {
    const nausea = $("nausea-check").value;
    state.nausea[which] = nausea;
    if (nausea === "stop") {
      state.sessionComplete = false;
      showDone();
      return;
    }
    const scores = {};
    TLX_ITEMS.forEach((item) => {
      scores[item.id] = Number($(`tlx-${item.id}`).value);
    });
    scores.raw_mean = TLX_ITEMS.reduce((s, item) => s + scores[item.id], 0) / TLX_ITEMS.length;
    state.tlx[which] = scores;
    then();
  };
  showPanel("view-tlx");
}

function csvEscape(v) {
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function csvColumns() {
  return [
    "participant_id", "condition", "posture", "input_mode", "phase", "block", "trial", "target_id",
    "target_x", "target_y", "target_z", "width", "amplitude", "id_bits",
    "start_x", "start_y", "start_z", "end_x", "end_y", "end_z",
    "endpoint_error", "hit", "movement_time_ms", "path_length", "path_efficiency",
    "max_deviation", "mean_deviation",
    "timestamp",
  ];
}

function toCsv() {
  const cols = csvColumns();
  const lines = [cols.join(",")];
  state.trials.forEach((row) => {
    lines.push(cols.map((c) => csvEscape(row[c] ?? "")).join(","));
  });
  return lines.join("\n");
}

function payload() {
  return {
    participant_id: state.participantId,
    condition: state.condition,
    posture: state.posture,
    input_mode: state.inputMode,
    app_version: APP_VERSION,
    started_at: state.startedAt,
    completed_at: new Date().toISOString(),
    session_complete: state.sessionComplete,
    config: CONFIG,
    tlx: state.tlx,
    nausea: state.nausea,
    trials: state.trials,
    csv: toCsv(),
  };
}

function download(filename, text, mime) {
  const blob = new Blob([text], { type: mime });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

function fileStem() {
  return `pointing_${state.participantId}_${state.condition}`;
}

function supabaseConfigured() {
  return Boolean(
    SUPABASE_URL &&
    SUPABASE_ANON_KEY &&
    !String(SUPABASE_URL).includes("YOUR_PROJECT") &&
    String(SUPABASE_ANON_KEY) !== "YOUR_ANON_KEY" &&
    String(SUPABASE_URL).startsWith("http")
  );
}

function getSupabase() {
  if (!supabaseConfigured()) return null;
  if (!supabaseClient) {
    supabaseClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return supabaseClient;
}

async function ingestToLaptop() {
  const status = $("ingest-status");
  status.className = "muted";
  status.textContent = "Sending to the laptop…";
  try {
    const res = await fetch("/ingest", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload()),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const info = await res.json();
    status.className = "ok";
    status.textContent = `Saved on the laptop: ${info.saved || "ok"}`;
    return true;
  } catch (err) {
    status.className = "err";
    status.textContent = `Could not send (${err.message}). Use Download CSV or JSON and copy the files from the Quest.`;
    return false;
  }
}

function isSessionComplete() {
  if (!state.sessionComplete) return false;
  if (!state.tlx.acquisition || !state.tlx.retention) return false;
  const n = state.trials.length;
  return n === expectedTrialCount();
}

async function saveToSupabase() {
  const status = $("cloud-status");
  const btn = $("btn-cloud");
  status.className = "muted";
  if (!isSessionComplete()) {
    status.className = "err";
    status.textContent = "This session is not complete, so it was not sent to the cloud. Download CSV or JSON as a backup.";
    btn.classList.add("hidden");
    return false;
  }
  if (!getSupabase()) {
    status.className = "err";
    status.textContent = "Cloud save is not set up. Copy config.example.js to config.js and add the project URL and anon key.";
    btn.classList.add("hidden");
    return false;
  }
  btn.classList.remove("hidden");
  btn.disabled = true;
  status.textContent = "Saving the session to the cloud database…";
  try {
    const { error } = await getSupabase().from("sessions").insert({
      participant_code: state.participantId,
      group: state.condition,
      posture: state.posture,
      started_at: state.startedAt,
      completed_at: new Date().toISOString(),
      tlx: state.tlx,
      nausea: state.nausea,
      app_version: APP_VERSION,
      trials: state.trials,
    });
    if (error) throw error;
    status.className = "ok";
    status.textContent = "Saved to the cloud database.";
    btn.disabled = false;
    btn.classList.add("hidden");
    return true;
  } catch (err) {
    status.className = "err";
    status.textContent = `Could not save to the cloud database (${err.message}). Download CSV or JSON as a backup.`;
    btn.disabled = false;
    btn.classList.remove("hidden");
    return false;
  }
}

function showDone() {
  hideHud();
  const n = state.trials.length;
  const hits = state.trials.filter((t) => t.hit).length;
  const group = GROUP_LABEL[state.condition] || state.condition;
  $("done-summary").textContent = `${n} trials, ${hits} hits. Condition: ${group}. Posture: ${state.posture}.`;
  $("btn-csv").onclick = () => download(`${fileStem()}.csv`, toCsv(), "text/csv");
  $("btn-json").onclick = () =>
    download(`${fileStem()}.json`, JSON.stringify(payload(), null, 2), "application/json");
  $("btn-ingest").onclick = () => ingestToLaptop();
  $("btn-cloud").onclick = () => saveToSupabase();
  showPanel("view-done");
  ingestToLaptop();
  saveToSupabase();
}

async function startXrSession() {
  if (!navigator.xr) throw new Error("WebXR is not available in this browser");
  const session = await navigator.xr.requestSession("immersive-vr", {
    optionalFeatures: ["local-floor", "bounded-floor"],
  });
  await renderer.xr.setSession(session);
}

function endXrSession() {
  const session = renderer.xr.getSession();
  if (!session) return Promise.resolve();
  return session.end();
}

function prepareXrPhase(phase) {
  state.pendingPhase = phase;
  hidePanel();
  updateEnterVrButton();
  if (DEV_MODE && !renderer.xr.isPresenting) {
    state.pendingPhase = null;
    startPhase(phase);
  }
}

function updateEnterVrButton() {
  const btn = $("btn-enter-vr");
  const hint = $("xr-hint");
  const presenting = renderer && renderer.xr.isPresenting;
  const panelOpen = !$("panel").classList.contains("hidden");
  const waitingToEnter = Boolean(state.pendingPhase) && !presenting;
  const show = !DEV_MODE && (waitingToEnter || (!panelOpen && !presenting && state.phase !== "setup"));
  btn.classList.toggle("hidden", !show || presenting);
  hint.classList.toggle("hidden", presenting || panelOpen || DEV_MODE);
}

function wireUi() {
  $("btn-continue-setup").addEventListener("click", () => {
    const id = $("participant-id").value.trim() || "P01";
    if (!$("consent").checked || !$("screen-ok").checked) {
      alert("To continue, confirm consent and that you feel well enough to use the headset.");
      return;
    }
    state.participantId = id;
    state.condition = $("condition").value;
    state.posture = $("posture").value;
    showPanel("view-instructions");
  });
  $("btn-start").addEventListener("click", () => {
    prepareXrPhase("practice");
  });
  $("btn-resume").addEventListener("click", () => {
    if (typeof state.afterBreak === "function") state.afterBreak();
  });
  $("btn-enter-vr").addEventListener("click", async () => {
    try {
      if (!state.pendingPhase && state.phase === "setup") {
        state.pendingPhase = "practice";
      }
      hidePanel();
      await startXrSession();
    } catch (err) {
      alert(`Could not enter VR: ${err.message}. On Quest, open this page at http://127.0.0.1 (adb reverse) or over HTTPS.`);
      updateEnterVrButton();
    }
  });
}

function boot() {
  if (DEV_MODE) {
    $("dev-banner").classList.remove("hidden");
    state.inputMode = "dev-desktop";
    window.__study = {
      state,
      CONFIG,
      GROUP_LABEL,
      endTrial,
      onSelect,
      startPhase,
      trailVisible: () => Boolean(trailMesh && trailMesh.visible),
      trailPointCount: () => trailCount,
    };
  }
  initScene();
  layoutTargets(CONFIG.widths[1]);
  setTargetAppearance(-1);
  wireUi();
  showPanel("view-setup");
  if (navigator.xr && navigator.xr.isSessionSupported) {
    navigator.xr.isSessionSupported("immersive-vr").then((ok) => {
      if (!ok) $("xr-hint").textContent = "This browser does not offer immersive-vr. Use Quest Browser.";
    });
  }
}

boot();
