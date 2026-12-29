import * as THREE from "three";
import { BIKE_GLB, BIKES, type BikeId, type BikeSpec } from "@/game/catalog";

export type SpinAxis = "x" | "y" | "z";

export type BikeRig = {
  root: THREE.Group;
  body: THREE.Object3D;
  fork: THREE.Object3D;
  wheelFront: THREE.Object3D;
  wheelRear: THREE.Object3D;
  camFirst: THREE.Object3D;
  camThird: THREE.Object3D;
  spin: SpinAxis;
  forkRest: THREE.Quaternion;
  dispose: () => void;
};

export async function loadBike(id: BikeId): Promise<BikeRig> {
  const url = BIKE_GLB[id];
  if (url) {
    try {
      const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
      const gltf = await new GLTFLoader().loadAsync(url);
      const rig = mountImported(gltf.scene, BIKES[id]);
      if (rig) return rig;
      console.warn("GLB missing Fork / Wheel_Front / Wheel_Rear — stand-in stays.");
    } catch (err) {
      console.warn("Bike GLB failed, using stand-in.", err);
    }
  }
  return buildStandIn(BIKES[id]);
}

function mountImported(scene: THREE.Object3D, spec: BikeSpec): BikeRig | null {
  scene.updateMatrixWorld(true);
  const wheelFront = scene.getObjectByName("Wheel_Front");
  const wheelRear = scene.getObjectByName("Wheel_Rear");
  const fork = scene.getObjectByName("Fork");
  if (!wheelFront || !wheelRear || !fork) return null;
  const stand = scene.getObjectByName("Side_Stand");
  if (stand) stand.visible = false;

  const pf = new THREE.Vector3();
  const pr = new THREE.Vector3();
  wheelFront.getWorldPosition(pf);
  wheelRear.getWorldPosition(pr);
  const fwd = new THREE.Vector3(pf.x - pr.x, 0, pf.z - pr.z);
  if (fwd.lengthSq() < 0.05) return null;
  fwd.normalize();

  const root = new THREE.Group();
  root.name = "BikeRoot";
  const wrapper = new THREE.Group();
  wrapper.add(scene);
  root.add(wrapper);
  wrapper.quaternion.setFromUnitVectors(fwd, new THREE.Vector3(0, 0, 1));
  wrapper.updateMatrixWorld(true);

  wheelFront.getWorldPosition(pf);
  wheelRear.getWorldPosition(pr);
  const radius = wheelRadius(wheelFront);
  const mid = pf.clone().add(pr).multiplyScalar(0.5);
  wrapper.position.sub(mid);
  const lowest = Math.min(pf.y, pr.y);
  wrapper.position.y += radius - (lowest - mid.y);

  const body = scene.getObjectByName("Body") ?? root;
  const camFirst = new THREE.Object3D();
  camFirst.name = "Cam_First";
  camFirst.position.set(spec.eye[0], spec.eye[1], spec.eye[2]);
  const camThird = new THREE.Object3D();
  camThird.name = "Cam_Third";
  camThird.position.set(0, spec.chase[0], -spec.chase[1]);
  root.add(camFirst, camThird);

  const geos: THREE.BufferGeometry[] = [];
  const mats: THREE.Material[] = [];
  scene.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) geos.push(mesh.geometry);
    const material = mesh.material;
    if (Array.isArray(material)) mats.push(...material);
    else if (material) mats.push(material);
  });

  return {
    root,
    body,
    fork,
    wheelFront,
    wheelRear,
    camFirst,
    camThird,
    spin: spinAxis(wheelRear),
    forkRest: fork.quaternion.clone(),
    dispose: () => {
      geos.forEach((g) => g.dispose());
      mats.forEach((m) => m.dispose());
    },
  };
}

function wheelRadius(obj: THREE.Object3D) {
  const box = new THREE.Box3().setFromObject(obj);
  const size = box.getSize(new THREE.Vector3());
  return Math.max(size.x, size.y, size.z) * 0.5 || 0.33;
}

function spinAxis(obj: THREE.Object3D): SpinAxis {
  const geos: THREE.BufferGeometry[] = [];
  obj.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (mesh.isMesh && mesh.geometry) geos.push(mesh.geometry);
  });
  const geo = geos[0];
  if (!geo) return "x";
  geo.computeBoundingBox();
  const box = geo.boundingBox;
  if (!box) return "x";
  const s = box.getSize(new THREE.Vector3());
  if (s.x <= s.y && s.x <= s.z) return "x";
  if (s.y <= s.z) return "y";
  return "z";
}

