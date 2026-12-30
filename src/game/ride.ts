import * as THREE from "three";
import { BIKES, type BikeId, type CamMode } from "@/game/catalog";
import { loadBike, type BikeRig } from "@/game/bikes";
import { nearest, spawnPose, type RoadHit, type RoadIndex } from "@/game/graph";
import { writeSave, type RideSave } from "@/game/save";

export type Hud = {
  speedMph: number;
  title: string;
  sub: string;
  miles: number;
  left: number;
  bike: BikeId;
  camera: CamMode;
  toast: string | null;
  place: string | null;
  riddenMiles: number;
};

export type TouchState = {
  left: boolean;
  right: boolean;
  throttle: boolean;
  brake: boolean;
};

export type RideHandle = {
  setRiding: (v: boolean) => void;
  setPaused: (v: boolean) => void;
  setBike: (id: BikeId) => Promise<void>;
  setCamera: (mode: CamMode) => void;
  resetPose: () => void;
  clearJournal: () => void;
  dispose: () => void;
};

const MILE = 1609.344;

export async function mountRide(
  canvas: HTMLCanvasElement,
  minimap: HTMLCanvasElement,
  index: RoadIndex,
  initial: RideSave | null,
  onHud: (hud: Hud) => void,
): Promise<RideHandle> {
  const graphVersion = index.graph.version;
  const ridden = new Set<string>(initial?.graphVersion === graphVersion ? initial.ridden : []);
  const visited = new Set<string>(initial?.graphVersion === graphVersion ? initial.visited : []);
  let bikeId: BikeId = initial?.bike ?? "cruiser";
  let cameraMode: CamMode = initial?.camera ?? "third";
  let odometer = initial?.odometer ?? 0;
  let riding = false;
  let paused = false;
  let toast: { text: string; until: number } | null = null;
  const spawn = spawnPose(index);
  const pose = initial?.graphVersion === graphVersion && initial.pose ? initial.pose : null;
  let x = pose?.x ?? spawn.x;
  let y = pose?.y ?? spawn.y;
  let z = pose?.z ?? spawn.z;
  let yaw = pose?.yaw ?? spawn.yaw;
  let speed = 0;
  let lookYaw = 0;
  let lookPitch = 0;
  let pointerDown = false;
  let saveClock = 0;
  let hudClock = 0;
  let simTime = 0;

  const keys = new Set<string>();
  let probeKeys: Set<string> | null = null;
  let probeSteer: number | null = null;

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xd7c4a4);
  scene.fog = new THREE.Fog(0xd7c4a4, 520, 11000);

  const camera = new THREE.PerspectiveCamera(62, 1, 0.08, 24000);
  const hemi = new THREE.HemisphereLight(0xc5d6e6, 0x8d734c, 0.62);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xffc98a, 2.05);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 80;
  sun.shadow.camera.left = -22;
  sun.shadow.camera.right = 22;
  sun.shadow.camera.top = 22;
  sun.shadow.camera.bottom = -22;
  sun.shadow.bias = -0.0004;
  scene.add(sun, sun.target);
  renderer.toneMappingExposure = 1.12;

  const disposed: { dispose: () => void }[] = [];
  buildWorld(scene, index, disposed);

  let rig = await loadBike(bikeId);
  scene.add(rig.root);

  const fwd = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  const xAxis = new THREE.Vector3();
  const basis = new THREE.Matrix4();
  const desired = new THREE.Vector3();
  const camPos = new THREE.Vector3(x, y + 2, z + 6);
  const look = new THREE.Vector3();
  let snapped = false;
  let steerBlend = 0;
  let leanBlend = 0;

  const mapCtx = minimap.getContext("2d");
  const bounds = index.bounds;

  function held() {
    return probeKeys ?? keys;
  }

  function persist() {
    const save: RideSave = {
      version: 1,
      graphVersion,
      ridden: [...ridden],
      visited: [...visited],
      odometer,
      bike: bikeId,
      camera: cameraMode,
      pose: { x, y, z, yaw, speed: 0 },
    };
    writeSave(save);
  }

  function step(dt: number) {
    const spec = BIKES[bikeId];
    const down = held();
    const driving = riding || probeKeys !== null;
    if (!driving || (paused && probeKeys === null)) return;

    let target = 0;
    if (down.has("KeyA") || down.has("ArrowLeft")) target += 1;
    if (down.has("KeyD") || down.has("ArrowRight")) target -= 1;
    if (probeSteer !== null) target = probeSteer;
    target = Math.max(-1, Math.min(1, target));
    steerBlend += (target - steerBlend) * (1 - Math.exp(-dt / 0.11));
    const leanTarget = steerBlend * spec.lean * Math.min(1, 0.45 + Math.abs(speed) / 16);
    leanBlend += (leanTarget - leanBlend) * (1 - Math.exp(-dt / 0.16));

    const throttle = down.has("KeyW") || down.has("ArrowUp");
    const brake = down.has("KeyS") || down.has("ArrowDown") || down.has("Space");

    const hit = nearest(index, x, z);
    const absLat = Math.abs(hit.lateral);
    const pave = hit.half;
    const shoulder = hit.half + 3.4;
    let grip = 1;
    if (absLat > shoulder) grip = spec.dirt;
    else if (absLat > pave) grip = 1 + (spec.dirt - 1) * ((absLat - pave) / (shoulder - pave));

    const speedFactor = Math.min(1, Math.max(0.45, Math.abs(speed) / 11));
    yaw += steerBlend * spec.turn * speedFactor * grip * dt;

    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    const going = fx * hit.tx + fz * hit.tz;
    const grade = gradeAlong(index, hit) * (going >= 0 ? 1 : -1);

    let accel = 0;
    if (throttle) accel += spec.accel * (1 - Math.max(0, speed) / spec.top) * grip;
    if (brake) accel -= spec.brake;
    accel -= spec.drag * speed * Math.abs(speed);
    accel -= Math.sign(speed) * 0.55;
    accel += -9.81 * grade * 0.65;
    speed += accel * dt;
    if (speed < 0) speed = 0;
    if (speed > spec.top) speed = spec.top;

    x += fx * speed * dt;
    z += fz * speed * dt;
    odometer += speed * dt;

    const next = nearest(index, x, z);
    const limit = next.half + 16;
    if (Math.abs(next.lateral) > limit) {
      const over = Math.abs(next.lateral) - limit;
      const rx = -next.tz;
      const rz = next.tx;
      const sign = Math.sign(next.lateral) || 1;
      x -= sign * rx * over;
      z -= sign * rz * over;
      speed *= 0.9;
    }
    const planted = nearest(index, x, z);
    const targetY = planted.y + 0.02;
    y += (targetY - y) * (1 - Math.exp(-8 * dt));

    if (Math.abs(planted.lateral) < planted.half + 10) ridden.add(planted.edgeId);

    for (const place of index.graph.places) {
      const d = Math.hypot(place.x - x, place.z - z);
      if (d < 450 && !visited.has(place.id)) {
        visited.add(place.id);
        toast = { text: place.name, until: simTime + 3.2 };
      }
    }

    fwd.set(fx, 0, fz);
    xAxis.crossVectors(up, fwd);
    if (xAxis.lengthSq() > 1e-6) {
      xAxis.normalize();
      basis.makeBasis(xAxis, up, fwd);
      rig.root.position.set(x, y, z);
      rig.root.quaternion.setFromRotationMatrix(basis);
    }
    rig.body.rotation.z = -leanBlend * 2.2;
    rig.fork.quaternion.copy(rig.forkRest);
    rig.fork.rotateY(-steerBlend * 0.48);
    const spin = (speed / spec.wheelR) * dt;
    rig.wheelFront.rotation[rig.spin] += spin;
    rig.wheelRear.rotation[rig.spin] += spin;

    if (!pointerDown) {
      lookYaw *= Math.exp(-2.6 * dt);
      lookPitch *= Math.exp(-2.6 * dt);
    }
  }

  function render(dt: number) {
    const spec = BIKES[bikeId];
    rig.root.updateMatrixWorld(true);
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    fwd.set(fx, 0, fz);
    const rightX = Math.cos(yaw);
    const rightZ = -Math.sin(yaw);

    if (cameraMode === "third") {
      rig.camThird.getWorldPosition(desired);
      if (!snapped) {
        camPos.copy(desired);
        snapped = true;
      } else {
        const t = 1 - Math.exp(-4.2 * dt);
        camPos.lerp(desired, t);
      }
      camera.position.copy(camPos);
      const bump = Math.sin(simTime * (8 + speed * 0.35)) * Math.min(0.012, speed * 0.00025);
      camera.position.y += bump;
      look.set(x + fx * 14, y + 1.15, z + fz * 14);
      look.x += rightX * lookYaw * 2.2;
      look.z += rightZ * lookYaw * 2.2;
      if (!riding && probeKeys === null) {
        look.x -= rightX * 6;
        look.z -= rightZ * 6;
      }
      const bank = -leanBlend * 0.28;
      camera.up.set(rightX * Math.sin(bank), Math.cos(bank), rightZ * Math.sin(bank));
      camera.lookAt(look);
      camera.fov = 62 + Math.min(8, speed * 0.08);
    } else {
      rig.camFirst.getWorldPosition(camera.position);
      const ly = Math.cos(lookYaw);
      const lx = Math.sin(lookYaw);
      look.set(
        camera.position.x + fx * ly + rightX * lx,
        camera.position.y + lookPitch + 0.04,
        camera.position.z + fz * ly + rightZ * lx,
      );
      const bank = -leanBlend * 0.45;
      camera.up.set(rightX * Math.sin(bank), Math.cos(bank), rightZ * Math.sin(bank));
      camera.lookAt(look);
      camera.fov = 74;
    }
    camera.updateProjectionMatrix();

    const sky = scene.getObjectByName("Sky");
    if (sky) sky.position.set(camera.position.x, camera.position.y - 180, camera.position.z);
    sun.position.set(x - 78, y + 34, z + 26);
    sun.target.position.set(x, y, z);
    sun.target.updateMatrixWorld();

    renderer.render(scene, camera);
  }

  function publish() {
    const hit = nearest(index, x, z);
    let nearPlace: string | null = null;
    for (const place of index.graph.places) {
      if (Math.hypot(place.x - x, place.z - z) < 700) nearPlace = place.name;
    }
    let riddenM = 0;
    for (const id of ridden) riddenM += index.edgeLen.get(id) ?? 0;
    onHud({
      speedMph: speed * 2.23694,
      title: hit.ref || hit.name || nearPlace || "Open road",
      sub: hit.ref && hit.name ? hit.name : nearPlace && nearPlace !== hit.ref ? nearPlace : "",
      miles: odometer / MILE,
      left: Math.max(0, (index.total - hit.along) / MILE),
      bike: bikeId,
      camera: cameraMode,
      toast: toast && toast.until > simTime ? toast.text : null,
      place: nearPlace,
      riddenMiles: riddenM / MILE,
    });
    drawMap(mapCtx, minimap, index, ridden, x, z, yaw, bounds);
  }

  let last = performance.now();
  let acc = 0;

  function frame(now: number) {
    const dt = Math.min(0.2, (now - last) / 1000);
    last = now;
    simTime += dt;
    acc += dt;
    let n = 0;
    while (acc >= 1 / 60 && n < 12) {
      step(1 / 60);
      acc -= 1 / 60;
      n++;
    }
    render(Math.min(dt, 0.05));
    hudClock += dt;
    if (hudClock > 0.1) {
      hudClock = 0;
      publish();
    }
    saveClock += dt;
    if (saveClock > 2 && riding) {
      saveClock = 0;
      persist();
    }
  }

  function resize() {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (w < 2 || h < 2) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.repeat) return;
    keys.add(e.code);
    if (["KeyW", "KeyA", "KeyS", "KeyD", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space"].includes(e.code)) {
      e.preventDefault();
    }
  };
  const onKeyUp = (e: KeyboardEvent) => keys.delete(e.code);
  const onBlur = () => keys.clear();
  const onPointerDown = () => {
    pointerDown = true;
  };
  const onPointerUp = () => {
    pointerDown = false;
  };
  const onPointerMove = (e: PointerEvent) => {
    if (!pointerDown && cameraMode !== "first") return;
    lookYaw = Math.max(-1.1, Math.min(1.1, lookYaw - e.movementX * 0.0022));
    lookPitch = Math.max(-0.35, Math.min(0.42, lookPitch - e.movementY * 0.0015));
  };

  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  window.addEventListener("blur", onBlur);
  canvas.addEventListener("pointerdown", onPointerDown);
  window.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointermove", onPointerMove);
  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(canvas);
  resize();
  renderer.setAnimationLoop(frame);
  publish();

  window.__controlsTest = {
    getYaw: () => yaw,
    getSpeed: () => speed,
    getLean: () => rig.body.rotation.z,
    setKeys: (codes: string[]) => {
      probeKeys = new Set(codes);
    },
    setSteer: (v: number) => {
      probeSteer = v;
    },
  };

  return {
    setRiding: (v) => {
      riding = v;
      if (v) paused = false;
    },
    setPaused: (v) => {
      paused = v;
    },
    setBike: async (id) => {
      if (id === bikeId) return;
      bikeId = id;
      const next = await loadBike(id);
      scene.remove(rig.root);
      rig.dispose();
      rig = next;
      scene.add(rig.root);
      snapped = false;
    },
    setCamera: (mode) => {
      cameraMode = mode;
      snapped = false;
    },
    resetPose: () => {
      x = spawn.x;
      y = spawn.y;
      z = spawn.z;
      yaw = spawn.yaw;
      speed = 0;
      steerBlend = 0;
      leanBlend = 0;
      snapped = false;
      persist();
    },
    clearJournal: () => {
      ridden.clear();
      visited.clear();
      odometer = 0;
      persist();
    },
    dispose: () => {
      persist();
      renderer.setAnimationLoop(null);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      canvas.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointermove", onPointerMove);
      resizeObserver.disconnect();
      if (window.__controlsTest?.getYaw === window.__controlsTest?.getYaw) {
        delete window.__controlsTest;
      }
      rig.dispose();
      disposed.forEach((d) => d.dispose());
      renderer.dispose();
    },
  };
}

