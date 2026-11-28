import test from 'node:test';
import assert from 'node:assert/strict';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { SubMesh } from '@babylonjs/core/Meshes/subMesh.js';
import { MorphTarget } from '@babylonjs/core/Morph/morphTarget.js';
import { MorphTargetManager } from '@babylonjs/core/Morph/morphTargetManager.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { createTerrainDust } from '../src/terrain-dust.js';

for (const reducedMotion of [false, true]) test(`dust bursts share resources, follow their tile and completely expire (${reducedMotion ? 'reduced' : 'normal'})`, () => {
  const engine = new NullEngine(), scene = new Scene(engine);
  // NullEngine has no DOM canvas; only the procedural texture's pixel sink is
  // substituted. Mesh/material/texture ownership uses the real Babylon classes.
  let textureWrites = 0;
  engine.createCanvas = (width, height) => ({ width, height, getContext: () => ({
    createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    putImageData: () => { textureWrites++; },
  }) });
  const excluded = new Set(), glow = { addExcludedMesh: m => excluded.add(m), removeExcludedMesh: m => excluded.delete(m) };
  const makeCrack = (tileIndex, x) => {
    const root = new TransformNode(`tile-${tileIndex}`, scene); root.position.x = x;
    const mesh = new Mesh(`crack-${tileIndex}`, scene); mesh.parent = root;
    mesh.metadata = { tileIndex }; mesh.scaling.set(1.16, 1, 1.16);
    mesh.setVerticesData('position', [-.3, .24, -.2, .3, .24, .2, 0, .16, 0]);
    return mesh;
  };
  try {
    const first = makeCrack(2, 1.16), second = makeCrack(3, 2.32);
    first.material = second.material = scene.defaultMaterial;
    const originalMaterials = [...scene.materials], originalTextures = [...scene.textures];
    const original = Array.from(first.getVerticesData('position'));
    const dust = createTerrainDust(scene, { reducedMotion, glow });
    // NullEngine does not compile GPU effects. Control only readiness while the
    // real resource graph and update/expiry paths run; Chrome verifies the shader.
    let gpuReady = false;
    const baseline = { meshes: scene.meshes.length, nodes: scene.transformNodes.length, geometry: scene.geometries.length, materials: scene.materials.length, textures: scene.textures.length };
    const particles = () => scene.meshes.filter(m => m.metadata?.terrainDust);
    for (let cycle = 0; cycle < 12; cycle++) for (const stage of [1, 2]) {
      const now = (cycle * 3 + stage) * 2000;
      first.parent.rotation.y = 0;
      gpuReady = false;
      dust.emit(first, stage, cycle, now); dust.emit(second, stage, cycle + 1, now);
      particles().forEach(mesh => { mesh.isReady = () => gpuReady; }); dust.update(now + 100);
      assert.ok(particles().every(m => m.visibility === 0), 'an unprepared replacement cannot become visible');
      gpuReady = true; dust.update(now + 150); dust.update(now + 250);
      const active = particles();
      assert.ok(active.length > 0 && active.length < 64, 'two concurrent tiles must have a bounded visible burst');
      assert.ok(active.some(m => m.visibility > 0), 'events must produce visible particles, including reduced motion');
      assert.ok(active.every(m => !m.isPickable && m.metadata.dustStage === stage && excluded.has(m)));
      assert.equal(new Set(active.map(m => m.geometry)).size, 1, 'bursts reuse their plane geometry');
      assert.equal(new Set(active.map(m => m.material)).size, 1, 'bursts reuse their material');
      assert.equal(scene.geometries.length, baseline.geometry); assert.equal(scene.materials.length, baseline.materials); assert.equal(scene.textures.length, baseline.textures);
      const particle = active.find(m => m.metadata.tileIndex === 2);
      assert.ok(particle.isDescendantOf(first.parent));
      particle.computeWorldMatrix(true);
      const localAnchor = Vector3.TransformCoordinates(particle.getAbsolutePosition(), first.parent.computeWorldMatrix(true).clone().invert());
      first.parent.rotation.y = Math.PI / 2;
      const expected = Vector3.TransformCoordinates(localAnchor, first.parent.computeWorldMatrix(true));
      particle.computeWorldMatrix(true);
      assert.ok(Vector3.Distance(expected, particle.getAbsolutePosition()) < 1e-6, 'board rotation must move dust anchors with the owning tile');
      dust.clear(first.parent);
      assert.ok(particles().length > 0 && particles().every(m => m.isDescendantOf(second.parent)), 'clearing one tile cannot remove another tile’s effect');
      dust.update(now + 2000);
      assert.equal(particles().length, 0); assert.equal(scene.meshes.length, baseline.meshes); assert.equal(scene.transformNodes.length, baseline.nodes);
    }
    assert.equal(textureWrites, 1, 'emitting and updating bursts cannot regenerate the procedural texture');
    assert.deepEqual(Array.from(first.getVerticesData('position')), original);
    gpuReady = false; dust.emit(first, 1, 18, 90000);
    particles().forEach(mesh => { mesh.isReady = () => gpuReady; }); dust.update(92500);
    assert.equal(particles().length, 0, 'a shader that never becomes ready cannot leave permanent invisible effects');
    dust.emit(first, 2, 19, 99999); dust.dispose(); dust.dispose(); dust.emit(first, 1, 20, 100000);
    assert.equal(particles().length, 0); assert.equal(excluded.size, 0);
    assert.deepEqual(scene.materials, originalMaterials); assert.deepEqual(scene.textures, originalTextures);
    const roots = [first.parent, second.parent];
    first.dispose(); second.dispose(); roots.forEach(root => root.dispose());
    assert.equal(scene.meshes.length, 0); assert.equal(scene.geometries.length, 0); assert.equal(scene.transformNodes.length, 0);
  } finally { scene.dispose(); engine.dispose(); }
});