function buildStandIn(spec: BikeSpec): BikeRig {
  const geos: THREE.BufferGeometry[] = [];
  const mats: THREE.Material[] = [];
  const paint = mat(spec.paint, 0.45, 0.25, mats);
  const dark = mat(0x1a1917, 0.62, 0.35, mats);
  const rubber = mat(0x1c1c1c, 0.9, 0.02, mats);
  const metal = mat(0x8d9194, 0.35, 0.7, mats);
  const riderMat = mat(0x141414, 0.8, 0.05, mats);
  const helmet = mat(spec.accent, 0.4, 0.2, mats);
  const glass = mat(0x9eb4be, 0.1, 0.05, mats);
  glass.transparent = true;
  glass.opacity = 0.45;

  const root = new THREE.Group();
  root.name = "BikeRoot";
  const body = new THREE.Group();
  body.name = "Body";
  root.add(body);

  const r = spec.wheelR;
  const frontZ = spec.id === "cruiser" ? 0.92 : spec.id === "adventure" ? 0.78 : 0.7;
  const rearZ = spec.id === "cruiser" ? -0.82 : -0.64;

  const fork = new THREE.Group();
  fork.name = "Fork";
  fork.position.set(0, r, frontZ);
  body.add(fork);

  const wheelFront = wheel(r, spec.id === "sport" ? 0.16 : 0.2, rubber, metal, geos);
  wheelFront.name = "Wheel_Front";
  fork.add(wheelFront);

  const wheelRear = wheel(r, spec.id === "sport" ? 0.18 : 0.21, rubber, metal, geos);
  wheelRear.name = "Wheel_Rear";
  wheelRear.position.set(0, r, rearZ);
  body.add(wheelRear);

  if (spec.id === "sport") sportBody(body, frontZ, rearZ, r, paint, dark, glass, metal, geos);
  if (spec.id === "adventure") advBody(body, frontZ, rearZ, r, paint, dark, glass, metal, geos);
  if (spec.id === "cruiser") baggerBody(body, frontZ, rearZ, r, paint, dark, glass, metal, spec.accent, geos, mats);

  rider(body, spec, riderMat, helmet, geos);

  const camFirst = new THREE.Object3D();
  camFirst.name = "Cam_First";
  camFirst.position.set(spec.eye[0], spec.eye[1], spec.eye[2]);
  const camThird = new THREE.Object3D();
  camThird.name = "Cam_Third";
  camThird.position.set(0, spec.chase[0], -spec.chase[1]);
  root.add(camFirst, camThird);

  return {
    root,
    body,
    fork,
    wheelFront,
    wheelRear,
    camFirst,
    camThird,
    spin: "x",
    forkRest: fork.quaternion.clone(),
    dispose: () => {
      geos.forEach((g) => g.dispose());
      mats.forEach((m) => m.dispose());
    },
  };
}

function mat(color: number, rough: number, metalness: number, mats: THREE.Material[]) {
  const material = new THREE.MeshStandardMaterial({ color, roughness: rough, metalness });
  mats.push(material);
  return material;
}

