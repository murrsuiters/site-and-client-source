import * as THREE from "three";
import { OrbitControls } from "/preview-lib/OrbitControls.js";

const placePicker = document.querySelector("#place");
const status = document.querySelector("#status");
const viewport = document.querySelector("#viewport");
const canvas = document.querySelector("#scene");
const reset = document.querySelector("#reset");

function polyhedron(vertices, triangles) {
  const geometry = new THREE.BufferGeometry();
  const positions = triangles.flatMap((index) => vertices[index]);
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  return geometry;
}

function createParts(parts) {
  const floor = [[-.5, -.5, -.5], [.5, -.5, -.5], [.5, -.5, .5], [-.5, -.5, .5]];
  const geometries = {
    block: new THREE.BoxGeometry(),
    ball: new THREE.SphereGeometry(.5, 24, 16),
    cylinder: new THREE.CylinderGeometry(.5, .5, 1, 24).rotateZ(Math.PI / 2),
    verticalCylinder: new THREE.CylinderGeometry(.5, .5, 1, 24),
    wedge: polyhedron(
      [...floor, [-.5, .5, .5], [.5, .5, .5]],
      [0, 1, 2, 0, 2, 3, 3, 2, 5, 3, 5, 4, 0, 3, 4, 1, 5, 2, 0, 4, 5, 0, 5, 1]
    ),
    cornerWedge: polyhedron(
      [...floor, [-.5, .5, .5]],
      [0, 1, 2, 0, 2, 3, 3, 2, 4, 0, 3, 4, 0, 4, 1, 1, 4, 2]
    )
  };
  const groups = Map.groupBy(parts, (part) => part.shape);
  const model = new THREE.Group();
  const opaqueMaterial = new THREE.MeshLambertMaterial();
  const scale = new THREE.Vector3();
  const transform = new THREE.Matrix4();
  const color = new THREE.Color();

  for (const [shape, group] of groups) {
    const geometry = geometries[shape];
    const opaqueCount = group.filter((part) => part.opacity === 1).length;
    const batch = new THREE.InstancedMesh(geometry, opaqueMaterial, opaqueCount);
    let index = 0;
    for (const part of group) {
      const [x, y, z, r00, r01, r02, r10, r11, r12, r20, r21, r22] = part.transform;
      transform.set(r00, r01, r02, x, r10, r11, r12, y, r20, r21, r22, z, 0, 0, 0, 1);
      transform.scale(scale.fromArray(part.size));
      if (Array.isArray(part.color)) color.setRGB(...part.color, THREE.SRGBColorSpace);
      else color.setHex(part.color);

      if (part.opacity === 1) {
        batch.setColorAt(index, color);
        batch.setMatrixAt(index++, transform);
      } else {
        const material = new THREE.MeshLambertMaterial({
          color, opacity: part.opacity, transparent: true, depthWrite: false
        });
        const mesh = new THREE.Mesh(geometry, material);
        mesh.matrix.copy(transform);
        mesh.matrixAutoUpdate = false;
        mesh.receiveShadow = true;
        model.add(mesh);
      }
    }
    if (opaqueCount) {
      batch.castShadow = true;
      batch.receiveShadow = true;
      model.add(batch);
    }
  }
  return model;
}

function showPlace(parts) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xc4d6e4);
  const model = createParts(parts);
  scene.add(model);

  const bounds = new THREE.Box3().setFromObject(model);
  const center = bounds.getCenter(new THREE.Vector3());
  const size = bounds.getSize(new THREE.Vector3());
  const extent = Math.max(size.x, size.y, size.z, 1);
  const sun = new THREE.DirectionalLight(0xfff3dc, 1.3);
  sun.position.copy(center).addScaledVector(new THREE.Vector3(-.6, 1.2, .65), extent);
  sun.target.position.copy(center);
  sun.castShadow = true;
  sun.shadow.camera.left = -extent;
  sun.shadow.camera.right = extent;
  sun.shadow.camera.top = extent;
  sun.shadow.camera.bottom = -extent;
  sun.shadow.camera.far = extent * 4;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -.00012;
  sun.shadow.normalBias = extent * .00055;
  renderer.shadowMap.needsUpdate = true;
  scene.add(new THREE.HemisphereLight(0xdbeaff, 0xa09682, 1.45), sun, sun.target);

  // Keep depth precision for the paths and other thin layers above the baseplate.
  const camera = new THREE.PerspectiveCamera(45, 1, extent / 200, extent * 24);
  const controls = new OrbitControls(camera, canvas);
  controls.listenToKeyEvents(canvas);
  controls.maxDistance = extent * 12;
  const view = new THREE.Vector3(.9, 1.12, 1).normalize();
  const render = () => renderer.render(scene, camera);

  function resetView() {
    const aim = new THREE.PerspectiveCamera(camera.fov, camera.aspect);
    aim.position.copy(center).add(view);
    aim.lookAt(center);
    aim.updateMatrixWorld();
    const halfFov = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    let distance = 0;
    for (const x of [bounds.min.x, bounds.max.x]) {
      for (const y of [bounds.min.y, bounds.max.y]) {
        for (const z of [bounds.min.z, bounds.max.z]) {
          const point = new THREE.Vector3(x, y, z).applyMatrix4(aim.matrixWorldInverse);
          const fit = Math.max(Math.abs(point.x) / camera.aspect, Math.abs(point.y)) / halfFov;
          distance = Math.max(distance, fit + point.z + 1);
        }
      }
    }
    camera.position.copy(center).addScaledVector(view, distance * 1.07);
    controls.target.copy(center);
    controls.update();
    render();
  }

  function resize() {
    const width = Math.max(1, viewport.clientWidth);
    const height = Math.max(1, viewport.clientHeight);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    resetView();
  }

  resize();
  controls.addEventListener("change", render);
  reset.addEventListener("click", resetView);
  new ResizeObserver(resize).observe(viewport);
}

async function run() {
  const files = await fetch("/places");
  if (!files.ok) throw new Error("Could not list local places.");
  const { places } = await files.json();
  const names = places.filter((name) => /\.rbxlx?$/i.test(name));
  if (!names.length) throw new Error("Add a .rbxl or .rbxlx place to server/vendor/places.");

  const query = new URLSearchParams(location.search);
  const selected = query.get("place") ?? names[0];
  for (const name of names) placePicker.add(new Option(name, name));
  placePicker.value = selected;
  placePicker.disabled = false;
  placePicker.addEventListener("change", () => {
    location.search = new URLSearchParams({ place: placePicker.value });
  });
  if (!names.includes(selected)) throw new Error("This place file is missing. Choose a local place.");

  status.textContent = "Loading " + selected + "…";
  const response = await fetch("/api/preview?" + new URLSearchParams({ place: selected }));
  const { parts, error } = await response.json();
  if (!response.ok) throw new Error(error);
  showPlace(parts);
  document.title = selected.replace(/\.rbxlx?$/i, "") + " · Local Place Viewer";
  document.querySelector("#part-count").textContent = parts.length.toLocaleString() + " rendered parts";
  canvas.hidden = false;
  status.hidden = true;
  reset.disabled = false;
}

run().catch((error) => {
  status.textContent = error.message;
  console.error(error);
});
