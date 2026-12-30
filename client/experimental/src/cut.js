// Parts cut straight through, by the graphics card: whatever of the mesh is past a plane isn't drawn, nor its shadow. Roblox has nothing
// like it (its scripts have to make cut copies with CSG, or shrink the part), so a script asks for it with an attribute of the part,
// ReggieCut, a Vector3: the way the cut faces (a unit vector in the part's own space) times (100 + how far along it the cut is, studs).
// 1000 long or more: whole. A mesh with bones is cut in the shape it has at rest, so the cut stays on the same place of it however it bends. Scripts can tell that it works by the Workspace's ReggieMeshCut attribute (script.js).
import * as THREE from "three";

export const CUT = "ReggieCut";
const WHOLE = 1e6;
/** Where a part is cut, in the space of a mesh that `local` puts in the part: [x, y, z, how far], or null for a part nobody cuts. */
export function cutOf(part, local) {
  const v = part.attrs?.get(CUT)?.v;
  if (!Array.isArray(v) || v.length < 3) return null;
  const long = Math.hypot(v[0], v[1], v[2]);
  if (!(long > 0.01)) return null;
  const x = v[0] / long, y = v[1] / long, z = v[2] / long, e = local.elements;
  return [e[0] * x + e[1] * y + e[2] * z, e[4] * x + e[5] * y + e[6] * z, e[8] * x + e[9] * y + e[10] * z, long > 999 ? WHOLE : long - 100 - (e[12] * x + e[13] * y + e[14] * z)];
}

/** Makes a material cut its instances (aCut, scene.js). The mesh's inside, seen through the cut, is lit as a flat end, so it looks solid. */
export function cutting(m, bends = false) {
  const before = m.onBeforeCompile, key = m.customProgramCacheKey, oneSided = m.side === THREE.FrontSide;
  m.side = THREE.DoubleSide;
  m.onBeforeCompile = (s, r) => {
    before.call(m, s, r);
    s.vertexShader = s.vertexShader.replace("void main() {", "attribute vec4 aCut; varying highp float vCut; varying float vCutOn; varying vec3 vCutWay;\nvoid main() {")
      .replace("#include <project_vertex>", `vCut = dot(aCut.xyz, position) - aCut.w; vCutOn = aCut.w < ${WHOLE / 2}.0 ? 1.0 : 0.0;
vCutWay = normalMatrix * normalize(transpose(inverse(mat3(instanceMatrix))) * ${bends ? "(mat3(bend) * aCut.xyz)" : "aCut.xyz"});\n#include <project_vertex>`);
    s.fragmentShader = s.fragmentShader.replace("void main() {", `varying highp float vCut; varying float vCutOn; varying vec3 vCutWay;\nvoid main() {
if (vCutOn > 0.5 ? vCut > 0.0 : ${oneSided ? "!gl_FrontFacing" : "false"}) discard;`)
      .replace("#include <normal_fragment_maps>", "#include <normal_fragment_maps>\nif (vCutOn > 0.5 && !gl_FrontFacing) normal = normalize(vCutWay);");
  };
  m.customProgramCacheKey = () => `${key.call(m)}|cut${oneSided ? 1 : 2}${bends ? "b" : ""}`;
  return m;
}