function box(
  parent: THREE.Object3D,
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number,
  material: THREE.Material,
  geos: THREE.BufferGeometry[],
) {
  const g = new THREE.BoxGeometry(w, h, d);
  geos.push(g);
  const mesh = new THREE.Mesh(g, material);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function wheel(
  radius: number,
  width: number,
  rubber: THREE.Material,
  metal: THREE.Material,
  geos: THREE.BufferGeometry[],
) {
  const group = new THREE.Group();
  const tire = new THREE.CylinderGeometry(radius, radius, width, 22);
  tire.rotateZ(Math.PI / 2);
  geos.push(tire);
  const tireMesh = new THREE.Mesh(tire, rubber);
  tireMesh.castShadow = true;
  group.add(tireMesh);
  const disc = new THREE.CylinderGeometry(radius * 0.55, radius * 0.55, width + 0.01, 12);
  disc.rotateZ(Math.PI / 2);
  geos.push(disc);
  const discMesh = new THREE.Mesh(disc, metal);
  group.add(discMesh);
  return group;
}

function sportBody(
  body: THREE.Object3D,
  frontZ: number,
  rearZ: number,
  r: number,
  paint: THREE.Material,
  dark: THREE.Material,
  glass: THREE.Material,
  metal: THREE.Material,
  geos: THREE.BufferGeometry[],
) {
  box(body, 0.28, 0.16, 0.7, 0, r + 0.18, 0.05, dark, geos);
  box(body, 0.42, 0.28, 0.72, 0, r + 0.42, 0.18, paint, geos);
  box(body, 0.36, 0.22, 0.46, 0, r + 0.34, rearZ + 0.18, paint, geos);
  box(body, 0.16, 0.12, 0.22, 0, r + 0.22, rearZ + 0.05, metal, geos);
  const screen = box(body, 0.28, 0.16, 0.02, 0, r + 0.72, frontZ - 0.18, glass, geos);
  screen.rotation.x = -0.4;
  box(body, 0.34, 0.04, 0.18, 0, r + 0.78, 0.05, dark, geos);
}

function advBody(
  body: THREE.Object3D,
  frontZ: number,
  rearZ: number,
  r: number,
  paint: THREE.Material,
  dark: THREE.Material,
  glass: THREE.Material,
  metal: THREE.Material,
  geos: THREE.BufferGeometry[],
) {
  box(body, 0.32, 0.2, 0.85, 0, r + 0.28, 0.05, dark, geos);
  box(body, 0.36, 0.34, 0.55, 0, r + 0.62, 0.02, paint, geos);
  box(body, 0.46, 0.32, 0.28, 0.34, r + 0.55, rearZ + 0.25, dark, geos);
  box(body, 0.46, 0.32, 0.28, -0.34, r + 0.55, rearZ + 0.25, dark, geos);
  const beak = box(body, 0.34, 0.16, 0.42, 0, r + 0.55, frontZ - 0.05, paint, geos);
  beak.rotation.x = 0.25;
  const screen = box(body, 0.42, 0.38, 0.03, 0, r + 1.05, frontZ - 0.28, glass, geos);
  screen.rotation.x = -0.25;
  box(body, 0.08, 0.55, 0.08, 0.08, r + 0.4, frontZ - 0.05, metal, geos);
  box(body, 0.08, 0.55, 0.08, -0.08, r + 0.4, frontZ - 0.05, metal, geos);
  box(body, 0.55, 0.04, 0.08, 0, r + 1.15, 0.15, dark, geos);
}

function baggerBody(
  body: THREE.Object3D,
  frontZ: number,
  rearZ: number,
  r: number,
  paint: THREE.Material,
  dark: THREE.Material,
  glass: THREE.Material,
  metal: THREE.Material,
  accent: number,
  geos: THREE.BufferGeometry[],
  mats: THREE.Material[],
) {
  const bronze = mat(accent, 0.4, 0.45, mats);
  box(body, 0.34, 0.22, 1.15, 0, r + 0.22, 0.05, dark, geos);
  box(body, 0.7, 0.42, 0.55, 0, r + 0.72, frontZ - 0.35, paint, geos);
  const screen = box(body, 0.62, 0.28, 0.03, 0, r + 1.05, frontZ - 0.55, glass, geos);
  screen.rotation.x = -0.2;
  box(body, 0.28, 0.16, 0.7, 0, r + 0.48, -0.05, paint, geos);
  box(body, 0.42, 0.1, 0.55, 0, r + 0.62, rearZ + 0.35, dark, geos);
  box(body, 0.22, 0.32, 0.55, 0.38, r + 0.48, rearZ + 0.28, paint, geos);
  box(body, 0.22, 0.32, 0.55, -0.38, r + 0.48, rearZ + 0.28, paint, geos);
  box(body, 0.16, 0.2, 0.7, 0.22, r + 0.18, 0.1, bronze, geos);
  box(body, 0.62, 0.04, 0.08, 0, r + 1.02, 0.02, dark, geos);
}

function rider(
  body: THREE.Object3D,
  spec: BikeSpec,
  cloth: THREE.Material,
  helmetMat: THREE.Material,
  geos: THREE.BufferGeometry[],
) {
  const rider = new THREE.Group();
  rider.name = "Rider";
  const tuck = spec.id === "sport" ? 0.7 : spec.id === "adventure" ? 0.15 : 0.28;
  const hipY = spec.id === "sport" ? spec.wheelR + 0.62 : spec.wheelR + 0.7;
  rider.position.set(0, hipY, spec.id === "cruiser" ? -0.15 : -0.02);
  rider.rotation.x = tuck;
  body.add(rider);
  box(rider, 0.34, 0.22, 0.24, 0, 0.1, 0, cloth, geos);
  box(rider, 0.4, 0.42, 0.22, 0, 0.4, 0.02, cloth, geos);
  box(rider, 0.14, 0.28, 0.12, 0.2, 0.32, 0.12, cloth, geos);
  box(rider, 0.14, 0.28, 0.12, -0.2, 0.32, 0.12, cloth, geos);
  const helm = new THREE.SphereGeometry(0.15, 16, 12);
  geos.push(helm);
  const helmMesh = new THREE.Mesh(helm, helmetMat);
  helmMesh.position.set(0, 0.68, 0.06);
  helmMesh.castShadow = true;
  rider.add(helmMesh);
  box(rider, 0.16, 0.12, 0.28, 0.16, 0.02, 0.12, cloth, geos);
  box(rider, 0.16, 0.12, 0.28, -0.16, 0.02, 0.12, cloth, geos);
}
