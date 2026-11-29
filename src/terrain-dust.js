import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { MaterialPluginBase } from '@babylonjs/core/Materials/materialPluginBase.js';
import { CreatePlane } from '@babylonjs/core/Meshes/Builders/planeBuilder.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData.js';
import { Vector3, Quaternion, Matrix } from '@babylonjs/core/Maths/math.vector.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';

const randomSource = seed => () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 4294967296;
};

class DustBodyMask extends MaterialPluginBase {
  constructor(material, state) {
    super(material, 'DustBodyMask', 210, { DUST_BODY_MASK: true }, true, false);
    this.state = state; this.registerForExtraEvents = true; this.doNotSerialize = true;
    this._enable(true);
  }
  getClassName() { return 'DustBodyMask'; }
  getUniforms() {
    return { ubo: [
      { name: 'dustBodyInverse', size: 16, type: 'mat4' },
      { name: 'dustBodyEnabled', size: 1, type: 'float' },
      { name: 'dustViewportFade', size: 2, type: 'vec2' },
      { name: 'dustBodyMinimum', size: 4, type: 'vec4', arraySize: 25 },
      { name: 'dustBodyMaximum', size: 4, type: 'vec4', arraySize: 25 },
    ], fragment: `uniform mat4 dustBodyInverse; uniform float dustBodyEnabled; uniform vec2 dustViewportFade;
      uniform vec4 dustBodyMinimum[25]; uniform vec4 dustBodyMaximum[25];` };
  }
  hardBindForSubMesh(uniformBuffer, scene, engine, subMesh) {
    const stage3 = subMesh.getMesh().metadata?.dustStage === 3;
    const viewport = scene.activeCamera?.viewport, height = engine.getRenderHeight();
    uniformBuffer.updateFloat2('dustViewportFade', viewport ? viewport.y * height : 0,
      stage3 && viewport?.y > 0 ? viewport.height * height * 0.11 : 0);
    uniformBuffer.updateMatrix('dustBodyInverse', this.state.inverse);
    uniformBuffer.updateFloat('dustBodyEnabled', stage3 && this.state.count ? 1 : 0);
    uniformBuffer.updateFloatArray('dustBodyMinimum', this.state.minimum);
    uniformBuffer.updateFloatArray('dustBodyMaximum', this.state.maximum);
  }
  getCustomCode(shaderType) {
    if (shaderType !== 'fragment') return null;
    return { CUSTOM_FRAGMENT_BEFORE_FRAGCOLOR: `
      if (dustViewportFade.y > 0.0) {
        color.a *= smoothstep(0.0, dustViewportFade.y, gl_FragCoord.y - dustViewportFade.x);
      }
      if (dustBodyEnabled > 0.5) {
        vec3 dustBodyPoint = (dustBodyInverse * vec4(vPositionW, 1.0)).xyz;
        for (int dustBodyIndex = 0; dustBodyIndex < 25; dustBodyIndex++) {
          vec4 dustMinimum = dustBodyMinimum[dustBodyIndex];
          vec3 dustMaximum = dustBodyMaximum[dustBodyIndex].xyz;
          if (dustMinimum.w > 0.5 && dustBodyPoint.y >= dustMinimum.y && dustBodyPoint.y <= dustMaximum.y) {
            vec2 dustSideGap = max(dustMinimum.xz - dustBodyPoint.xz, dustBodyPoint.xz - dustMaximum.xz);
            float dustOutside = max(dustSideGap.x, dustSideGap.y);
            if (dustOutside <= 0.0) discard;
            color.a *= smoothstep(0.0, 0.018, dustOutside);
          }
        }
      }
    ` };
  }
}

