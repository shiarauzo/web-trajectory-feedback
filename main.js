import * as THREE from "three";

const DEV_MODE = new URLSearchParams(window.location.search).has("dev");

const CONFIG = {
  nTargets: 9,
  amplitude: 0.3,
  depthOffset: 0.08,
  widths: [0.05, 0.08],
  practiceTrials: 9,
  acquisitionBlocks: 4,
  retentionBlocks: 2,
  trailMaxPoints: 400,
  trailSampleM: 0.003,
  cursorRadius: 0.012,
  viewDistance: 0.58,
  viewDrop: -0.12,
  rayLength: 0.22,
};

const TLX_ITEMS = [
  { id: "mental", label: "Demanda mental", left: "Baja", right: "Alta" },
  { id: "physical", label: "Demanda física", left: "Baja", right: "Alta" },
  { id: "temporal", label: "Demanda temporal", left: "Baja", right: "Alta" },
  { id: "performance", label: "Rendimiento", left: "Bueno", right: "Malo" },
  { id: "effort", label: "Esfuerzo", left: "Bajo", right: "Alto" },
  { id: "frustration", label: "Frustración", left: "Baja", right: "Alta" },
];

const PHASE_LABEL = {
  practice: "Práctica",
  acquisition: "Adquisición",
  retention: "Retención",
};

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
  trials: [],
  tlx: { acquisition: null, retention: null },
  nausea: { acquisition: "none", retention: "none" },
  afterBreak: null,
  pendingPhase: null,
};

let camera, scene, renderer, taskRoot, cursor, tipHelper, rayLine;
let trailLine, trailPositions, trailCount = 0;
let hudPlate, pausePlate;
let targets = [];
let controllers = [];
let activeController = null;
const mouseNdc = new THREE.Vector2();
const raycaster = new THREE.Raycaster();
const depthPlane = new THREE.Plane();
const hitPoint = new THREE.Vector3();
const tmpPos = new THREE.Vector3();
const tmpQuat = new THREE.Quaternion();
const tmpFwd = new THREE.Vector3();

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

function makeBlockSequence(includeBothWidths) {
  const order = isoSequence(CONFIG.nTargets);
  const widths = includeBothWidths ? CONFIG.widths : [CONFIG.widths[1]];
  const seq = [];
  widths.forEach((width, wi) => {
    order.forEach((targetIndex) => {
      seq.push({ targetIndex, width, widthIndex: wi });
    });
  });
  return seq;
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

  trailPositions = new Float32Array(CONFIG.trailMaxPoints * 3);
  const trailGeom = new THREE.BufferGeometry();
  trailGeom.setAttribute("position", new THREE.BufferAttribute(trailPositions, 3));
  trailGeom.setDrawRange(0, 0);
  trailLine = new THREE.Line(
    trailGeom,
    new THREE.LineBasicMaterial({ color: 0xffe08a, transparent: true, opacity: 0.95 })
  );
  trailLine.visible = false;
  scene.add(trailLine);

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
  trailLine.geometry.setDrawRange(0, 0);
  trailLine.geometry.attributes.position.needsUpdate = true;
}

function pushTrail(point) {
  if (trailCount >= CONFIG.trailMaxPoints) return;
  const i = trailCount * 3;
  trailPositions[i] = point.x;
  trailPositions[i + 1] = point.y;
  trailPositions[i + 2] = point.z;
  trailCount += 1;
  trailLine.geometry.setDrawRange(0, trailCount);
  trailLine.geometry.attributes.position.needsUpdate = true;
}

function startPhase(phase) {
  state.phase = phase;
  if (phase === "practice") {
    state.block = 1;
    state.blocksTotal = 1;
    state.sequence = makeBlockSequence(false);
    state.trailEnabled = false;
  } else if (phase === "acquisition") {
    state.block = 1;
    state.blocksTotal = CONFIG.acquisitionBlocks;
    state.sequence = makeBlockSequence(true);
    state.trailEnabled = state.condition === "trail";
  } else if (phase === "retention") {
    state.block = 1;
    state.blocksTotal = CONFIG.retentionBlocks;
    state.sequence = makeBlockSequence(true);
    state.trailEnabled = false;
  }
  state.seqPos = 0;
  trailLine.visible = state.trailEnabled;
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
  state.startTime = performance.now();
  state.trialActive = true;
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
        `Bloque ${finishedBlock} de ${state.blocksTotal} terminado`,
        "Si estás bien, pulsa el gatillo para continuar. Si hay náuseas, quítate el visor.",
        () => {
          state.block += 1;
          state.seqPos = 0;
          startTrial();
        }
      );
    }
    return;
  }
  window.setTimeout(startTrial, 250);
}