function gradeAlong(index: RoadIndex, hit: RoadHit) {
  const ahead = nearest(index, hit.x + hit.tx * 10, hit.z + hit.tz * 10);
  const behind = nearest(index, hit.x - hit.tx * 10, hit.z - hit.tz * 10);
  return (ahead.y - behind.y) / 20;
}

function drawMap(
  ctx: CanvasRenderingContext2D | null,
  canvas: HTMLCanvasElement,
  index: RoadIndex,
  ridden: Set<string>,
  x: number,
  z: number,
  yaw: number,
  bounds: RoadIndex["bounds"],
) {
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = "rgba(22,19,15,0.72)";
  ctx.fillRect(0, 0, w, h);
  const pad = 10;
  const spanX = Math.max(1, bounds.maxX - bounds.minX);
  const spanZ = Math.max(1, bounds.maxZ - bounds.minZ);
  const sx = (w - pad * 2) / spanX;
  const sz = (h - pad * 2) / spanZ;
  const scale = Math.min(sx, sz);
  const ox = pad + (w - pad * 2 - spanX * scale) / 2;
  const oz = pad + (h - pad * 2 - spanZ * scale) / 2;
  const project = (px: number, pz: number) => ({
    x: ox + (px - bounds.minX) * scale,
    y: oz + (pz - bounds.minZ) * scale,
  });

  const draw = (ids: Set<string> | null, color: string, width: number) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineJoin = "round";
    ctx.beginPath();
    let drawing = false;
    for (const edge of index.graph.edges) {
      if (ids && !ids.has(edge.id)) {
        drawing = false;
        continue;
      }
      const pts = edge.pts;
      for (let i = 0; i < pts.length; i++) {
        const p = project(pts[i]![0], pts[i]![2]);
        if (!drawing || i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
        drawing = true;
      }
    }
    ctx.stroke();
  };
  draw(null, "rgba(239,230,214,0.35)", 1.5);
  draw(ridden, "#c4a15a", 2.4);

  const bike = project(x, z);
  ctx.save();
  ctx.translate(bike.x, bike.y);
  ctx.rotate(-yaw);
  ctx.fillStyle = "#efe6d6";
  ctx.beginPath();
  ctx.moveTo(0, -7);
  ctx.lineTo(4.5, 6);
  ctx.lineTo(-4.5, 6);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

type Disposable = { dispose: () => void };

function buildWorld(scene: THREE.Scene, index: RoadIndex, bag: Disposable[]) {
  const line = centerline(index);
  const asphalt = asphaltTexture();
  bag.push(asphalt);
  const paveMat = new THREE.MeshStandardMaterial({
    map: asphalt,
    color: 0x8a8884,
    roughness: 0.94,
    metalness: 0.02,
  });
  bag.push(paveMat);
  const gravel = gravelTexture();
  bag.push(gravel);
  const shoulderMat = new THREE.MeshStandardMaterial({ map: gravel, color: 0xcbb892, roughness: 1 });
  bag.push(shoulderMat);
  const yellow = new THREE.MeshBasicMaterial({ color: 0xd2b24a });
  const white = new THREE.MeshBasicMaterial({ color: 0xe7e2d6 });
  bag.push(yellow, white);

  scene.add(ribbon(line, "shoulder", shoulderMat, bag));
  scene.add(ribbon(line, "pavement", paveMat, bag));
  scene.add(ribbon(line, "edge-left", white, bag));
  scene.add(ribbon(line, "edge-right", white, bag));
  scene.add(ribbon(line, "yellow-left", yellow, bag));
  scene.add(ribbon(line, "yellow-right", yellow, bag));

  addSky(scene, index, bag);
  addValley(scene, line, bag);
  addRange(scene, index, bag, -1, 5400, 1600, 3200);
  addRange(scene, index, bag, 1, 7000, 2500, 4200);
  addDressing(scene, line, index, bag);
  addTowns(scene, index, bag);
}

type LinePt = { x: number; y: number; z: number; rx: number; rz: number; half: number; along: number };

function centerline(index: RoadIndex): LinePt[] {
  const raw: { x: number; y: number; z: number; half: number; along: number }[] = [];
  let along = 0;
  for (const edge of index.graph.edges) {
    for (let i = 0; i < edge.pts.length; i++) {
      const p = edge.pts[i]!;
      const prev = raw[raw.length - 1];
      if (prev && Math.hypot(prev.x - p[0], prev.z - p[2]) < 0.4) continue;
      if (prev) along += Math.hypot(p[0] - prev.x, p[2] - prev.z);
      raw.push({ x: p[0], y: p[1], z: p[2], half: edge.half, along });
    }
  }
  return raw.map((p, i) => {
    const a = raw[Math.max(0, i - 1)]!;
    const b = raw[Math.min(raw.length - 1, i + 1)]!;
    let dx = b.x - a.x;
    let dz = b.z - a.z;
    const len = Math.hypot(dx, dz) || 1;
    dx /= len;
    dz /= len;
    return { ...p, rx: -dz, rz: dx };
  });
}

type StripKind = "pavement" | "shoulder" | "edge-left" | "edge-right" | "yellow-left" | "yellow-right";

function ribbon(pts: LinePt[], kind: StripKind, material: THREE.Material, bag: Disposable[]) {
  const n = pts.length;
  const pos = new Float32Array(n * 6);
  const uv = new Float32Array(n * 4);
  const norm = new Float32Array(n * 6);
  const index: number[] = [];
  for (let i = 0; i < n; i++) {
    const p = pts[i]!;
    let inner = 0;
    let outer = p.half;
    let lift = 0.04;
    if (kind === "pavement") {
      inner = -p.half;
      outer = p.half;
      lift = 0.045;
    } else if (kind === "shoulder") {
      inner = -p.half - 5.2;
      outer = p.half + 5.2;
      lift = 0.01;
    } else if (kind === "edge-left") {
      inner = -p.half + 0.15;
      outer = -p.half + 0.38;
      lift = 0.07;
    } else if (kind === "edge-right") {
      inner = p.half - 0.38;
      outer = p.half - 0.15;
      lift = 0.07;
    } else if (kind === "yellow-left") {
      inner = -0.34;
      outer = -0.14;
      lift = 0.08;
    } else {
      inner = 0.14;
      outer = 0.34;
      lift = 0.08;
    }
    const y = p.y + lift;
    pos[i * 6] = p.x + p.rx * inner;
    pos[i * 6 + 1] = y;
    pos[i * 6 + 2] = p.z + p.rz * inner;
    pos[i * 6 + 3] = p.x + p.rx * outer;
    pos[i * 6 + 4] = y;
    pos[i * 6 + 5] = p.z + p.rz * outer;
    uv[i * 4] = 0;
    uv[i * 4 + 1] = p.along * 0.08;
    uv[i * 4 + 2] = 1;
    uv[i * 4 + 3] = p.along * 0.08;
    norm[i * 6 + 1] = 1;
    norm[i * 6 + 4] = 1;
    if (i < n - 1) {
      const a = i * 2;
      index.push(a, a + 1, a + 3, a, a + 3, a + 2);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geo.setAttribute("normal", new THREE.BufferAttribute(norm, 3));
  geo.setIndex(index);
  bag.push(geo);
  const mesh = new THREE.Mesh(geo, material);
  mesh.receiveShadow = kind === "pavement" || kind === "shoulder";
  return mesh;
}

function asphaltTexture() {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 256;
  const g = c.getContext("2d");
  if (!g) {
    const tex = new THREE.Texture();
    return tex;
  }
  g.fillStyle = "#3a3936";
  g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 3200; i++) {
    const v = 42 + Math.random() * 46;
    g.fillStyle = `rgba(${v},${v - 2},${v - 6},0.22)`;
    g.fillRect(Math.random() * 256, Math.random() * 256, 2, 2);
  }
  g.fillStyle = "rgba(70,68,64,0.35)";
  g.fillRect(96, 0, 64, 256);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}

function gravelTexture() {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 256;
  const g = c.getContext("2d");
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  if (!g) return tex;
  g.fillStyle = "#b7a07a";
  g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 1800; i++) {
    const v = 120 + Math.random() * 80;
    g.fillStyle = `rgba(${v},${v - 18},${v - 40},0.35)`;
    g.fillRect(Math.random() * 256, Math.random() * 256, 3, 2);
  }
  tex.needsUpdate = true;
  return tex;
}

function addSky(scene: THREE.Scene, index: RoadIndex, bag: Disposable[]) {
  const geo = new THREE.SphereGeometry(16000, 28, 18);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      top: { value: new THREE.Color(0x6e96b6) },
      mid: { value: new THREE.Color(0xc9d5de) },
      horizon: { value: new THREE.Color(0xd7c4a4) },
    },
    vertexShader: `
      varying float h;
      void main() {
        h = normalize(position).y;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      varying float h;
      uniform vec3 top;
      uniform vec3 mid;
      uniform vec3 horizon;
      void main() {
        float t = clamp(h * 1.6 + 0.05, 0.0, 1.0);
        vec3 col = mix(horizon, mid, smoothstep(0.0, 0.28, t));
        col = mix(col, top, smoothstep(0.22, 0.9, t));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = "Sky";
  mesh.frustumCulled = false;
  const midX = (index.bounds.minX + index.bounds.maxX) / 2;
  const midZ = (index.bounds.minZ + index.bounds.maxZ) / 2;
  mesh.position.set(midX, 0, midZ);
  scene.add(mesh);
  bag.push(geo, mat);
}

function addValley(scene: THREE.Scene, line: LinePt[], bag: Disposable[]) {
  const samples: LinePt[] = [];
  for (let i = 0; i < line.length; i += 4) {
    const p = line[i];
    if (p) samples.push(p);
  }
  if (samples.length < 2) return;
  const across = 36;
  const halfW = 4600;
  const rows = samples.length;
  const cols = across + 1;
  const pos = new Float32Array(rows * cols * 3);
  const color = new Float32Array(rows * cols * 3);
  const tan = new THREE.Color(0xc6ae86);
  const sage = new THREE.Color(0x8a8f58);
  const dry = new THREE.Color(0xb89a72);
  for (let r = 0; r < rows; r++) {
    const p = samples[r]!;
    for (let c = 0; c < cols; c++) {
      const side = (c / across - 0.5) * 2;
      const dist = side * halfW;
      const n = hash(r * 19 + c * 5);
      const fall = Math.min(1, Math.abs(dist) / 36);
      const y = p.y - 0.85 * fall + (n - 0.5) * 3.2 * Math.min(1, Math.abs(dist) / 180);
      const o = (r * cols + c) * 3;
      pos[o] = p.x + p.rx * dist;
      pos[o + 1] = y;
      pos[o + 2] = p.z + p.rz * dist;
      const tint = tan.clone().lerp(n > 0.58 ? sage : dry, Math.min(1, Math.abs(dist) / 70) * 0.7);
      color[o] = tint.r;
      color[o + 1] = tint.g;
      color[o + 2] = tint.b;
    }
  }
  const index: number[] = [];
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c;
      index.push(a, a + 1, a + cols, a + 1, a + cols + 1, a + cols);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("color", new THREE.BufferAttribute(color, 3));
  geo.setIndex(index);
  geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  scene.add(mesh);
  bag.push(geo, mat);
}

function addRange(
  scene: THREE.Scene,
  index: RoadIndex,
  bag: Disposable[],
  side: number,
  baseDist: number,
  peak: number,
  breadth: number,
) {
  const alongN = 110;
  const crossN = 18;
  const { minZ, maxZ, minX, maxX } = index.bounds;
  const z0 = minZ - 7000;
  const z1 = maxZ + 7000;
  const midX = (minX + maxX) / 2;
  const cols = crossN + 1;
  const rows = alongN + 1;
  const pos = new Float32Array(rows * cols * 3);
  const color = new Float32Array(rows * cols * 3);
  const rock = new THREE.Color(side < 0 ? 0x7e8b86 : 0x8e97a4);
  const shade = new THREE.Color(0x6a6158);
  const snow = new THREE.Color(0xe8e6df);
  const forest = new THREE.Color(0x3f5344);
  for (let i = 0; i < rows; i++) {
    const z = z0 + ((z1 - z0) * i) / alongN;
    const baseY = valleyY(z);
    const ridge = 0.62 + 0.38 * hash(i * 7 + side * 20);
    for (let j = 0; j < cols; j++) {
      const t = j / crossN;
      const crest = Math.pow(Math.sin(t * Math.PI), 1.2);
      const jag = (hash(i * 13 + j * 3) - 0.5) * 0.12;
      const h = crest * peak * ridge * (1 + jag);
      const dist = baseDist + (t - 0.4) * breadth;
      const o = (i * cols + j) * 3;
      pos[o] = midX + side * dist;
      pos[o + 1] = baseY + Math.max(0, h);
      pos[o + 2] = z;
      const tint = shade.clone().lerp(rock, hash(i + j * 9));
      if (h > peak * 0.58 && h > 880) tint.lerp(snow, Math.min(1, (h / peak - 0.58) / 0.22));
      else if (crest < 0.35) tint.lerp(forest, 0.4);
      color[o] = tint.r;
      color[o + 1] = tint.g;
      color[o + 2] = tint.b;
    }
  }
  const idx: number[] = [];
  for (let i = 0; i < alongN; i++) {
    for (let j = 0; j < crossN; j++) {
      const a = i * cols + j;
      idx.push(a, a + 1, a + cols, a + 1, a + cols + 1, a + cols);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("color", new THREE.BufferAttribute(color, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.96, flatShading: true });
  const mesh = new THREE.Mesh(geo, mat);
  scene.add(mesh);
  bag.push(geo, mat);
}

function addDressing(scene: THREE.Scene, line: LinePt[], index: RoadIndex, bag: Disposable[]) {
  const sageGeo = new THREE.ConeGeometry(0.85, 1.35, 5);
  sageGeo.translate(0, 0.6, 0);
  const grassGeo = new THREE.ConeGeometry(0.35, 0.7, 4);
  grassGeo.translate(0, 0.28, 0);
  const sageMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1 });
  const grassMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1 });
  bag.push(sageGeo, grassGeo, sageMat, grassMat);

  const sageSpots: LinePt[] = [];
  const grassSpots: LinePt[] = [];
  for (let i = 6; i < line.length; i += 3) {
    const p = line[i];
    if (!p || p.half < 5) continue;
    sageSpots.push(p);
    if (i % 2 === 0) grassSpots.push(p);
  }
  paintClumps(scene, sageGeo, sageMat, sageSpots, 2, 7, 16, 0.8, 1.6, [0x6e7548, 0x8a9160, 0x5c6840]);
  paintClumps(scene, grassGeo, grassMat, grassSpots, 3, 4, 9, 0.5, 1.1, [0xa3a06a, 0x8e8a58, 0xb5a46e]);

  addFence(scene, line, bag);
  addPoles(scene, line, bag);
  addTrees(scene, line, index, bag);
}

function paintClumps(
  scene: THREE.Scene,
  geo: THREE.BufferGeometry,
  material: THREE.Material,
  spots: LinePt[],
  perSide: number,
  near: number,
  spread: number,
  scaleMin: number,
  scaleMax: number,
  palette: number[],
) {
  const count = spots.length * 2 * perSide;
  if (count < 1) return;
  const mesh = new THREE.InstancedMesh(geo, material, count);
  const dummy = new THREE.Object3D();
  const tint = new THREE.Color();
  let n = 0;
  spots.forEach((p, i) => {
    for (const side of [-1, 1]) {
      for (let k = 0; k < perSide; k++) {
        const jitter = hash(i * 11 + k * 5 + (side > 0 ? 2 : 0));
        const dist = p.half + near + jitter * spread;
        dummy.position.set(p.x + p.rx * side * dist, p.y, p.z + p.rz * side * dist);
        const s = scaleMin + hash(i + k * 7) * (scaleMax - scaleMin);
        dummy.scale.set(s, 0.55 + hash(i + k) * 1.3, s);
        dummy.rotation.y = jitter * 6;
        dummy.updateMatrix();
        mesh.setMatrixAt(n, dummy.matrix);
        tint.setHex(palette[n % palette.length]!);
        mesh.setColorAt(n, tint);
        n++;
      }
    }
  });
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  scene.add(mesh);
}

function addFence(scene: THREE.Scene, line: LinePt[], bag: Disposable[]) {
  const postGeo = new THREE.BoxGeometry(0.12, 1.15, 0.12);
  postGeo.translate(0, 0.55, 0);
  const railGeo = new THREE.BoxGeometry(0.06, 0.06, 1);
  const wood = new THREE.MeshStandardMaterial({ color: 0x8d7352, roughness: 0.9 });
  bag.push(postGeo, railGeo, wood);
  const posts: LinePt[] = [];
  for (let i = 10; i < line.length; i += 1) {
    const p = line[i];
    if (!p || p.half < 5) continue;
    if (hash(i * 1.7) < 0.38) continue;
    posts.push(p);
  }
  if (posts.length < 2) return;
  const postMesh = new THREE.InstancedMesh(postGeo, wood, posts.length);
  const railMesh = new THREE.InstancedMesh(railGeo, wood, posts.length - 1);
  const dummy = new THREE.Object3D();
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  posts.forEach((p, i) => {
    const dist = p.half + 11;
    dummy.position.set(p.x + p.rx * dist, p.y, p.z + p.rz * dist);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, 0.85 + hash(i) * 0.3, 1);
    dummy.updateMatrix();
    postMesh.setMatrixAt(i, dummy.matrix);
    if (i < posts.length - 1) {
      const q = posts[i + 1]!;
      a.set(p.x + p.rx * dist, p.y + 0.72, p.z + p.rz * dist);
      const qd = q.half + 11;
      b.set(q.x + q.rx * qd, q.y + 0.72, q.z + q.rz * qd);
      const span = a.distanceTo(b);
      if (span > 46) {
        dummy.scale.set(0, 0, 0);
        dummy.updateMatrix();
        railMesh.setMatrixAt(i, dummy.matrix);
        return;
      }
      dummy.position.copy(a).lerp(b, 0.5);
      dummy.scale.set(1, 1, span);
      dummy.lookAt(b);
      dummy.updateMatrix();
      railMesh.setMatrixAt(i, dummy.matrix);
    }
  });
  scene.add(postMesh, railMesh);
}

function addPoles(scene: THREE.Scene, line: LinePt[], bag: Disposable[]) {
  const poleGeo = new THREE.CylinderGeometry(0.09, 0.12, 8, 6);
  poleGeo.translate(0, 4, 0);
  const armGeo = new THREE.BoxGeometry(1.6, 0.08, 0.08);
  const wood = new THREE.MeshStandardMaterial({ color: 0x6e5a42, roughness: 0.92 });
  bag.push(poleGeo, armGeo, wood);
  const spots: LinePt[] = [];
  for (let i = 16; i < line.length; i += 8) {
    const p = line[i];
    if (p && p.half > 5) spots.push(p);
  }
  if (!spots.length) return;
  const poles = new THREE.InstancedMesh(poleGeo, wood, spots.length);
  const arms = new THREE.InstancedMesh(armGeo, wood, spots.length);
  const dummy = new THREE.Object3D();
  spots.forEach((p, i) => {
    const dist = -(p.half + 14);
    dummy.position.set(p.x + p.rx * dist, p.y, p.z + p.rz * dist);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    poles.setMatrixAt(i, dummy.matrix);
    dummy.position.set(p.x + p.rx * dist, p.y + 7.4, p.z + p.rz * dist);
    dummy.rotation.y = Math.atan2(-p.rz, p.rx);
    dummy.updateMatrix();
    arms.setMatrixAt(i, dummy.matrix);
  });
  scene.add(poles, arms);
}

function addTrees(scene: THREE.Scene, line: LinePt[], index: RoadIndex, bag: Disposable[]) {
  const trunkGeo = new THREE.CylinderGeometry(0.22, 0.32, 4.2, 6);
  trunkGeo.translate(0, 2.1, 0);
  const crownGeo = new THREE.IcosahedronGeometry(2.1, 1);
  crownGeo.translate(0, 5.2, 0);
  crownGeo.scale(1, 0.72, 1);
  const bark = new THREE.MeshStandardMaterial({ color: 0x6a543c, roughness: 1 });
  const leaf = new THREE.MeshStandardMaterial({ color: 0x6d8a48, roughness: 0.95 });
  bag.push(trunkGeo, crownGeo, bark, leaf);
  const spots: { x: number; y: number; z: number; s: number }[] = [];
  for (let i = 20; i < line.length; i += 11) {
    const p = line[i];
    if (!p || hash(i * 3) < 0.55) continue;
    const side = hash(i) > 0.5 ? 1 : -1;
    const dist = p.half + 22 + hash(i + 4) * 18;
    spots.push({
      x: p.x + p.rx * side * dist,
      y: p.y,
      z: p.z + p.rz * side * dist,
      s: 0.8 + hash(i + 8) * 0.7,
    });
  }
  for (const place of index.graph.places) {
    const hit = nearest(index, place.x, place.z);
    for (let i = 0; i < 5; i++) {
      const side = i % 2 === 0 ? 1 : -1;
      spots.push({
        x: place.x + -hit.tz * side * (16 + i * 4) + hit.tx * (i - 2) * 10,
        y: hit.y,
        z: place.z + hit.tx * side * (16 + i * 4) + hit.tz * (i - 2) * 10,
        s: 0.9 + (i % 3) * 0.15,
      });
    }
  }
  if (!spots.length) return;
  const trunks = new THREE.InstancedMesh(trunkGeo, bark, spots.length);
  const crowns = new THREE.InstancedMesh(crownGeo, leaf, spots.length);
  const dummy = new THREE.Object3D();
  const tint = new THREE.Color();
  spots.forEach((p, i) => {
    dummy.position.set(p.x, p.y, p.z);
    dummy.rotation.set(0, hash(i) * 6, 0);
    dummy.scale.setScalar(p.s);
    dummy.updateMatrix();
    trunks.setMatrixAt(i, dummy.matrix);
    crowns.setMatrixAt(i, dummy.matrix);
    tint.setHex(i % 2 === 0 ? 0x6d8a48 : 0x7f9a52);
    crowns.setColorAt(i, tint);
  });
  if (crowns.instanceColor) crowns.instanceColor.needsUpdate = true;
  scene.add(trunks, crowns);
}

function valleyY(z: number) {
  const u = Math.max(0, Math.min(1, (0 - z) / 21887));
  return -80 * u;
}

function addTowns(scene: THREE.Scene, index: RoadIndex, bag: Disposable[]) {
  const wall = new THREE.MeshStandardMaterial({ color: 0xcbb892, roughness: 0.95 });
  const roof = new THREE.MeshStandardMaterial({ color: 0x7a5a45, roughness: 0.9 });
  bag.push(wall, roof);
  for (const place of index.graph.places) {
    for (let i = 0; i < 4; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const along = (i - 1.5) * 28;
      const hit = nearest(index, place.x, place.z);
      const px = place.x + -hit.tz * side * (18 + (i % 3) * 6) + hit.tx * along;
      const pz = place.z + hit.tx * side * (18 + (i % 3) * 6) + hit.tz * along;
      const w = 8 + (i % 3) * 3;
      const h = 4 + (i % 2) * 2;
      const geo = new THREE.BoxGeometry(w, h, 7);
      const mesh = new THREE.Mesh(geo, wall);
      mesh.position.set(px, hit.y + h / 2, pz);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      scene.add(mesh);
      const cap = new THREE.BoxGeometry(w + 0.6, 0.4, 7.6);
      const top = new THREE.Mesh(cap, roof);
      top.position.set(px, hit.y + h + 0.2, pz);
      scene.add(top);
      bag.push(geo, cap);
    }
    const label = townLabel(place.name);
    bag.push(label);
    const sprite = new THREE.Sprite(label);
    sprite.position.set(place.x, place.y + 14, place.z);
    sprite.scale.set(46, 12, 1);
    scene.add(sprite);
  }
}

function townLabel(name: string) {
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 128;
  const g = c.getContext("2d");
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  if (!g) return new THREE.SpriteMaterial({ map: tex, transparent: true });
  g.clearRect(0, 0, 512, 128);
  g.font = "600 64px Georgia, serif";
  g.fillStyle = "#efe6d6";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(name.toUpperCase(), 256, 64);
  tex.needsUpdate = true;
  return new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false });
}

function hash(n: number) {
  const x = Math.sin(n * 127.1) * 43758.5453;
  return x - Math.floor(x);
}

declare global {
  interface Window {
    __controlsTest?: {
      getYaw: () => number;
      getSpeed: () => number;
      getLean?: () => number;
      setKeys?: (codes: string[]) => void;
      setSteer?: (v: number) => void;
    };
  }
}