// One small, irregular opacity texture and one plane geometry serve every burst.
// Positions remain under the crack's tile root, including while the board turns.
export function createTerrainDust(scene, { reducedMotion = false, glow } = {}) {
  const bodyMask = { root: null, bodies: [], inverse: Matrix.Identity(), count: 0,
    minimum: new Float32Array(25 * 4), maximum: new Float32Array(25 * 4) };
  const texture = new DynamicTexture('terrain-dust-grain', 64, scene, false);
  const context = texture.getContext(), pixels = context.createImageData(64, 64);
  const random = randomSource(7319), lobes = Array.from({ length: 9 }, () => ({
    x: 15 + random() * 34, y: 22 + random() * 20,
    rx: 7 + random() * 12, ry: 4 + random() * 8,
  }));
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
    let density = 0;
    for (const lobe of lobes) density += Math.exp(-2 * (((x - lobe.x) / lobe.rx) ** 2 + ((y - lobe.y) / lobe.ry) ** 2));
    const edge = Math.sin(Math.PI * x / 63) * Math.sin(Math.PI * y / 63);
    const i = (y * 64 + x) * 4;
    pixels.data.set([255, 255, 255, Math.min(235, density * 110) * edge * (0.62 + random() * 0.38)], i);
  }
  context.putImageData(pixels, 0, 0); texture.hasAlpha = true; texture.update();
  const material = new StandardMaterial('terrain-dust-material', scene);
  material.diffuseTexture = texture; material.useAlphaFromDiffuseTexture = true;
  material.disableLighting = true; material.emissiveColor.set(0.78, 0.65, 0.48);
  material.diffuseColor.set(0, 0, 0); material.specularColor.set(0, 0, 0);
  material.transparencyMode = StandardMaterial.MATERIAL_ALPHABLEND;
  material.allowShaderHotSwapping = false;
  const prototype = CreatePlane('terrain-dust-prototype', { size: 1 }, scene);
  prototype.material = material; prototype.billboardMode = Mesh.BILLBOARDMODE_ALL;
  // Warm the same translucent, non-uniformly scaled variant as live wisps.
  prototype.visibility = 0.5; prototype.scaling.set(0.20, 0.12, 1);
  prototype.isPickable = false; prototype.setEnabled(false); glow?.addExcludedMesh(prototype);
  const sideMaterial = new StandardMaterial('terrain-cut-dust-material', scene);
  sideMaterial.diffuseTexture = texture; sideMaterial.useAlphaFromDiffuseTexture = true;
  sideMaterial.disableLighting = true; sideMaterial.emissiveColor.set(0.94, 0.80, 0.61);
  sideMaterial.diffuseColor.set(0, 0, 0); sideMaterial.specularColor.set(0, 0, 0);
  sideMaterial.transparencyMode = StandardMaterial.MATERIAL_ALPHABLEND;
  sideMaterial.allowShaderHotSwapping = false;
  const sidePrototype = prototype.clone('terrain-cut-dust-prototype', null, true);
  sidePrototype.material = sideMaterial; sidePrototype.setEnabled(false); glow?.addExcludedMesh(sidePrototype);
  const trailTexture = new DynamicTexture('terrain-dust-strands', { width: 64, height: 128 }, scene, false);
  const trailContext = trailTexture.getContext(), trailPixels = trailContext.createImageData(64, 128);
  const cloudLobes = [[0.28, 0.18, 0.24, 0.13], [0.55, 0.13, 0.26, 0.14], [0.73, 0.29, 0.21, 0.16], [0.39, 0.34, 0.23, 0.16]];
  const stemLobes = [[0.30, 0.53, 0.24, 0.05], [0.66, 0.66, 0.27, 0.055], [0.35, 0.80, 0.23, 0.05], [0.60, 0.93, 0.25, 0.045]];
  const smooth = value => { const t = Math.max(0, Math.min(1, value)); return t * t * (3 - 2 * t); };
  for (let y = 0; y < 128; y++) for (let x = 0; x < 64; x++) {
    const t = y / 127, across = x / 63;
    const center = 0.5 + Math.sin(t * 12) * 0.07 + Math.sin(t * 29) * 0.025;
    const width = 0.18 + Math.sin(t * Math.PI) * 0.065;
    const body = Math.exp(-2 * ((across - center) / width) ** 2);
    const fringe = Math.exp(-2 * ((across - center - 0.14 * Math.sin(t * 8)) / (width * 1.8)) ** 2) * 0.3;
    const taper = smooth(t / 0.06) * smooth((1 - t) / 0.08);
    let cloud = 0;
    for (const [cx, cy, rx, ry] of cloudLobes) cloud += Math.exp(-2 * (((across - cx) / rx) ** 2 + ((t - cy) / ry) ** 2));
    let stemCloud = 0;
    for (const [cx, cy, rx, ry] of stemLobes) stemCloud += Math.exp(-2 * (((across - cx) / rx) ** 2 + ((t - cy) / ry) ** 2));
    const upper = 1 - smooth((t - 0.32) / 0.23);
    const edgeFade = smooth(t / 0.045) * smooth(across / 0.08) * smooth((1 - across) / 0.08);
    const core = Math.min(225, cloud * 155) * upper * edgeFade;
    // Short offset billows leave air between them. A very faint connector is
    // enough to read the trail without stretching a solid rope down the fall.
    const stem = Math.min(205, stemCloud * 205 + (body + fringe) * 18) * taper * (1 - upper * 0.8);
    const billow = 0.68 + Math.sin(across * 17 + t * 21) * Math.sin(across * 9 - t * 33) * 0.24;
    trailPixels.data.set([255, 255, 255, Math.max(core, stem) * billow], (y * 64 + x) * 4);
  }
  trailContext.putImageData(trailPixels, 0, 0); trailTexture.hasAlpha = true;
  // Canvas top maps to UV 1: the old upper end of each ribbon.
  trailTexture.update(true);
  const trailMaterial = new StandardMaterial('terrain-dust-trail-material', scene);
  trailMaterial.diffuseTexture = trailTexture; trailMaterial.useAlphaFromDiffuseTexture = true;
  trailMaterial.disableLighting = true; trailMaterial.emissiveColor.copyFrom(material.emissiveColor);
  trailMaterial.diffuseColor.set(0, 0, 0); trailMaterial.specularColor.set(0, 0, 0);
  trailMaterial.transparencyMode = StandardMaterial.MATERIAL_ALPHABLEND; trailMaterial.allowShaderHotSwapping = false;
  const trailPrototype = new Mesh('terrain-dust-trail-prototype', scene), ribbonRows = 20, ribbonColumns = 11;
  const ribbonData = new VertexData(), rp = [], rn = [], ru = [], rc = [], ri = [];
  for (let row = 0; row < ribbonRows; row++) {
    const t = row / (ribbonRows - 1);
    for (let column = 0; column < ribbonColumns; column++) {
      const across = column / (ribbonColumns - 1);
      rp.push((across - 0.5) * 0.1, t - 0.5, 0); rn.push(0, 0, -1); ru.push(across, t); rc.push(1, 1, 1, 1);
      if (row && column) {
        const a = (row - 1) * ribbonColumns + column - 1;
        ri.push(a, a + 1, a + ribbonColumns, a + 1, a + ribbonColumns + 1, a + ribbonColumns);
      }
    }
  }
  Object.assign(ribbonData, { positions: rp, normals: rn, uvs: ru, colors: rc, indices: ri }); ribbonData.applyToMesh(trailPrototype, true);
  trailPrototype.hasVertexAlpha = true; trailPrototype.material = trailMaterial;
  trailPrototype.isPickable = false; trailPrototype.visibility = 0.5;
  trailPrototype.setEnabled(false); glow?.addExcludedMesh(trailPrototype);
  new DustBodyMask(material, bodyMask); new DustBodyMask(trailMaterial, bodyMask);
  const particles = new Set(); let disposed = false;
  const flowPoint = Vector3.Zero(), flowShift = Vector3.Zero(), flowPrevious = Vector3.Zero(), flowNext = Vector3.Zero();
  const flowToBoard = Matrix.Identity(), flowFromBoard = Matrix.Identity();
  const flowCurl = new Float32Array(ribbonColumns), flowWarp = new Float32Array(ribbonColumns);
  // Integrate a small air current instead of projecting a whole puff out of a
  // wall in one frame. The shader still masks any overlap during the turn.
  const advect = (point, radius, state, offset, dt, seed) => {
    const x = point.x + state[offset], y = point.y + state[offset + 1], z = point.z + state[offset + 2];
    let forceX = 0, forceY = 0, forceZ = 0, strongest = 0;
    for (const body of bodyMask.bodies) {
      if (body.enabled === false) continue;
      const lo = body.minimum, hi = body.maximum;
      if (y < lo.y || y > hi.y + radius * 0.55) continue;
      const gapX = Math.max(lo.x - x, x - hi.x), gapZ = Math.max(lo.z - z, z - hi.z);
      if (gapX > radius || gapZ > radius) continue;
      // The nearest face supplies the normal, including when a broad fringe
      // reaches the wall before its center does. Tangential motion rounds edges.
      const left = Math.abs(x - lo.x), right = Math.abs(x - hi.x);
      const back = Math.abs(z - lo.z), front = Math.abs(z - hi.z);
      const faceX = Math.min(left, right) < Math.min(back, front);
      const nx = faceX ? (left < right ? -1 : 1) : 0;
      const nz = faceX ? 0 : (back < front ? -1 : 1);
      const gap = Math.max(gapX, gapZ);
      const contact = smooth((radius - gap) / Math.max(0.05, radius));
      const above = 1 - smooth((y - hi.y) / Math.max(0.04, radius * 0.55));
      const below = smooth((y - lo.y + radius * 0.45) / Math.max(0.04, radius * 0.45));
      const strength = contact * above * below;
      const sign = Math.sin(seed + (faceX ? 1.7 : 3.1)) >= 0 ? 1 : -1;
      forceX += (nx * 0.55 - nz * sign * 0.72) * strength;
      forceZ += (nz * 0.55 + nx * sign * 0.72) * strength;
      forceY = Math.max(forceY, 1.85 * strength);
      strongest = Math.max(strongest, strength);
    }
    const response = 1 - Math.exp(-dt * (strongest ? 12 : 5));
    state[offset + 3] += (forceX - state[offset + 3]) * response;
    state[offset + 4] += (forceY - state[offset + 4]) * response;
    state[offset + 5] += (forceZ - state[offset + 5]) * response;
    state[offset] += state[offset + 3] * dt;
    state[offset + 1] += state[offset + 4] * dt;
    state[offset + 2] += state[offset + 5] * dt;
    flowNext.set(point.x + state[offset], point.y + state[offset + 1], point.z + state[offset + 2]);
    if (state[offset + 9]) flowPrevious.set(state[offset + 6], state[offset + 7], state[offset + 8]);
    else { flowPrevious.copyFrom(point); state[offset + 9] = 1; }
    // A wide ribbon section can move much faster than the air current as its
    // source falls. Sweep its center too, retaining slide along the first face
    // instead of letting buoyancy pull it through an underside or a corner.
    for (let pass = 0; pass < 3; pass++) {
      let first = 2, hitAxis = -1, hitSign = 0, hitPlane = 0;
      for (const body of bodyMask.bodies) {
        if (body.enabled === false) continue;
        const lo = body.minimum, hi = body.maximum;
        if (flowPrevious.x > lo.x && flowPrevious.x < hi.x && flowPrevious.y > lo.y && flowPrevious.y < hi.y && flowPrevious.z > lo.z && flowPrevious.z < hi.z) {
          // A newborn, still-transparent sample may start within a broad face.
          // Put its initial path on the nearest exit before it becomes visible.
          let nearest = Infinity, axis = 0, sign = -1, plane = 0;
          for (let k = 0; k < 3; k++) {
            const p = k === 0 ? flowPrevious.x : k === 1 ? flowPrevious.y : flowPrevious.z;
            const low = k === 0 ? lo.x : k === 1 ? lo.y : lo.z, high = k === 0 ? hi.x : k === 1 ? hi.y : hi.z;
            if (p - low < nearest) { nearest = p - low; axis = k; sign = -1; plane = low; }
            if (high - p < nearest) { nearest = high - p; axis = k; sign = 1; plane = high; }
          }
          if (axis === 0) flowPrevious.x = flowNext.x = plane + sign * 0.006;
          else if (axis === 1) flowPrevious.y = flowNext.y = plane + sign * 0.006;
          else flowPrevious.z = flowNext.z = plane + sign * 0.006;
        }
        let enter = 0, leave = 1, axis = -1, sign = 0, plane = 0;
        for (let k = 0; k < 3; k++) {
          const p = k === 0 ? flowPrevious.x : k === 1 ? flowPrevious.y : flowPrevious.z;
          const end = k === 0 ? flowNext.x : k === 1 ? flowNext.y : flowNext.z;
          const low = k === 0 ? lo.x : k === 1 ? lo.y : lo.z, high = k === 0 ? hi.x : k === 1 ? hi.y : hi.z;
          const delta = end - p;
          if (Math.abs(delta) < 1e-8) { if (p < low || p > high) { leave = -1; break; } continue; }
          const near = ((delta > 0 ? low : high) - p) / delta;
          const far = ((delta > 0 ? high : low) - p) / delta;
          if (near >= enter) { enter = near; axis = k; sign = delta > 0 ? -1 : 1; plane = delta > 0 ? low : high; }
          leave = Math.min(leave, far);
        }
        if (axis >= 0 && enter <= leave && enter >= 0 && enter <= 1 && enter < first) {
          first = enter; hitAxis = axis; hitSign = sign; hitPlane = plane;
        }
      }
      if (hitAxis < 0) break;
      if (hitAxis === 0) flowNext.x = hitPlane + hitSign * 0.006;
      else if (hitAxis === 1) flowNext.y = hitPlane + hitSign * 0.006;
      else flowNext.z = hitPlane + hitSign * 0.006;
      if (state[offset + 3 + hitAxis] * hitSign < 0) state[offset + 3 + hitAxis] = 0;
    }
    state[offset] = flowNext.x - point.x; state[offset + 1] = flowNext.y - point.y; state[offset + 2] = flowNext.z - point.z;
    state[offset + 6] = flowNext.x; state[offset + 7] = flowNext.y; state[offset + 8] = flowNext.z;
    flowShift.set(state[offset], state[offset + 1], state[offset + 2]);
  };
  const billowGates = [0.24, 0.40, 0.58], billowDepths = [0.05, 0.32, 0.70];
  const remove = particle => {
    particles.delete(particle); glow?.removeExcludedMesh(particle.mesh);
    particle.mesh.dispose(false, false);
    particle.anchor.dispose();
  };
  const clear = parent => {
    for (const particle of particles) if (!parent || particle.owner === parent) remove(particle);
  };
  const fractureBillow = (position, random, normal = null) => {
    const direction = normal && Math.hypot(normal.x, normal.z) > 0.05 ? normal : position;
    const angle = Math.atan2(direction.z, direction.x) + (random() - 0.5) * (normal ? 0.24 : 0.7);
    const drift = reducedMotion ? 0.10 : 0.28 + random() * 0.18;
    return { duration: normal ? (reducedMotion ? 300 + random() * 80 : 550 + random() * 200) : reducedMotion ? 350 + random() * 100 : 750 + random() * 200,
      dx: Math.cos(angle) * drift, dz: Math.sin(angle) * drift };
  };
  const spatialSamples = (candidates, count, start) => {
    const selected = [], used = new Set(), regions = new Set();
    for (let i = 0; i < Math.min(count, candidates.length); i++) {
      let next = start % candidates.length, best = -1;
      if (selected.length) for (let j = 0; j < candidates.length; j++) {
        if (used.has(j)) continue;
        const candidate = candidates[j];
        const distance = Math.min(...selected.map(other => Vector3.DistanceSquared(candidate.position, other.position)));
        const score = distance * (regions.has(candidate.cutId ?? candidate.part) ? 1 : 1.35);
        if (score > best) { best = score; next = j; }
      }
      used.add(next); regions.add(candidates[next].cutId ?? candidates[next].part); selected.push(candidates[next]);
    }
    return selected;
  };
  const spawn = (owner, stage, tileIndex, random, now, position, emitter = null, billow = null) => {
    const anchor = new TransformNode(`terrain-dust-anchor-${stage}`, scene); anchor.parent = owner;
    const source = stage === 3 && emitter ? trailPrototype : stage === 2 && emitter?.outlet ? sidePrototype : prototype;
    const mesh = source.clone(`terrain-dust-${stage}`, anchor, true);
    mesh.setEnabled(true); mesh.visibility = 0; mesh.isPickable = false;
    mesh.metadata = { terrainDust: true, dustStage: stage, tileIndex,
      dustOrigin: billow && stage === 3 ? 'diffusion' : emitter ? (stage === 2 ? (emitter.outlet === 'top' ? 'crack' : 'side') : 'fragment') : 'crack', emitterPart: emitter?.part,
      dustBillow: Boolean(billow), sourceRibbon: billow?.sourceRibbon,
      emitterVertexIndex: emitter?.index, sourceMaterialIndex: emitter?.materialIndex, sourceTriangle: emitter?.triangle,
      emitterLocalNormal: emitter?.normal?.asArray(), cutId: emitter?.cutId,
      dustOutlet: emitter?.outlet, dustOutletEdge: emitter?.edge, emitterVentDirection: emitter?.vent?.asArray(),
      emitterNormalClearance: emitter?.normalClearance, emitterVentClearance: emitter?.ventClearance,
      emitterRimHeight: emitter?.outlet === 'top' ? emitter.position.y : undefined,
      emitterId: emitter?.mesh.uniqueId, emitterLocalPoint: emitter?.point.asArray() };
    glow?.addExcludedMesh(mesh);
    const size = billow ? 0.55 + random() * 0.15 : (stage === 2 ? 0.20 : stage === 3 ? 0.16 : 0.18) + random() * 0.12;
    anchor.position.copyFrom(position);
    if (stage === 3 && emitter) { mesh.makeGeometryUnique(); mesh.scaling.setAll(1); }
    else mesh.scaling.set(size * 0.65, size * 0.65 * 0.55, 1);
    mesh.computeWorldMatrix(true);
    particles.add({ mesh, anchor, owner, ready: mesh.isReady(true), requestedAt: now,
      x: position.x, y: stage === 3 && emitter ? Math.max(0.50, position.y) : position.y, z: position.z, size, stage,
      start: now + (billow ? 0 : random() * (stage === 3 && reducedMotion ? 15 : 65)),
      duration: billow?.duration ?? (stage === 3 && emitter ? (reducedMotion ? 1000 + random() * 150 : 2100 + random() * 350) : reducedMotion ? 300 : 430 + random() * 180),
      dx: billow?.dx ?? (random() - 0.5) * 0.10, dz: billow?.dz ?? (random() - 0.5) * 0.10,
      rise: billow?.rise ?? (billow ? (stage === 2 ? (reducedMotion ? 0.06 : 0.30) : reducedMotion ? 0.025 : 0.10) : reducedMotion ? 0.035 : 0.07 + random() * 0.08),
      phase: stage === 3 && emitter ? random() * Math.PI * 2 : 0,
      billow, billowGate: 0,
      emitter: stage === 3 ? emitter : null, previous: position.clone(), previousTime: now, velocity: Vector3.Zero(),
      ribbonPositions: stage === 3 && emitter ? new Float32Array(rp) : null,
      ribbonColors: stage === 3 && emitter ? new Float32Array(rc) : null,
      flow: stage === 3 ? new Float32Array((emitter ? ribbonRows : 1) * 10) : null, flowTime: now,
    });
  };
  const releaseParticle = (particle, now) => {
    if (!particle.ribbonPositions || particle.release) return;
    // Capture the final visible surface, even if the animation's last pose was
    // applied after this frame's dust update. The residual cloud belongs here.
    if (particle.emitter && !particle.emitter.mesh.isDisposed()) {
      const inverse = particle.owner.computeWorldMatrix(true).clone().invert();
      particle.head = inOwner(particle.emitter.mesh, particle.emitter.point, inverse);
    }
    const position = (particle.head || particle.previous).clone(), velocity = particle.velocity.scale(0.08);
    velocity.x = Math.max(-0.15, Math.min(0.15, velocity.x));
    velocity.y = Math.max(-0.35, Math.min(0.15, velocity.y));
    velocity.z = Math.max(-0.15, Math.min(0.15, velocity.z));
    particle.release = { position, velocity, time: now }; particle.emitter = null;
    Object.assign(particle.mesh.metadata, { dustReleased: true, releaseTime: now,
      releasePosition: position.asArray(), releaseVelocity: velocity.asArray() });
  };
  const localPoint = (mesh, index) => {
    const positions = mesh.getVerticesData('position'), point = Vector3.FromArray(positions, index * 3);
    const manager = mesh.morphTargetManager;
    for (let i = 0; manager && i < manager.numTargets; i++) {
      const target = manager.getTarget(i), data = target.getPositions();
      if (data && target.influence) point.addInPlace(Vector3.FromArray(data, index * 3).subtract(Vector3.FromArray(positions, index * 3)).scale(target.influence));
    }
    return point;
  };
  const inOwner = (mesh, point, inverseOwner) => Vector3.TransformCoordinates(
    Vector3.TransformCoordinates(point, mesh.computeWorldMatrix(true)), inverseOwner);
  const cutNormal = (mesh, index) => {
    const normals = mesh.getVerticesData('normal'), original = Vector3.FromArray(normals, index * 3), normal = original.clone();
    const manager = mesh.morphTargetManager;
    for (let i = 0; manager && i < manager.numTargets; i++) {
      const target = manager.getTarget(i), values = target.getNormals();
      if (values && target.influence) normal.addInPlace(Vector3.FromArray(values, index * 3).subtract(original).scale(target.influence));
    }
    return normal.normalize();
  };
  return {
    setOccluders(root, bodies) { bodyMask.root = root; bodyMask.bodies = bodies || []; },
    async warm() {
      for (const mesh of [prototype, sidePrototype, trailPrototype]) {
        mesh.computeWorldMatrix(true);
        while (!disposed && !mesh.isReady(true)) await new Promise(resolve => setTimeout(resolve, 16));
      }
    },
    emit(crack, stage, seed, now = performance.now(), { count: requestedCount } = {}) {
      if (disposed || crack.isDisposed()) return;
      clear(crack.parent);
      const positions = crack.getVerticesData('position'), random = randomSource(seed + stage * 997);
      if (!positions?.length) return;
      const count = requestedCount ?? (reducedMotion ? 5 : stage === 2 ? 16 : stage === 3 ? 10 : 11);
      let crackSites;
      if (stage === 2) {
        const candidates = [];
        const stride = Math.max(1, Math.ceil(positions.length / 3 / 128));
        for (let vertex = 0; vertex < positions.length; vertex += stride * 3) candidates.push({ vertex, position: Vector3.FromArray(positions, vertex) });
        crackSites = spatialSamples(candidates, count, Math.floor(random() * candidates.length));
      }
      for (let i = 0; i < count; i++) {
        if (crackSites && i >= crackSites.length) break;
        const vertex = crackSites ? crackSites[i].vertex : Math.floor(random() * (positions.length / 3)) * 3;
        const position = new Vector3(positions[vertex] * crack.scaling.x + crack.position.x,
          positions[vertex + 1] * crack.scaling.y + crack.position.y + (stage === 2 ? 0.10 : 0.025),
          positions[vertex + 2] * crack.scaling.z + crack.position.z);
        spawn(crack.parent, stage, crack.metadata.tileIndex, random, now, position, null,
          stage === 2 ? fractureBillow(position, random) : null);

      }
    },
    emitFragments(fragments, stage, seed, owner, now = performance.now(), { count: requestedCount, pulse = 0, topCount, sideOcclusion } = {}) {
      if (disposed || owner.isDisposed()) return;
      const random = randomSource(seed + stage * 997), inverse = owner.computeWorldMatrix(true).clone().invert();
      if (stage === 2) {
        const cuts = [], regions = new Map(), boundary = [Infinity, -Infinity, Infinity, -Infinity];
        for (const fragment of fragments) {
          const mesh = fragment.mesh;
          if (mesh.isDisposed() || !mesh.isEnabled()) continue;
          const sub = mesh.subMeshes.find(sub => sub.materialIndex === 2 && sub.indexCount), indices = mesh.getIndices();
          if (!sub || !mesh.getVerticesData('normal')) continue;
          const toOwner = mesh.computeWorldMatrix(true).multiply(inverse);
          const outer = mesh.subMeshes.find(sub => sub.materialIndex === 1 && sub.indexCount);
          if (outer) {
            const step = Math.max(3, Math.ceil(outer.indexCount / 64 / 3) * 3);
            for (let i = outer.indexStart; i < outer.indexStart + outer.indexCount; i += step) {
              const p = Vector3.TransformCoordinates(localPoint(mesh, indices[i]), toOwner);
              boundary[0] = Math.min(boundary[0], p.x); boundary[1] = Math.max(boundary[1], p.x);
              boundary[2] = Math.min(boundary[2], p.z); boundary[3] = Math.max(boundary[3], p.z);
            }
          }
          const originalPositions = mesh.getVerticesData('position');
          const surfaces = mesh.metadata.cutSurfaces?.length ? mesh.metadata.cutSurfaces : [sub];
          for (const surface of surfaces) {
            const regionId = surface.id ?? `part-${fragment.part}`;
            if (!regions.has(regionId)) regions.set(regionId, { radius: 0, active: false, top: -Infinity });
            const region = regions.get(regionId);
            const stride = Math.max(3, Math.ceil(surface.indexCount / 64 / 3) * 3);
            for (let i = surface.indexStart + (pulse % 2) * 3; i < surface.indexStart + surface.indexCount; i += stride) {
              const index = indices[i], point = localPoint(mesh, index), normal = cutNormal(mesh, index);
              const moving = !mesh.morphTargetManager || Vector3.DistanceSquared(point, Vector3.FromArray(originalPositions, index * 3)) >= 1e-7;
              const position = Vector3.TransformCoordinates(point, toOwner);
              const outward = Vector3.TransformCoordinates(point.add(normal), toOwner).subtract(position).normalize();
              if (position.y < -0.60 || position.y > 0.65) continue;
              const radius = Math.max(Math.abs(position.x), Math.abs(position.z));
              if (position.y < 0.18) region.radius = Math.max(region.radius, radius);
              region.top = Math.max(region.top, position.y);
              region.active ||= moving;
              cuts.push({ mesh, part: fragment.part, index, point, normal, position, outward, radius, moving, regionId, toOwner,
                originalHeight: originalPositions[index * 3 + 1],
                materialIndex: 2, triangle: i / 3, cutId: surface.id });
            }
            // Triangle strides often only encounter a wall's lower corner.
            // Retain actual upper-rim corners separately, including the one
            // nearest the junction, without changing the accepted side sample.
            const rimColumns = new Map();
            for (let i = surface.indexStart; i < surface.indexStart + surface.indexCount; i++) {
              const index = indices[i];
              const y = originalPositions[index * 3 + 1];
              if (y < 0.13) continue;
              const key = `${Math.round(originalPositions[index * 3] / 0.035)}:${Math.round(originalPositions[index * 3 + 2] / 0.035)}`;
              const previous = rimColumns.get(key);
              if (!previous || y > originalPositions[previous.index * 3 + 1]) rimColumns.set(key, { index, triangle: Math.floor(i / 3) });
            }
            const rimIndices = new Map([...rimColumns.values()].map(({ index, triangle }) => [index, triangle]));
            const rimList = [...rimIndices.keys()];
            if (rimList.length) {
              const nearest = rimList.reduce((a, b) => originalPositions[a * 3] ** 2 + originalPositions[a * 3 + 2] ** 2 <
                originalPositions[b * 3] ** 2 + originalPositions[b * 3 + 2] ** 2 ? a : b);
              const step = Math.max(1, Math.ceil(rimList.length / 47));
              const retained = new Set([nearest]);
              for (let i = 0; i < rimList.length && retained.size < 48; i += step) retained.add(rimList[i]);
              for (const index of retained) {
                const point = localPoint(mesh, index), normal = cutNormal(mesh, index);
                const position = Vector3.TransformCoordinates(point, toOwner);
                const outward = Vector3.TransformCoordinates(point.add(normal), toOwner).subtract(position).normalize();
                const moving = !mesh.morphTargetManager || Vector3.DistanceSquared(point, Vector3.FromArray(originalPositions, index * 3)) >= 1e-7;
                region.active ||= moving;
                cuts.push({ mesh, part: fragment.part, index, point, normal, position, outward, moving, regionId, toOwner,
                  originalHeight: originalPositions[index * 3 + 1], materialIndex: 2, triangle: rimIndices.get(index), cutId: surface.id, rimSample: true });
              }
            }
          }
        }
        if (!cuts.length) return;
        const count = requestedCount ?? (reducedMotion ? 4 : 8);
        // Emit at the outlets of opened cuts, rather than buried faces inside
        // the block. The still lower lip can emit when its opposing lip moves.
        const sides = cuts.filter(c => {
          if (c.rimSample || !regions.get(c.regionId).active || c.position.y >= 0.18) return false;
          const ratios = [c.position.x / boundary[1], c.position.z / boundary[3], c.position.x / boundary[0], c.position.z / boundary[2]];
          c.edge = ratios.indexOf(Math.max(...ratios));
          const covered = sideOcclusion?.[c.edge];
          if (covered && c.position.y >= covered[0] - 0.015 && c.position.y <= covered[1] + 0.015) return false;
          return ratios[c.edge] >= 0.88;
        });
        // The upper rim stays the upper rim when a roof piece tilts downward.
        // Selecting by the whole cut's current maximum discards those inner lips.
        const tops = cuts.filter(c => regions.get(c.regionId).active && c.rimSample);
        const selected = [], sideBudget = Math.min(count, pulse === 0 ? 8 : 6);
        // Every broken outer edge gets a lower and an upper outlet when possible,
        // rather than spending most samples on widely separated back corners.
        for (const targetY of [-0.36, 0.04]) for (const edge of [0, 1, 2, 3]) {
          if (selected.length >= sideBudget) break;
          const choices = sides.filter(c => c.edge === edge && !selected.some(s => Vector3.DistanceSquared(s.position, c.position) < 0.0064));
          choices.sort((a, b) => {
            const score = c => Math.abs(c.position.y - targetY) + 0.12 * Math.abs(edge % 2 ? c.position.x : c.position.z);
            return score(a) - score(b);
          });
          if (choices.length) selected.push({ ...choices[0], outlet: 'side' });
        }
        const unusedTops = tops.filter(c => !selected.some(s => s.mesh === c.mesh && s.index === c.index));
        const innerTops = unusedTops.filter(c => Math.abs(c.position.x) <= Math.max(Math.abs(boundary[0]), boundary[1]) * 0.75 &&
          Math.abs(c.position.z) <= Math.max(Math.abs(boundary[2]), boundary[3]) * 0.75);
        const topBudget = topCount ?? count - selected.length;
        const topSites = innerTops.length >= topBudget ? innerTops : unusedTops;
        random(); // Keep the accepted side-billow random sequence stable.
        let center = 0;
        for (let i = 1; i < topSites.length; i++) if (Math.hypot(topSites[i].position.x, topSites[i].position.z) < Math.hypot(topSites[center].position.x, topSites[center].position.z)) center = i;
        selected.push(...spatialSamples(topSites, topBudget, center).map(c => ({ ...c, outlet: 'top', edge: undefined })));
        for (const emitter of selected) {
          if (emitter.outlet === 'top') {
            emitter.vent = new Vector3(0, 1, 0); emitter.normalClearance = 0.025;
            const position = Vector3.TransformCoordinates(emitter.point.add(emitter.normal.scale(emitter.normalClearance)), emitter.toOwner);
            emitter.ventClearance = 0.08;
            position.y += emitter.ventClearance;
            spawn(owner, stage, emitter.mesh.metadata.tileIndex, random, now, position, emitter,
              { duration: reducedMotion ? 300 + random() * 80 : 600 + random() * 150,
                dx: (random() - 0.5) * (reducedMotion ? 0.06 : 0.22), dz: (random() - 0.5) * (reducedMotion ? 0.06 : 0.22),
                rise: reducedMotion ? 0.05 : 0.20 });
            continue;
          }
          const radial = emitter.outlet === 'side' ? [new Vector3(1, 0, 0), new Vector3(0, 0, 1), new Vector3(-1, 0, 0), new Vector3(0, 0, -1)][emitter.edge]
            : new Vector3(emitter.position.x, 0, emitter.position.z).normalize();
          const vent = radial.subtract(emitter.outward.scale(Vector3.Dot(radial, emitter.outward)));
          vent.y = 0; if (vent.lengthSquared() < 1e-5) vent.copyFrom(radial); vent.normalize();
          if (Vector3.Dot(vent, radial) < 0.35) vent.copyFrom(radial);
          emitter.vent = vent;
          emitter.normalClearance = 0.025; emitter.ventClearance = 0.08;
          const position = Vector3.TransformCoordinates(emitter.point.add(emitter.normal.scale(emitter.normalClearance)), emitter.toOwner)
            .add(vent.scale(emitter.ventClearance));
          spawn(owner, stage, emitter.mesh.metadata.tileIndex, random, now, position, emitter,
            fractureBillow(position, random, vent));
        }
        return;
      }
      const candidates = [];
      for (const fragment of fragments) {
        const mesh = fragment.mesh;
        if (mesh.isDisposed() || !mesh.isEnabled()) continue;
        const indices = mesh.getIndices(), sub = mesh.subMeshes.find(sub => sub.materialIndex === 1 && sub.indexCount);
        if (!sub) continue;
        const stride = Math.max(3, Math.ceil(sub.indexCount / 64 / 3) * 3);
        for (let i = sub.indexStart; i < sub.indexStart + sub.indexCount; i += stride) {
          const index = indices[i], point = localPoint(mesh, index);
          const position = inOwner(mesh, point, inverse);
          if (stage === 2 && (position.y > 0.12 || position.y < -0.50)) continue;
          const edge = Math.abs(position.x) >= Math.abs(position.z) ? (position.x >= 0 ? 0 : 2) : (position.z >= 0 ? 1 : 3);
          const covered = sideOcclusion?.[edge];
          if (covered && position.y >= covered[0] - 0.015 && position.y <= covered[1] + 0.015) continue;
          candidates.push({ mesh, part: fragment.part, index, point, position, edge });
        }
      }
      if (!candidates.length) return;
      const count = reducedMotion ? 4 : stage === 2 ? 10 : 8;
      for (let i = 0; i < count; i++) {
        let emitter;
        if (stage === 2 || stage === 3) {
          const axis = i % 4, direction = [[1, 0], [0, 1], [-1, 0], [0, -1]][axis];
          const sorted = candidates.slice().sort((a, b) =>
            (b.position.x - a.position.x) * direction[0] + (b.position.z - a.position.z) * direction[1]);
          emitter = sorted[Math.floor(random() * Math.max(1, Math.floor(sorted.length * 0.10)))];
        } else emitter = candidates[Math.floor(random() * candidates.length)];
        let position = emitter.position.clone();
        if (stage === 3) {
          // Retain the surface clearance in emitter-local space, so every
          // follow update rotates and scales it together with the falling clod.
          const normals = emitter.mesh.getVerticesData('normal'), offset = emitter.index * 3;
          const original = normals ? Vector3.FromArray(normals, offset) : new Vector3(emitter.point.x, 0, emitter.point.z).normalize();
          const normal = original.clone();
          const manager = emitter.mesh.morphTargetManager;
          for (let j = 0; manager && j < manager.numTargets; j++) {
            const target = manager.getTarget(j), values = target.getNormals();
            if (values && target.influence) normal.addInPlace(Vector3.FromArray(values, offset).subtract(original).scale(target.influence));
          }
          const point = emitter.point.add(normal.normalize().scale(0.045));
          emitter = { ...emitter, point };
          position = inOwner(emitter.mesh, point, inverse);
        } else {
          const radius = Math.hypot(position.x, position.z) || 1;
          const clearance = stage === 2 ? 0.07 : 0.018;
          position.x += position.x / radius * clearance; position.z += position.z / radius * clearance;
        }
        spawn(owner, stage, emitter.mesh.metadata.tileIndex, random, now, position, emitter,
          stage === 2 ? fractureBillow(position, random) : null);
      }
    },
    release(owner, now = performance.now()) {
      for (const particle of particles) if (!owner || particle.owner === owner) releaseParticle(particle, now);
    },
    update(now) {
      bodyMask.count = 0; bodyMask.minimum.fill(0);
      const flowActive = bodyMask.root && !bodyMask.root.isDisposed();
      if (flowActive) {
        bodyMask.root.computeWorldMatrix(true).invertToRef(bodyMask.inverse);
        for (const body of bodyMask.bodies) {
          if (body.enabled === false || bodyMask.count >= 25) continue;
          const offset = bodyMask.count++ * 4;
          bodyMask.minimum[offset] = body.minimum.x; bodyMask.minimum[offset + 1] = body.minimum.y;
          bodyMask.minimum[offset + 2] = body.minimum.z; bodyMask.minimum[offset + 3] = 1;
          bodyMask.maximum[offset] = body.maximum.x; bodyMask.maximum[offset + 1] = body.maximum.y;
          bodyMask.maximum[offset + 2] = body.maximum.z;
        }
      }
      for (const particle of particles) {
        if (!particle.ready) {
          if (particle.mesh.isDisposed() || particle.owner?.isDisposed() || now - particle.requestedAt > 2000) { remove(particle); continue; }
          if (!particle.mesh.isReady(true)) continue;
          particle.ready = true; if (!particle.billow) particle.start = Math.max(particle.start, now);
        }
        const t = (now - particle.start) / particle.duration;
        if (t >= 1 || particle.mesh.isDisposed() || particle.owner?.isDisposed()) { remove(particle); continue; }
        if (t < 0) continue;
        const flowDt = Math.max(0, Math.min(0.05, (now - particle.flowTime) / 1000)); particle.flowTime = now;
        const spread = Math.sin(t * Math.PI / 2), size = particle.size * (0.65 + spread * 0.7);
        if (particle.ribbonPositions) {
          const inverse = particle.owner.computeWorldMatrix(true).clone().invert();
          if (particle.emitter) {
            const emitter = particle.emitter;
            const current = emitter.mesh.isDisposed() ? particle.previous.clone() : inOwner(emitter.mesh, emitter.point, inverse);
            const elapsed = now - particle.previousTime;
            if (elapsed > 0) particle.velocity.copyFrom(current.subtract(particle.previous).scale(1000 / elapsed));
            particle.head = current;
            particle.previous.copyFrom(current); particle.previousTime = now;
            if (emitter.mesh.isDisposed() || emitter.mesh.visibility <= 0.001) releaseParticle(particle, now);
          }
          if (particle.release) {
            const seconds = Math.max(0, now - particle.release.time) / 1000;
            const distance = (1 - Math.exp(-8 * seconds)) / 8;
            particle.head = particle.release.position.add(particle.release.velocity.scale(distance));
            particle.head.addInPlaceFromFloats(particle.dx * seconds * 0.25, seconds * 0.025, particle.dz * seconds * 0.25);
          }
          // The broad cloud stays beside the surviving tiles, including when
          // later pulses begin on fragments that have already fallen below them.
          const head = particle.head;
          const tail = new Vector3(particle.x + particle.dx * t * 0.4,
            particle.y + (reducedMotion ? 0.035 : 0.14) * spread, particle.z + particle.dz * t * 0.4);
          const direction = tail.subtract(head), distance = direction.length();
          const length = Math.max(0.02, distance);
          // Release short, world-sized billows once at three points along the
          // advancing front. They keep their birth height and move sideways;
          // their round shape is never stretched by the falling fragment.
          while (particle.billowGate < billowGates.length && t >= billowGates[particle.billowGate]) {
            const gate = particle.billowGate++;
            const started = particle.start + billowGates[gate] * particle.duration;
            const billowRandom = randomSource(Math.floor(particle.phase * 1000000) + gate * 997);
            const duration = reducedMotion ? 220 + billowRandom() * 80 : 500 + billowRandom() * 120;
            if (now - started >= duration) continue;
            const depth = gate === 0 ? Math.min(billowDepths[gate], 0.12 / length) : billowDepths[gate];
            const position = tail.subtract(direction.scale(depth));
            const angle = particle.phase + gate * 1.9;
            const drift = reducedMotion ? 0.12 : 0.35 + billowRandom() * 0.25;
            spawn(particle.owner, 3, particle.mesh.metadata.tileIndex, billowRandom, started, position, null,
              { duration, dx: Math.cos(angle) * drift, dz: Math.sin(angle) * drift, sourceRibbon: particle.mesh.uniqueId });
          }
          const along = distance > 0.001 ? direction.scale(1 / distance) : new Vector3(0, 1, 0);
          const middle = head.add(tail).scale(0.5);
          const camera = scene.activeCamera;
          const eye = camera ? Vector3.TransformCoordinates(camera.globalPosition, inverse) : middle.add(new Vector3(0, 0, -1));
          let across = Vector3.Cross(eye.subtract(middle), along);
          if (across.lengthSquared() < 1e-8) across = Vector3.Cross(new Vector3(1, 0, 0), along);
          across.normalize();
          const normal = Vector3.Cross(across, along).normalize();
          particle.anchor.position.copyFrom(middle);
          particle.mesh.rotationQuaternion = Quaternion.RotationQuaternionFromAxis(across, along, normal);
          const baseWidth = (0.055 + particle.size * 0.18) * 1.7;
          const age = now - particle.start;
          const feedingTime = Math.max(0, Math.min(age, (particle.release?.time ?? now) - particle.start));
          const widths = [], alphas = [], dispersions = [];
          const projection = camera ? particle.mesh.computeWorldMatrix(true).multiply(camera.getTransformationMatrix()) : null;
          if (flowActive) {
            particle.mesh.computeWorldMatrix(true).multiplyToRef(bodyMask.inverse, flowToBoard);
            flowToBoard.invertToRef(flowFromBoard);
          }
          const projected = Vector3.Zero();
          // Reserve the upper half of the texture for a fixed-height cloud.
          // Stretch only the thin connection, not the cap's distance below the
          // board: a fractional cap would descend as the fragments fall farther.
          const capLength = Math.min(reducedMotion ? 0.38 : 0.55, length * 0.55);
          for (let row = 0; row < ribbonRows; row++) {
            const height = row / (ribbonRows - 1);
            // Fresh lower gas remains narrow until the dispersion front reaches
            // it. Use physical depth because the cap occupies compressed rows.
            const birthOffset = feedingTime * (1 - height);
            const rowAge = Math.max(0, age - birthOffset);
            const alongDistance = height < 0.5 ? height * 2 * (length - capLength) : length - (1 - height) * 2 * capLength;
            const depth = 1 - alongDistance / length;
            const dispersion = Math.max(0, Math.min(1, (t - (0.10 + depth * 0.46)) / 0.40));
            const opening = smooth(rowAge / (reducedMotion ? 280 : 650));
            const cap = smooth((height - 0.45) / 0.35);
            const bloom = smooth(dispersion / 0.75);
            const mixing = smooth(rowAge / (reducedMotion ? 180 : 450));
            const width = baseWidth * (0.65 + (1.1 + cap * (reducedMotion ? 1.5 : 4.0)) * opening +
              dispersion * (0.45 + cap * 2.5) + (1 - cap) * ((reducedMotion ? 0.7 : 1.8) * mixing + (reducedMotion ? 2.0 : 4.2) * bloom));
            // Independent eddies carry different sections sideways and in depth.
            // Pin the ends so fresh dust still touches the fragment and the old
            // cloud remains at board height instead of moving as a rigid rope.
            const seconds = rowAge / 1000, phase = particle.phase;
            const envelope = Math.sqrt(Math.max(0, Math.sin(height * Math.PI)));
            const turbulence = Math.max(mixing * 0.75, smooth((dispersion + 0.12) / 0.70)) * envelope * (reducedMotion ? 0.20 : 0.75);
            const eddyX = Math.sin(depth * 9.3 + phase + seconds * 1.8) * 0.55 +
              Math.sin(depth * 23.7 + phase * 1.7 - seconds * 1.1) * 0.30 + Math.sin(depth * 51.1 - phase + seconds * 2.3) * 0.15;
            const eddyZ = Math.sin(depth * 13.1 + phase * 1.3 - seconds * 1.4) * 0.60 +
              Math.sin(depth * 31.7 - phase * 0.7 + seconds * 0.9) * 0.40;
            const bend = (eddyX * 0.7 + Math.sin(phase) * 0.3) * (0.4 + width) * turbulence;
            const depthDrift = eddyZ * width * turbulence * 0.65;
            let meanCurl = 0, meanWarp = 0;
            for (let column = 0; column < ribbonColumns; column++) {
              const across = column / (ribbonColumns - 1);
              flowCurl[column] = Math.sin(height * 22 + across * 9 + particle.dx * 90 + rowAge * 0.001) *
                Math.sin(across * Math.PI * 2) * Math.sin(height * Math.PI) * width * dispersion * 0.1;
              flowWarp[column] = Math.sin(across * Math.PI) * Math.sin(depth * 19 - across * 8 + phase + seconds) * width * turbulence * 0.18;
              meanCurl += flowCurl[column] / ribbonColumns; meanWarp += flowWarp[column] / ribbonColumns;
            }
            let flowX = 0, flowY = 0, flowZ = 0;
            if (flowActive && row > 0 && row < ribbonRows - 1) {
              Vector3.TransformCoordinatesFromFloatsToRef(bend + meanCurl, alongDistance - length * 0.5, depthDrift + meanWarp, flowToBoard, flowPoint);
              advect(flowPoint, width * 0.42, particle.flow, row * 10, flowDt, phase);
              Vector3.TransformNormalToRef(flowShift, flowFromBoard, flowPoint);
              flowX = flowPoint.x; flowY = flowPoint.y; flowZ = flowPoint.z;
            }
            let alphaSum = 0;
            widths.push(width); dispersions.push(dispersion);
            for (let column = 0; column < ribbonColumns; column++) {
              const across = column / (ribbonColumns - 1), edge = Math.abs(across * 2 - 1);
              const noise = (Math.sin(height * 35 + across * 23 + particle.dx * 113) +
                Math.sin(height * 61 - across * 37 + particle.dz * 97)) * 0.25 + 0.5;
              // Erode the fringe first, then open uneven holes in the interior.
              // This is spatial breakup, independent of the overall visibility.
              const threshold = 0.12 + 0.14 * (1 - edge) + noise * 0.14;
              const tearNoise = 0.5 + Math.sin(depth * 31 + across * 17 + phase + seconds * 1.3) * 0.25 +
                Math.sin(depth * 67 - across * 29 - phase * 1.4 - seconds * 0.8) * 0.25;
              const tears = smooth((dispersion - 0.08) / 0.35) * smooth((tearNoise - 0.35) / 0.40);
              const alpha = (1 - smooth((dispersion - threshold) / 0.54)) * (1 - tears * 0.94);
              const id = row * ribbonColumns + column;
              particle.ribbonPositions[id * 3] = bend + (across - 0.5) * width + flowCurl[column] + flowX;
              particle.ribbonPositions[id * 3 + 1] = alongDistance - length * 0.5 + flowY;
              particle.ribbonPositions[id * 3 + 2] = depthDrift + flowZ + flowWarp[column];
              let viewFade = 1;
              if (projection) {
                Vector3.TransformCoordinatesFromFloatsToRef(particle.ribbonPositions[id * 3], particle.ribbonPositions[id * 3 + 1], particle.ribbonPositions[id * 3 + 2], projection, projected);
                // Dust can extend below the play area's viewport. Let it thin
                // before that edge instead of revealing the rectangular crop.
                viewFade = smooth((projected.y + 1) / 0.22);
              }
              particle.ribbonColors[id * 4 + 3] = alpha * viewFade;
              alphaSum += alpha;
            }
            alphas.push(alphaSum / ribbonColumns);
          }
          particle.mesh.updateVerticesData('position', particle.ribbonPositions, true);
          particle.mesh.updateVerticesData('color', particle.ribbonColors);
          Object.assign(particle.mesh.metadata, { dustTrail: true, trailHead: head.asArray(), trailTail: tail.asArray(), trailLength: length,
            trailWidth: widths.at(-1), trailWidths: widths, trailAlphas: alphas, trailDispersions: dispersions });
        } else {
          particle.anchor.position.set(particle.x + particle.dx * spread, particle.y + particle.rise * spread, particle.z + particle.dz * spread);
          const puffSize = particle.billow ? particle.size * (0.65 + spread * 1.15) : size;
          if (particle.stage === 3 && flowActive) {
            particle.owner.computeWorldMatrix(true).multiplyToRef(bodyMask.inverse, flowToBoard);
            flowToBoard.invertToRef(flowFromBoard);
            Vector3.TransformCoordinatesToRef(particle.anchor.position, flowToBoard, flowPoint);
            advect(flowPoint, puffSize * 0.42, particle.flow, 0, flowDt, particle.dx * 17 + particle.dz * 29);
            Vector3.TransformNormalToRef(flowShift, flowFromBoard, flowPoint);
            particle.anchor.position.addInPlace(flowPoint);
          }
          const sideOutlet = particle.stage === 2 && particle.mesh.metadata.dustOutlet === 'side';
          const topOutlet = particle.stage === 2 && particle.mesh.metadata.dustOutlet === 'top';
          particle.mesh.scaling.set(puffSize, puffSize * ((sideOutlet ? 0.85 : topOutlet ? 0.75 : 0.55) + 0.15 * t), 1);
        }
        particle.mesh.visibility = particle.ribbonPositions
          ? smooth((now - particle.start) / 100) * (reducedMotion ? 0.22 : 0.36)
          : (particle.stage === 2 && particle.billow ? smooth((now - particle.start) / 70) * (1 - t) ** 0.7 : Math.sin(Math.PI * t) ** (particle.billow ? 0.7 : 1.4)) * (particle.billow
            ? (particle.stage === 2 ? (reducedMotion ? 0.23 : particle.mesh.metadata.dustOutlet === 'side' ? 0.52 : 0.45) : reducedMotion ? 0.18 : 0.42)
            : reducedMotion ? 0.45 : 0.85);
      }
    },
    clear,
    dispose() {
      if (disposed) return;
      disposed = true; clear(); glow?.removeExcludedMesh(prototype);
      bodyMask.root = null; bodyMask.bodies = []; bodyMask.count = 0;
      prototype.dispose(false, false); material.dispose(false, false); texture.dispose();
      glow?.removeExcludedMesh(sidePrototype); sidePrototype.dispose(false, false); sideMaterial.dispose(false, false);
      glow?.removeExcludedMesh(trailPrototype); trailPrototype.dispose(false, false); trailMaterial.dispose(false, false); trailTexture.dispose();
    },
  };
}