function afterPhaseComplete() {
  if (state.phase === "practice") {
    offerVrContinue(
      "Práctica terminada",
      state.condition === "trail"
        ? "Sigue el rastro del control. Gatillo para los bloques de práctica."
        : "Ahora sin rastro. Gatillo para los bloques de práctica.",
      () => startPhase("acquisition")
    );
    return;
  }
  endXrSession().then(() => {
    if (state.phase === "acquisition") {
      openTlx("acquisition", () => {
        showBreak(
          "Prueba de retención",
          "Vuelve a entrar a VR. Ahora todos hacen la tarea sin rastro. Intenta ser precisa o preciso como antes.",
          () => prepareXrPhase("retention")
        );
      });
    } else {
      openTlx("retention", showDone);
    }
  });
}

function offerVrContinue(title, body, onContinue) {
  state.trialActive = false;
  state.waitingForTrigger = true;
  state.afterBreak = onContinue;
  pausePlate.mesh.visible = true;
  drawPlate(pausePlate, [title, body, "Gatillo para continuar"], { font: "bold 30px sans-serif" });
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
    const cursorPos = cursor.position.clone();
    const step = cursorPos.distanceTo(state.lastCursor);
    if (step > 0) state.pathLength += step;
    if (state.trailEnabled && step >= CONFIG.trailSampleM) pushTrail(cursorPos);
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
  const trail = state.trailEnabled ? "Rastro ON" : "Rastro OFF";
  const block = state.sequence.length
    ? `Bloque ${state.block}/${state.blocksTotal}`
    : "";
  const trial = state.sequence.length
    ? `Ensayo ${Math.min(state.seqPos + 1, state.sequence.length)}/${state.sequence.length}`
    : "";
  const phase = PHASE_LABEL[state.phase] || "";
  $("hud-phase").textContent = phase;
  $("hud-block").textContent = block;
  $("hud-trial").textContent = trial;
  $("hud-status").textContent = `${trail} — punta del control + gatillo`;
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
      ? "Carga de trabajo — bloques de práctica"
      : "Carga de trabajo — prueba de retención";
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

async function ingestToLaptop() {
  const status = $("ingest-status");
  status.className = "muted";
  status.textContent = "Enviando al laptop…";
  try {
    const res = await fetch("/ingest", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload()),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const info = await res.json();
    status.className = "ok";
    status.textContent = `Guardado en el laptop: ${info.saved || "ok"}`;
    return true;
  } catch (err) {
    status.className = "err";
    status.textContent = `No se pudo enviar (${err.message}). Usa Descargar CSV/JSON y copia los archivos del Quest.`;
    return false;
  }
}

function showDone() {
  hideHud();
  const n = state.trials.length;
  const hits = state.trials.filter((t) => t.hit).length;
  $("done-summary").textContent = `${n} ensayos, ${hits} aciertos. Condición: ${state.condition}. Postura: ${state.posture}.`;
  $("btn-csv").onclick = () => download(`${fileStem()}.csv`, toCsv(), "text/csv");
  $("btn-json").onclick = () =>
    download(`${fileStem()}.json`, JSON.stringify(payload(), null, 2), "application/json");
  $("btn-ingest").onclick = () => ingestToLaptop();
  showPanel("view-done");
  ingestToLaptop();
}

function xrSupported() {
  return Boolean(navigator.xr && navigator.xr.isSessionSupported);
}

async function startXrSession() {
  if (!navigator.xr) throw new Error("WebXR no está disponible en este navegador");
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
  if (DEV_MODE && !navigator.xr) {
    startPhase(phase);
  }
}

function updateEnterVrButton() {
  const btn = $("btn-enter-vr");
  const hint = $("xr-hint");
  const presenting = renderer && renderer.xr.isPresenting;
  const panelOpen = !$("panel").classList.contains("hidden");
  const waitingToEnter = Boolean(state.pendingPhase) && !presenting;
  const show = waitingToEnter || (!panelOpen && !presenting && state.phase !== "setup");
  btn.classList.toggle("hidden", !show || presenting);
  hint.classList.toggle("hidden", presenting || panelOpen);
}

function wireUi() {
  $("btn-continue-setup").addEventListener("click", () => {
    const id = $("participant-id").value.trim() || "P01";
    if (!$("consent").checked || !$("screen-ok").checked) {
      alert("Para continuar, confirma el consentimiento y que te sientes bien para usar el visor.");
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
      alert(`No se pudo entrar a VR: ${err.message}. En Quest, abre esta página por http://127.0.0.1 (adb reverse) o por HTTPS.`);
      updateEnterVrButton();
    }
  });
}

function boot() {
  if (DEV_MODE) {
    $("dev-banner").classList.remove("hidden");
    state.inputMode = "dev-desktop";
  }
  initScene();
  layoutTargets(CONFIG.widths[1]);
  setTargetAppearance(-1);
  wireUi();
  showPanel("view-setup");
  if (navigator.xr && navigator.xr.isSessionSupported) {
    navigator.xr.isSessionSupported("immersive-vr").then((ok) => {
      if (!ok) $("xr-hint").textContent = "Este navegador no ofrece immersive-vr. Usa el navegador del Quest.";
    });
  }
}

boot();
