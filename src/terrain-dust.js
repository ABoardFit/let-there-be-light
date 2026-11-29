import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { CreatePlane } from '@babylonjs/core/Meshes/Builders/planeBuilder.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData.js';
import { Vector3, Quaternion } from '@babylonjs/core/Maths/math.vector.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';

const randomSource = seed => () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 4294967296;
};

// One small, irregular opacity texture and one plane geometry serve every burst.
// Positions remain under the crack's tile root, including while the board turns.
export function createTerrainDust(scene, { reducedMotion = false, glow } = {}) {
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
  const trailTexture = new DynamicTexture('terrain-dust-strands', { width: 64, height: 128 }, scene, false);
  const trailContext = trailTexture.getContext(), trailPixels = trailContext.createImageData(64, 128);
  const grain = randomSource(4107);
  const cloudLobes = [[0.28, 0.18, 0.24, 0.13], [0.55, 0.13, 0.26, 0.14], [0.73, 0.29, 0.21, 0.16], [0.39, 0.34, 0.23, 0.16]];
  const smooth = value => { const t = Math.max(0, Math.min(1, value)); return t * t * (3 - 2 * t); };
  for (let y = 0; y < 128; y++) for (let x = 0; x < 64; x++) {
    const t = y / 127, across = x / 63;
    const center = 0.5 + Math.sin(t * 12) * 0.07 + Math.sin(t * 29) * 0.025;
    const width = 0.10 + Math.sin(t * Math.PI) * 0.075;
    const body = Math.exp(-2 * ((across - center) / width) ** 2);
    const fringe = Math.exp(-2 * ((across - center - 0.14 * Math.sin(t * 8)) / (width * 1.8)) ** 2) * 0.3;
    const taper = Math.sin(t * Math.PI) ** 0.9;
    const broken = 0.45 + 0.55 * Math.sin(t * 23 + 1) ** 2;
    let cloud = 0;
    for (const [cx, cy, rx, ry] of cloudLobes) cloud += Math.exp(-2 * (((across - cx) / rx) ** 2 + ((t - cy) / ry) ** 2));
    const upper = 1 - smooth((t - 0.32) / 0.23);
    const edgeFade = smooth(t / 0.045) * smooth(across / 0.08) * smooth((1 - across) / 0.08);
    const core = Math.min(225, cloud * 155) * upper * edgeFade;
    const stem = Math.min(205, (body + fringe) * 185) * taper * broken * (1 - upper * 0.8);
    trailPixels.data.set([255, 255, 255, Math.max(core, stem) * (0.62 + grain() * 0.38)], (y * 64 + x) * 4);
  }
  trailContext.putImageData(trailPixels, 0, 0); trailTexture.hasAlpha = true;
  // Canvas top maps to UV 1: the old upper end of each ribbon.
  trailTexture.update(true);
  const trailMaterial = new StandardMaterial('terrain-dust-trail-material', scene);
  trailMaterial.diffuseTexture = trailTexture; trailMaterial.useAlphaFromDiffuseTexture = true;
  trailMaterial.disableLighting = true; trailMaterial.emissiveColor.copyFrom(material.emissiveColor);
  trailMaterial.diffuseColor.set(0, 0, 0); trailMaterial.specularColor.set(0, 0, 0);
  trailMaterial.transparencyMode = StandardMaterial.MATERIAL_ALPHABLEND; trailMaterial.allowShaderHotSwapping = false;
  const trailPrototype = new Mesh('terrain-dust-trail-prototype', scene), ribbonRows = 8;
  const ribbonData = new VertexData(), rp = [], rn = [], ru = [], rc = [], ri = [];
  for (let row = 0; row < ribbonRows; row++) {
    const t = row / (ribbonRows - 1);
    for (const side of [-1, 1]) { rp.push(side * 0.05, t - 0.5, 0); rn.push(0, 0, -1); ru.push((side + 1) / 2, t); rc.push(1, 1, 1, 1); }
    if (row) { const a = (row - 1) * 2; ri.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  }
  Object.assign(ribbonData, { positions: rp, normals: rn, uvs: ru, colors: rc, indices: ri }); ribbonData.applyToMesh(trailPrototype, true);
  trailPrototype.hasVertexAlpha = true; trailPrototype.material = trailMaterial;
  trailPrototype.isPickable = false; trailPrototype.visibility = 0.5;
  trailPrototype.setEnabled(false); glow?.addExcludedMesh(trailPrototype);
  const particles = new Set(); let disposed = false;
  const remove = particle => {
    particles.delete(particle); glow?.removeExcludedMesh(particle.mesh);
    particle.mesh.dispose(false, false);
    particle.anchor.dispose();
  };
  const clear = parent => {
    for (const particle of particles) if (!parent || particle.owner === parent) remove(particle);
  };
  const spawn = (owner, stage, tileIndex, random, now, position, emitter = null) => {
    const anchor = new TransformNode(`terrain-dust-anchor-${stage}`, scene); anchor.parent = owner;
    const mesh = (stage === 3 && emitter ? trailPrototype : prototype).clone(`terrain-dust-${stage}`, anchor, true);
    mesh.setEnabled(true); mesh.visibility = 0; mesh.isPickable = false;
    mesh.metadata = { terrainDust: true, dustStage: stage, tileIndex,
      dustOrigin: emitter ? (stage === 2 ? 'side' : 'fragment') : 'crack', emitterPart: emitter?.part,
      emitterId: emitter?.mesh.uniqueId, emitterLocalPoint: emitter?.point.asArray() };
    glow?.addExcludedMesh(mesh);
    const size = (stage === 2 ? 0.20 : stage === 3 ? 0.16 : 0.18) + random() * 0.12;
    anchor.position.copyFrom(position);
    if (stage === 3 && emitter) { mesh.makeGeometryUnique(); mesh.scaling.setAll(1); }
    else mesh.scaling.set(size * 0.65, size * 0.65 * 0.55, 1);
    mesh.computeWorldMatrix(true);
    particles.add({ mesh, anchor, owner, ready: mesh.isReady(true), requestedAt: now,
      x: position.x, y: position.y, z: position.z, size, stage, start: now + random() * (stage === 3 && reducedMotion ? 15 : 65),
      duration: stage === 3 && emitter ? (reducedMotion ? 1000 + random() * 250 : 3000 + random() * 800) : reducedMotion ? 300 : 430 + random() * 180,
      dx: (random() - 0.5) * 0.10, dz: (random() - 0.5) * 0.10,
      rise: reducedMotion ? 0.035 : 0.07 + random() * 0.08,
      emitter: stage === 3 ? emitter : null, previous: position.clone(), previousTime: now, velocity: Vector3.Zero(),
      ribbonPositions: stage === 3 && emitter ? new Float32Array(rp) : null,
      ribbonColors: stage === 3 && emitter ? new Float32Array(rc) : null,
    });
  };
  const releaseParticle = (particle, now) => {
    if (!particle.ribbonPositions || particle.release) return;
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
  return {
    async warm() {
      for (const mesh of [prototype, trailPrototype]) {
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
      for (let i = 0; i < count; i++) {
        const vertex = Math.floor(random() * (positions.length / 3)) * 3;
        const position = new Vector3(positions[vertex] * crack.scaling.x + crack.position.x,
          positions[vertex + 1] * crack.scaling.y + crack.position.y + 0.025,
          positions[vertex + 2] * crack.scaling.z + crack.position.z);
        spawn(crack.parent, stage, crack.metadata.tileIndex, random, now, position);

      }
    },
    emitFragments(fragments, stage, seed, owner, now = performance.now()) {
      if (disposed || owner.isDisposed()) return;
      const random = randomSource(seed + stage * 997), inverse = owner.computeWorldMatrix(true).clone().invert();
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
          candidates.push({ mesh, part: fragment.part, index, point, position });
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
          position.x += position.x / radius * 0.018; position.z += position.z / radius * 0.018;
        }
        spawn(owner, stage, emitter.mesh.metadata.tileIndex, random, now, position, emitter);
      }
    },
    release(owner, now = performance.now()) {
      for (const particle of particles) if (!owner || particle.owner === owner) releaseParticle(particle, now);
    },
    update(now) {
      for (const particle of particles) {
        if (!particle.ready) {
          if (particle.mesh.isDisposed() || particle.owner?.isDisposed() || now - particle.requestedAt > 2000) { remove(particle); continue; }
          if (!particle.mesh.isReady(true)) continue;
          particle.ready = true; particle.start = Math.max(particle.start, now);
        }
        const t = (now - particle.start) / particle.duration;
        if (t >= 1 || particle.mesh.isDisposed() || particle.owner?.isDisposed()) { remove(particle); continue; }
        if (t < 0) continue;
        const spread = Math.sin(t * Math.PI / 2), size = particle.size * (0.65 + spread * 0.7);
        if (particle.ribbonPositions) {
          const inverse = particle.owner.computeWorldMatrix(true).clone().invert();
          if (particle.emitter) {
            const emitter = particle.emitter;
            const current = emitter.mesh.isDisposed() ? particle.previous.clone() : inOwner(emitter.mesh, emitter.point, inverse);
            const elapsed = now - particle.previousTime;
            if (elapsed > 0) particle.velocity.copyFrom(current.subtract(particle.previous).scale(1000 / elapsed));
            const fromBirth = current.subtract(new Vector3(particle.x, particle.y, particle.z));
            const travel = fromBirth.length(), maximumTravel = reducedMotion ? 0.45 : 0.95;
            particle.head = travel > maximumTravel ? new Vector3(particle.x, particle.y, particle.z).add(fromBirth.scale(maximumTravel / travel)) : current;
            particle.previous.copyFrom(current); particle.previousTime = now;
            if (emitter.mesh.isDisposed() || now - particle.start >= (reducedMotion ? 40 : 280) || travel >= maximumTravel) releaseParticle(particle, now);
          }
          if (particle.release) {
            const seconds = Math.max(0, now - particle.release.time) / 1000;
            const distance = (1 - Math.exp(-8 * seconds)) / 8;
            particle.head = particle.release.position.add(particle.release.velocity.scale(distance));
            particle.head.addInPlaceFromFloats(particle.dx * seconds * 0.25, seconds * 0.025, particle.dz * seconds * 0.25);
          }
          // Older gas stays near its birth point; only the fresh lower end is
          // drawn out by falling stone. Never drag the upper cloud down to a cap.
          const head = particle.head;
          const tail = new Vector3(particle.x + particle.dx * t * 0.4,
            particle.y + (reducedMotion ? 0.025 : 0.065) * spread, particle.z + particle.dz * t * 0.4);
          const direction = tail.subtract(head), distance = direction.length();
          const length = Math.max(0.02, distance);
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
          const opening = Math.sqrt(Math.min(1, (now - particle.start) / (reducedMotion ? 240 : 500)));
          const widths = [], alphas = [];
          for (let row = 0; row < ribbonRows; row++) {
            const height = row / (ribbonRows - 1);
            const width = baseWidth * (0.55 + t * 0.5 + (reducedMotion ? 2.2 : 5.0) * height * height * opening) * (1 + t * 0.60);
            const alpha = 1 - 0.96 * smooth((t - 0.45) / 0.50) * height * height;
            // Small irregular lateral drift avoids a symmetrical solid cone.
            const bend = Math.sin(height * 8 + particle.dx * 80) * width * 0.12 * height;
            widths.push(width); alphas.push(alpha);
            for (let side = 0; side < 2; side++) {
              const id = row * 2 + side;
              particle.ribbonPositions[id * 3] = bend + (side ? 1 : -1) * width * 0.5;
              particle.ribbonPositions[id * 3 + 1] = (height - 0.5) * length;
              particle.ribbonColors[id * 4 + 3] = alpha;
            }
          }
          particle.mesh.updateVerticesData('position', particle.ribbonPositions, true);
          particle.mesh.updateVerticesData('color', particle.ribbonColors);
          Object.assign(particle.mesh.metadata, { dustTrail: true, trailHead: head.asArray(), trailTail: tail.asArray(), trailLength: length,
            trailWidth: widths.at(-1), trailWidths: widths, trailAlphas: alphas });
        } else {
          particle.anchor.position.set(particle.x + particle.dx * spread, particle.y + particle.rise * spread, particle.z + particle.dz * spread);
          particle.mesh.scaling.set(size, size * (0.55 + 0.15 * t), 1);
        }
        particle.mesh.visibility = particle.ribbonPositions
          ? smooth((now - particle.start) / 100) * (1 - t) ** 1.15 * (reducedMotion ? 0.45 : 0.85)
          : Math.sin(Math.PI * t) ** 1.4 * (reducedMotion ? 0.45 : 0.85);
      }
    },
    clear,
    dispose() {
      if (disposed) return;
      disposed = true; clear(); glow?.removeExcludedMesh(prototype);
      prototype.dispose(false, false); material.dispose(false, false); texture.dispose();
      glow?.removeExcludedMesh(trailPrototype); trailPrototype.dispose(false, false); trailMaterial.dispose(false, false); trailTexture.dispose();
    },
  };
}