test('side bursts cover the stone faces and fragment dust separates, rises and expires independently after release', () => {
  const engine = new NullEngine(), scene = new Scene(engine);
  engine.createCanvas = (width, height) => ({ width, height, getContext: () => ({
    createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData() {},
  }) });
  try {
    const owner = new TransformNode('tile', scene), root = new TransformNode('piece-root', scene);
    root.parent = owner; owner.rotation.y = Math.PI / 2;
    const mesh = new Mesh('stone-surface', scene); mesh.parent = root; mesh.metadata = { tileIndex: 6 };
    mesh.material = scene.defaultMaterial;
    const positions = [], normals = [], indices = [];
    for (const [axis, sign] of [[0, 1], [2, 1], [0, -1], [2, -1]]) {
      const start = positions.length / 3;
      for (const y of [-.45, -.2, .05]) for (const horizontal of [-.4, 0, .4]) {
        positions.push(axis === 0 ? sign * .5 : horizontal, y, axis === 2 ? sign * .5 : horizontal);
        normals.push(axis === 0 ? sign : 0, 0, axis === 2 ? sign : 0);
      }
      for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) {
        const a = start + y * 3 + x; indices.push(a, a + 1, a + 3, a + 1, a + 4, a + 3);
      }
    }
    mesh.setVerticesData('position', positions); mesh.setVerticesData('normal', normals); mesh.setIndices(indices); mesh.releaseSubMeshes();
    new SubMesh(1, 0, positions.length / 3, 0, indices.length, mesh);
    const target = new MorphTarget('supported', 1, scene), manager = new MorphTargetManager(scene);
    const rendered = positions.map((v, i) => i % 3 === 1 ? v + .03 : v);
    const bentNormals = [];
    for (let i = 0; i < normals.length; i += 3) bentNormals.push(...new Vector3(normals[i], .2, normals[i + 2]).normalize().asArray());
    target.setPositions(rendered); target.setNormals(bentNormals); manager.addTarget(target); mesh.morphTargetManager = manager;
    const fragment = { part: 9, mesh }, dust = createTerrainDust(scene);
    const particles = () => scene.meshes.filter(m => m.metadata?.terrainDust);
    dust.emitFragments([fragment], 2, 3, owner, 1000);
    const sides = particles(), directions = new Set();
    assert.ok(sides.length > 0);
    for (const side of sides) {
      const point = side.metadata.emitterLocalPoint;
      assert.equal(side.metadata.dustOrigin, 'side'); assert.equal(side.metadata.emitterPart, 9);
      assert.ok(rendered.some((_, i) => i % 3 === 0 && Math.hypot(rendered[i] - point[0], rendered[i + 1] - point[1], rendered[i + 2] - point[2]) < 1e-8), 'emitters must use actual morphed surface vertices, not a fixed top plane');
      directions.add(Math.abs(point[0]) > Math.abs(point[2]) ? `x${Math.sign(point[0])}` : `z${Math.sign(point[2])}`);
      assert.ok(point[1] < .12);
    }
    assert.deepEqual([...directions].sort(), ['x-1', 'x1', 'z-1', 'z1']);
    dust.clear(owner); assert.equal(particles().length, 0);
    dust.emitFragments([fragment], 3, 7, owner, 2000);
    const surfacePoints = new Map();
    for (const particle of particles()) {
      const emitted = Vector3.FromArray(particle.metadata.emitterLocalPoint);
      let nearest = 0, distance = Infinity;
      for (let i = 0; i < rendered.length; i += 3) {
        const d = Vector3.Distance(emitted, Vector3.FromArray(rendered, i));
        if (d < distance) { nearest = i; distance = d; }
      }
      const clearance = emitted.subtract(Vector3.FromArray(rendered, nearest));
      assert.ok(distance > 1e-5 && distance < .1, 'the tracked point must remain outside and close to the visible stone surface');
      assert.ok(Vector3.Dot(clearance.normalize(), Vector3.FromArray(bentNormals, nearest)) > .999, 'clearance must follow the rendered morph normal rather than the fixed tile direction');
      surfacePoints.set(particle.uniqueId, { point: Vector3.FromArray(rendered, nearest), distance });
    }
    particles().forEach(p => { p.isReady = () => true; }); dust.update(2001);
    root.rotation.y = .7; root.position.y = -.8; root.scaling.setAll(.86); dust.update(2070);
    for (const particle of particles()) {
      const expected = Vector3.TransformCoordinates(Vector3.FromArray(particle.metadata.emitterLocalPoint), mesh.computeWorldMatrix(true));
      particle.computeWorldMatrix(true);
      assert.ok(Vector3.Distance(expected, particle.getAbsolutePosition()) < .007, 'new dust must inherit the actual rotated and lowered emitter pose, allowing its small initial drift');
      const originalSurface = surfacePoints.get(particle.uniqueId), surfaceWorld = Vector3.TransformCoordinates(originalSurface.point, mesh.computeWorldMatrix(true));
      const visibleClearance = particle.getAbsolutePosition().subtract(surfaceWorld);
      assert.ok(Math.abs(visibleClearance.length() - originalSurface.distance * .86) < .008, 'rotation and shrink must preserve the small surface gap rather than erase it');
      assert.ok(Vector3.Dot(visibleClearance.normalize(), expected.subtract(surfaceWorld).normalize()) > .9, 'the surface gap must turn with the fragment');
      assert.equal(particle.metadata.dustOrigin, 'fragment'); assert.equal(particle.metadata.emitterId, mesh.uniqueId);
    }
    const replay = (moveSourceAway, coarseSteps = false) => {
      dust.clear(owner); root.position.setAll(0); root.rotation.setAll(0); root.scaling.setAll(1);
      dust.emitFragments([fragment], 3, 7, owner, 10000);
      particles().forEach(p => { p.isReady = () => true; }); dust.update(10001);
      for (let now = 10020; now <= 10200; now += 20) { root.position.y = -(now - 10000) * .002; dust.update(now); }
      assert.ok(particles().length > 0 && particles().every(p => p.metadata.dustReleased), 'the independence check must start after the short source-follow phase');
      const release = particles().map(p => structuredClone([p.metadata.releaseTime, p.metadata.releasePosition, p.metadata.releaseVelocity]));
      const samples = [];
      for (let now = 10220; now <= 10400; now += 20) {
        root.position.set(moveSourceAway ? 20 : 0, moveSourceAway ? -100 : -(now - 10000) * .002, 0);
        root.rotation.z = moveSourceAway ? 1.3 : 0;
        if (!coarseSteps || now === 10300 || now === 10400) dust.update(now);
        if (now === 10300 || now === 10400) samples.push(particles().map(p => p.parent.position.asArray()));
      }
      assert.deepEqual(particles().map(p => [p.metadata.releaseTime, p.metadata.releasePosition, p.metadata.releaseVelocity]), release, 'release state must be captured once, never replaced by a later emitter pose');
      assert.ok(samples[0].length > 0 && samples[0].length === samples[1].length);
      samples[1].forEach((position, i) => assert.ok(position[1] > samples[0][i][1] + .005, 'light dust must begin rising while the heavy source continues falling'));
      return samples;
    };
    const control = replay(false), moved = replay(true), sparse = replay(true, true);
    assert.deepEqual(moved, control, 'moving or rotating the source after release cannot drag its existing dust');
    assert.deepEqual(sparse, control, 'released motion must remain stable when render updates are skipped');
    dust.update(50000); assert.equal(particles().length, 0);
    assert.deepEqual(Array.from(mesh.getVerticesData('position')), positions);
    assert.deepEqual(Array.from(mesh.getVerticesData('normal')), normals);
    assert.deepEqual(Array.from(target.getPositions()), rendered);
    dust.dispose(); mesh.morphTargetManager = null; manager.dispose(); mesh.dispose(); root.dispose(); owner.dispose();
    assert.equal(scene.meshes.length, 0); assert.equal(scene.geometries.length, 0); assert.equal(scene.transformNodes.length, 0); assert.equal(scene.textures.length, 0);
  } finally { scene.dispose(); engine.dispose(); }
});
