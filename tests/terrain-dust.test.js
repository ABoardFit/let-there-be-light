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
    const startupTextureWrites = textureWrites;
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
      const births = new Map(particles().map(mesh => [mesh.uniqueId, { position: mesh.parent.position.clone(), width: mesh.scaling.x }]));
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
      if (stage === 2) for (const mesh of active) {
        const birth = births.get(mesh.uniqueId), position = mesh.parent.position;
        assert.ok(mesh.metadata.dustBillow && mesh.metadata.dustOrigin === 'crack' && !mesh.metadata.dustTrail);
        assert.ok(mesh.scaling.x > .4 && mesh.scaling.x > birth.width * 1.3, 'partial-fracture dust must open into broad puffs');
        assert.ok(Math.hypot(position.x, position.z) > Math.hypot(birth.position.x, birth.position.z) + .05,
          'partial-fracture puffs must spread away from the tile center, including reduced motion');
      }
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
    assert.equal(textureWrites, startupTextureWrites, 'emitting and updating bursts cannot regenerate the shared procedural textures');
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

test('the dissolving front travels from the upper cloud down the stem, widening each section while it fades', () => {
  const engine = new NullEngine(), scene = new Scene(engine);
  engine.createCanvas = (width, height) => ({ width, height, getContext: () => ({
    createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData() {},
  }) });
  try {
    const owner = new TransformNode('tile', scene), source = new Mesh('falling-source', scene);
    source.parent = owner; source.material = scene.defaultMaterial; source.metadata = { tileIndex: 4 };
    source.setVerticesData('position', [-.3, -.45, .5, .3, -.45, .5, -.3, .05, .5, .3, .05, .5]);
    source.setVerticesData('normal', [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]);
    source.setIndices([0, 1, 2, 1, 3, 2]); source.releaseSubMeshes(); new SubMesh(1, 0, 4, 0, 6, source);
    const dust = createTerrainDust(scene), effects = () => scene.meshes.filter(m => m.metadata?.terrainDust);
    const particles = () => effects().filter(m => !m.metadata.dustBillow), billowsSeen = new Map();
    dust.emitFragments([{ mesh: source, part: 0 }], 3, 91, owner, 1000);
    particles().forEach(p => { p.isReady = () => true; });
    const histories = new Map(particles().map(p => [p.uniqueId, { upper: [], middle: [], lower: [] }]));
    const sharedPuff = scene.getMeshByName('terrain-dust-prototype');
    const initialResources = { textures: scene.textures.length, materials: scene.materials.length, geometries: scene.geometries.length };
    for (let now = 1020; now <= 4200; now += 40) {
      if (now <= 2200) source.position.y = -6 * ((now - 1000) / 1200) ** 2;
      if (now === 2200) { dust.release(owner, now); source.dispose(); }
      effects().forEach(p => { p.isReady = () => true; }); dust.update(now);
      assert.ok(effects().length <= histories.size * 4, 'one ribbon may produce at most three short-lived billows');
      assert.equal(scene.textures.length, initialResources.textures); assert.equal(scene.materials.length, initialResources.materials);
      assert.ok(scene.geometries.length <= initialResources.geometries, 'world-sized billows must reuse the existing puff geometry');
      for (const puff of effects().filter(p => p.metadata.dustBillow)) {
        assert.equal(puff.geometry, sharedPuff.geometry); assert.equal(puff.material, sharedPuff.material); assert.equal(puff.isPickable, false);
        const position = puff.parent.position.clone();
        if (!billowsSeen.has(puff.uniqueId)) billowsSeen.set(puff.uniqueId, { source: puff.metadata.sourceRibbon, birth: position, latest: position });
        else billowsSeen.get(puff.uniqueId).latest = position;
      }
      if (now >= 3620) assert.equal(effects().length, 0, 'short world-sized billows must not extend the faster dust lifetime');
      for (const particle of particles()) {
        const positions = particle.getVerticesData('position'), colors = particle.getVerticesData('color'), uv = particle.getVerticesData('uv');
        const levels = [...new Set(Array.from(uv).filter((_, i) => i % 2 === 1))].sort((a, b) => a - b);
        for (const [label, target] of [['upper', .9], ['middle', .25], ['lower', 0]]) {
          const level = levels.reduce((best, v) => Math.abs(v - target) < Math.abs(best - target) ? v : best), ids = [];
          for (let i = 0; i < uv.length / 2; i++) if (uv[i * 2 + 1] === level) ids.push(i);
          const width = Vector3.Distance(Vector3.FromArray(positions, ids[0] * 3), Vector3.FromArray(positions, ids.at(-1) * 3));
          const alpha = ids.reduce((sum, i) => sum + colors[i * 4 + 3], 0) / ids.length;
          const center = ids.reduce((sum, i) => sum.addInPlace(Vector3.FromArray(positions, i * 3)), Vector3.Zero()).scale(1 / ids.length);
          histories.get(particle.uniqueId)[label].push({ now, alpha, width, lateral: Math.hypot(center.x, center.z) });
        }
      }
    }
    assert.equal(billowsSeen.size, histories.size * 3, 'each ribbon must emit its three billows once, without repeating gates each frame');
    for (const ribbon of histories.keys()) assert.equal([...billowsSeen.values()].filter(p => p.source === ribbon).length, 3);
    for (const puff of billowsSeen.values()) {
      assert.ok(Math.hypot(puff.latest.x - puff.birth.x, puff.latest.z - puff.birth.z) > .05, 'billows must visibly disperse sideways');
      assert.ok(puff.latest.y >= puff.birth.y && puff.latest.y - puff.birth.y < .15, 'released billows must hover near their birth height instead of falling with the source');
    }
    for (const history of histories.values()) {
      const crossing = label => history[label].find(frame => frame.alpha < .25);
      const upper = crossing('upper'), middle = crossing('middle'), lower = crossing('lower');
      assert.ok(upper && middle && lower, 'all sections must visibly dissolve before the whole particle is removed');
      assert.ok(upper.now + 80 < middle.now && middle.now + 80 < lower.now,
        'the opacity front must reach the upper cloud, then the middle stem, then the lower residue at distinct times');
      for (const label of ['upper', 'middle', 'lower']) {
        const first = history[label].find(frame => frame.alpha < .8), last = crossing(label);
        // The cap has already opened; the fresh stem needs a larger, clearly
        // visible expansion when the dissolving front finally reaches it.
        const minimumGrowth = label === 'upper' ? 1.05 : 1.2;
        assert.ok(first && last && last.width > first.width * minimumGrowth,
          `${label} section must keep spreading while its density dissolves rather than fade at a fixed width`);
      }
      const middleBefore = history.middle.filter(frame => frame.now < 1500 && frame.alpha > .95);
      const middleDissolving = history.middle.filter(frame => frame.alpha < .8 && frame.alpha > .15);
      const earlyBend = Math.max(0, ...middleBefore.map(frame => frame.lateral));
      const lateBend = Math.max(0, ...middleDissolving.map(frame => frame.lateral));
      assert.ok(lateBend > .04 && lateBend > earlyBend * 1.5,
        'the actual stem centerline must bend and spread laterally as it dissolves, not remain a straight widening strip');
      assert.ok(history.lower.at(-1).now - 1000 < 2600,
        'the faster dust effect must finish within 2.6 seconds of each emission');
    }
    assert.equal(particles().length, 0); dust.dispose(); owner.dispose();
    assert.equal(scene.meshes.length, 0); assert.equal(scene.geometries.length, 0); assert.equal(scene.textures.length, 0);
  } finally { scene.dispose(); engine.dispose(); }
});

test('falling stone stays connected until fading out, then its dust disperses from the edges and survives source disposal', () => {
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
      for (const y of [-.45, -.2, .24]) for (const horizontal of [-.5, 0, .5]) {
        positions.push(axis === 0 ? sign * .5 : horizontal, y, axis === 2 ? sign * .5 : horizontal);
        normals.push(axis === 0 ? sign : 0, 0, axis === 2 ? sign : 0);
      }
      for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) {
        const a = start + y * 3 + x; indices.push(a, a + 1, a + 3, a + 1, a + 4, a + 3);
      }
    }
    const outerVertexCount = positions.length / 3, outerIndexCount = indices.length, cutSurfaces = [];
    // Cross-shaped internal cuts are material 2, distinct from the four outer
    // material-1 walls. Dust must reach these exposed fracture branches too.
    for (const [axis, sign] of [[0, 1], [2, 1], [0, -1], [2, -1]]) {
      const start = positions.length / 3, indexStart = indices.length;
      for (const y of [-.45, -.2, .17]) for (const horizontal of [-.5, -.25, 0, .25, .5]) {
        positions.push(axis === 0 ? 0 : horizontal, y, axis === 2 ? 0 : horizontal);
        normals.push(axis === 0 ? sign : 0, 0, axis === 2 ? sign : 0);
      }
      for (let y = 0; y < 2; y++) for (let x = 0; x < 4; x++) {
        const a = start + y * 5 + x; indices.push(a, a + 1, a + 5, a + 1, a + 6, a + 5);
      }
      cutSurfaces.push({ id: axis === 0 ? 0 : 1, indexStart, indexCount: indices.length - indexStart });
    }
    const sealedStart = positions.length / 3, sealedIndexStart = indices.length;
    positions.push(-.5, -.55, -.5, .5, -.55, -.5, -.5, -.55, .5, .5, -.55, .5);
    normals.push(0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0);
    indices.push(sealedStart, sealedStart + 1, sealedStart + 2, sealedStart + 1, sealedStart + 3, sealedStart + 2);
    cutSurfaces.push({ id: 99, indexStart: sealedIndexStart, indexCount: 6 });
    mesh.metadata.cutSurfaces = cutSurfaces;
    mesh.setVerticesData('position', positions); mesh.setVerticesData('normal', normals); mesh.setIndices(indices); mesh.releaseSubMeshes();
    new SubMesh(1, 0, outerVertexCount, 0, outerIndexCount, mesh);
    new SubMesh(2, outerVertexCount, positions.length / 3 - outerVertexCount, outerIndexCount, indices.length - outerIndexCount, mesh);
    const target = new MorphTarget('supported', 1, scene), manager = new MorphTargetManager(scene);
    const rendered = positions.map((v, i) => i % 3 === 1 && v > -.3 ? v + .03 : v);
    const bentNormals = [];
    for (let i = 0; i < normals.length; i += 3) bentNormals.push(...new Vector3(normals[i], .2, normals[i + 2]).normalize().asArray());
    target.setPositions(rendered); target.setNormals(bentNormals); manager.addTarget(target); mesh.morphTargetManager = manager;
    const fragment = { part: 9, mesh }, dust = createTerrainDust(scene);
    const particles = () => scene.meshes.filter(m => m.metadata?.terrainDust && (m.metadata.dustStage !== 3 || !m.metadata.dustBillow));
    dust.emitFragments([fragment], 2, 3, owner, 1000);
    const partial = particles(), sides = partial.filter(p => p.metadata.dustOutlet === 'side'), branches = new Set(), cutIds = new Set();
    assert.ok(sides.length > 0);
    for (const side of sides) {
      const point = side.metadata.emitterLocalPoint;
      assert.equal(side.metadata.dustOrigin, 'side'); assert.equal(side.metadata.emitterPart, 9);
      const vertex = side.metadata.emitterVertexIndex;
      assert.equal(side.metadata.sourceMaterialIndex, 2, 'partial-fracture side dust must come from exposed cuts, not intact outer walls');
      assert.ok(vertex >= outerVertexCount && indices.slice(outerIndexCount).includes(vertex));
      const surfaceRange = cutSurfaces.find(cut => side.metadata.sourceTriangle * 3 >= cut.indexStart && side.metadata.sourceTriangle * 3 < cut.indexStart + cut.indexCount);
      assert.ok(surfaceRange); assert.equal(side.metadata.cutId, surfaceRange.id); cutIds.add(side.metadata.cutId);
      assert.ok(Vector3.Distance(Vector3.FromArray(point), Vector3.FromArray(rendered, vertex * 3)) < 1e-8,
        'emitters must use actual morphed cut vertices, not invented seam positions');
      const normal = Vector3.FromArray(bentNormals, vertex * 3), declared = Vector3.FromArray(side.metadata.emitterLocalNormal);
      assert.ok(Vector3.Dot(normal, declared) > .999, 'cut clearance must use the actual morphed face normal');
      const surface = Vector3.TransformCoordinates(Vector3.TransformCoordinates(Vector3.FromArray(point), mesh.computeWorldMatrix(true)), owner.computeWorldMatrix(true).clone().invert());
      const clearance = side.parent.position.subtract(surface), vent = Vector3.FromArray(side.metadata.emitterVentDirection);
      assert.ok(clearance.length() >= .04 && clearance.length() < .20 && Vector3.Dot(clearance, normal) > .015,
        'dust must retain a small clearance from the real cut face');
      assert.ok(Math.abs(Vector3.Dot(vent, normal)) < .25 && Vector3.Dot(clearance, vent) > .05,
        'the visible plume must escape along the cut toward its mouth, not push through the intact neighboring clod');
      const radial = new Vector3(surface.x, 0, surface.z).normalize();
      assert.ok(Vector3.Dot(vent, radial) > .4 && Math.hypot(surface.x, surface.z) > .3,
        'side outlet samples must reach the perimeter end of the actual cut');
      branches.add(`${Math.round(point[0] * 5)},${Math.round(point[2] * 5)}`);
    }
    assert.ok(branches.size >= 3, 'cut emissions must cover several spatial fracture branches rather than one cluster');
    assert.equal(cutIds.size, 2, 'the two independent cut surfaces must both emit dust');
    assert.ok(!cutIds.has(99), 'an entirely sealed base cut must not emit merely because it reaches the perimeter');
    assert.ok(sides.some(side => {
      const vertex = side.metadata.emitterVertexIndex;
      return Vector3.DistanceSquared(Vector3.FromArray(rendered, vertex * 3), Vector3.FromArray(positions, vertex * 3)) < 1e-7;
    }), 'the fixed lower lip of an opened cut must still be able to vent dust');
    const sideBirths = new Map(sides.map(side => [side.uniqueId, { position: side.parent.position.clone(), width: side.scaling.x }]));
    partial.forEach(side => { side.isReady = () => true; }); dust.update(1001); dust.update(1300);
    for (const side of sides) {
      const birth = sideBirths.get(side.uniqueId), position = side.parent.position;
      assert.ok(side.metadata.dustBillow && side.metadata.dustOrigin === 'side' && !side.metadata.dustTrail);
      assert.ok(side.scaling.x > .4 && side.scaling.x > birth.width * 1.3, 'every side must release a broad expanding puff');
      assert.ok(Math.hypot(position.x - birth.position.x, position.z - birth.position.z) > .08,
        'side puffs must move away from the fractured face rather than stay stuck to it');
    }
    dust.clear(owner); assert.equal(particles().length, 0);
    // Contacting neighbors suppress only covered side outlets. Actual upper
    // cut rims keep a fixed budget and remain close to their moving mouths.
    const covered = [-.8, .4], topCounts = [];
    for (const sideOcclusion of [null, [covered, covered, covered, covered], [covered, covered, null, covered]]) {
      dust.emitFragments([fragment], 2, 31, owner, 1400, { topCount: 4, sideOcclusion });
      const tops = particles().filter(p => p.metadata.dustOutlet === 'top'), lateral = particles().filter(p => p.metadata.dustOutlet === 'side');
      topCounts.push(tops.length); assert.equal(tops.length, 4, 'blocked sides cannot redirect their budget into extra top dust');
      if (sideOcclusion?.every(Boolean)) assert.equal(lateral.length, 0, 'all contacting faces must suppress side dust');
      if (sideOcclusion && !sideOcclusion.every(Boolean)) assert.ok(lateral.length > 0 && lateral.every(p => p.metadata.dustOutletEdge === 2));
      const topRegions = new Set();
      for (const puff of tops) {
        const vertex = puff.metadata.emitterVertexIndex, point = Vector3.FromArray(puff.metadata.emitterLocalPoint);
        assert.equal(puff.metadata.sourceMaterialIndex, 2); assert.ok(vertex >= outerVertexCount);
        assert.ok(Vector3.Distance(point, Vector3.FromArray(rendered, vertex * 3)) < 1e-8 && positions[vertex * 3 + 1] === .17,
          'top dust must originate on the actual deformed upper cut rim');
        assert.ok(puff.parent.position.y > point.y + .05 && puff.parent.position.y < point.y + .12,
          'top dust must rise directly from the current rim instead of starting detached above the whole fragment');
        topRegions.add(`${Math.round(point.x * 5)},${Math.round(point.z * 5)}`);
      }
      assert.ok(topRegions.size >= 3 && tops.some(p => Math.hypot(...[p.metadata.emitterLocalPoint[0], p.metadata.emitterLocalPoint[2]]) < .2),
        'top emissions must include the central seam and several spatial branches');
      dust.clear(owner);
    }
    assert.equal(new Set(topCounts).size, 1);
    const loweredRims = rendered.map((value, i) => i % 3 === 1 && positions[i] >= .16 ? value - .14 : value);
    target.setPositions(loweredRims);
    dust.emitFragments([fragment], 2, 32, owner, 1450, { count: 0, topCount: 4, sideOcclusion: [covered, covered, covered, covered] });
    assert.equal(particles().length, 4, 'a dipped upper rim must retain its top emission budget');
    for (const puff of particles()) {
      const index = puff.metadata.emitterVertexIndex, point = Vector3.FromArray(puff.metadata.emitterLocalPoint);
      assert.equal(positions[index * 3 + 1], .17); assert.ok(point.y < .1);
      assert.ok(Vector3.Distance(point, Vector3.FromArray(loweredRims, index * 3)) < 1e-8,
        'top emitters must track lowered real lips instead of only the highest fragment');
      assert.ok(puff.parent.position.y > point.y + .05 && puff.parent.position.y < point.y + .12);
    }
    dust.clear(owner); target.setPositions(rendered);
    dust.emitFragments([fragment], 3, 7, owner, 1500, { sideOcclusion: [covered, covered, covered, covered] });
    assert.equal(particles().length, 0, 'fall dust cannot fall back to a source still hidden against neighbors');
    root.position.y = -1.3;
    dust.emitFragments([fragment], 3, 7, owner, 1550, { sideOcclusion: [covered, covered, covered, covered] });
    assert.ok(particles().length > 0, 'falling fragments may emit once they are below the neighboring ground');
    dust.clear(owner); root.position.y = 0;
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
      const birth = Vector3.TransformCoordinates(Vector3.TransformCoordinates(emitted, mesh.computeWorldMatrix(true)), owner.computeWorldMatrix(true).clone().invert());
      surfacePoints.set(particle.uniqueId, { point: Vector3.FromArray(rendered, nearest), distance, birth });
    }
    particles().forEach(p => { p.isReady = () => true; }); dust.update(2001);
    root.rotation.y = .2; root.position.y = -.3; root.scaling.setAll(.86); dust.update(2070);
    const renderedTrail = particle => {
      const positions = particle.getVerticesData('position'), uv = particle.getVerticesData('uv'), colors = particle.getVerticesData('color'), world = particle.computeWorldMatrix(true);
      const rows = new Map();
      for (let i = 0; i < positions.length / 3; i++) {
        const key = uv[i * 2 + 1]; if (!rows.has(key)) rows.set(key, []);
        rows.get(key).push({ point: Vector3.TransformCoordinates(Vector3.FromArray(positions, i * 3), world), alpha: colors[i * 4 + 3] });
      }
      const ordered = [...rows.entries()].sort((a, b) => a[0] - b[0]).map(([, vertices]) => ({
        center: vertices.reduce((sum, v) => sum.addInPlace(v.point), Vector3.Zero()).scale(1 / vertices.length),
        width: Vector3.Distance(vertices[0].point, vertices.at(-1).point), alpha: vertices.reduce((sum, v) => sum + v.alpha, 0) / vertices.length,
        columnAlphas: vertices.map(v => v.alpha),
      }));
      return { head: ordered[0].center, tail: ordered.at(-1).center, length: Vector3.Distance(ordered[0].center, ordered.at(-1).center),
        headWidth: ordered[0].width, width: ordered.at(-1).width, headAlpha: ordered[0].alpha, tailAlpha: ordered.at(-1).alpha, rows: ordered };
    };
    const earlyTrails = new Map();
    for (const particle of particles()) {
      const expected = Vector3.TransformCoordinates(Vector3.FromArray(particle.metadata.emitterLocalPoint), mesh.computeWorldMatrix(true));
      const trail = renderedTrail(particle);
      earlyTrails.set(particle.uniqueId, trail);
      assert.ok(Vector3.Distance(expected, trail.head) < 1e-5, 'the end of the actual rendered trail must meet the rotated, lowered emitter');
      const originalSurface = surfacePoints.get(particle.uniqueId), surfaceWorld = Vector3.TransformCoordinates(originalSurface.point, mesh.computeWorldMatrix(true));
      const visibleClearance = trail.head.subtract(surfaceWorld);
      assert.ok(Math.abs(visibleClearance.length() - originalSurface.distance * .86) < .008, 'rotation and shrink must preserve the small surface gap rather than erase it');
      assert.ok(Vector3.Dot(visibleClearance.normalize(), expected.subtract(surfaceWorld).normalize()) > .9, 'the surface gap must turn with the fragment');
      assert.equal(particle.metadata.dustOrigin, 'fragment'); assert.equal(particle.metadata.emitterId, mesh.uniqueId);
      assert.ok(trail.tail.y > trail.head.y + .1, 'fresh dust initially follows the falling surface below the older cloud');
    }
    root.position.y = -2; dust.update(2200);
    assert.ok(particles().every(p => !p.metadata.dustReleased), 'the trail must stay connected while its falling fragment is visible');
    for (const particle of particles()) {
      const expected = Vector3.TransformCoordinates(Vector3.FromArray(particle.metadata.emitterLocalPoint), mesh.computeWorldMatrix(true));
      assert.ok(Vector3.Distance(renderedTrail(particle).head, expected) < 1e-5, 'travel beyond the old cap must not disconnect the lower trail');
    }
    for (const particle of particles()) {
      const before = renderedTrail(particle), inverse = owner.computeWorldMatrix(true).clone().invert();
      const localHead = Vector3.TransformCoordinates(before.head, inverse), localTail = Vector3.TransformCoordinates(before.tail, inverse);
      owner.rotation.y += .4;
      const world = owner.computeWorldMatrix(true), after = renderedTrail(particle);
      assert.ok(Vector3.Distance(after.head, Vector3.TransformCoordinates(localHead, world)) < 1e-5);
      assert.ok(Vector3.Distance(after.tail, Vector3.TransformCoordinates(localTail, world)) < 1e-5, 'both ends of the 3D trail must turn with the board');
      const oldGas = Vector3.TransformCoordinates(after.tail, world.clone().invert()), birth = surfacePoints.get(particle.uniqueId).birth;
      assert.ok(Math.hypot(oldGas.x - birth.x, oldGas.z - birth.z) < .2 && oldGas.y > .24 && oldGas.y < .8,
        'the old cloud must stay over its original tile near the neighboring ground height');
      assert.ok(after.width > after.headWidth && after.width > earlyTrails.get(particle.uniqueId).width, 'older gas must begin broadening before fresh dust');
      assert.ok(after.tailAlpha <= after.headAlpha, 'upper old gas must never be more opaque than fresh dust');
      assert.ok(after.rows.every(row => Number.isFinite(row.width) && row.width > 0 && row.alpha >= 0 && row.alpha <= 1));
    }
    // A later pulse starts far below the board. Its main cloud must still open
    // beside the neighboring tiles, rather than anchoring a second cap below.
    root.position.y = -3;
    dust.emitFragments([fragment], 3, 23, owner, 2300);
    particles().forEach(p => { p.isReady = () => true; }); dust.update(2370);
    // Keep a late, partially transparent fragment connected rather than making
    // its dust stop near the tile after a short fixed following interval.
    mesh.visibility = .15; root.position.y = -5; dust.update(2500);
    assert.ok(particles().every(p => !p.metadata.dustReleased));
    const cloudHeights = new Map();
    for (const particle of particles()) {
      const trail = renderedTrail(particle);
      const expected = Vector3.TransformCoordinates(Vector3.FromArray(particle.metadata.emitterLocalPoint), mesh.computeWorldMatrix(true));
      assert.ok(Vector3.Distance(trail.head, expected) < 1e-5, 'late dust must still meet the fading fragment');
      assert.ok(trail.length > 4, 'the old upper cloud and falling lower end must form one long trail');
      assert.ok(trail.width > trail.headWidth * 1.5, 'the developed upper cloud must be visibly broader than the fresh lower stem');
      const widest = Math.max(...trail.rows.map(row => row.width));
      const broadRows = trail.rows.slice(1, -1).filter(row => row.width > widest * .7 && row.alpha > .05);
      assert.ok(broadRows.length >= 3, 'the board-height cloud must have visible area rather than a single anchored tip');
      const cloudHeight = broadRows.reduce((sum, row) => sum + row.center.y, 0) / broadRows.length;
      cloudHeights.set(particle.uniqueId, cloudHeight);
      assert.ok(cloudHeight > .05 && cloudHeight < .7 && broadRows.every(row => row.center.y > -.35 && row.center.y < .8),
        'broad upper cloud rows must remain near the neighboring block height even for a late pulse and a long fall');
    }
    root.position.y = -9; dust.update(2550);
    for (const particle of particles()) {
      const trail = renderedTrail(particle), widest = Math.max(...trail.rows.map(row => row.width));
      const broadRows = trail.rows.slice(1, -1).filter(row => row.width > widest * .7 && row.alpha > .05);
      const cloudHeight = broadRows.reduce((sum, row) => sum + row.center.y, 0) / broadRows.length;
      assert.ok(Math.abs(cloudHeight - cloudHeights.get(particle.uniqueId)) < .1,
        'extending the falling stem must not pull the broad cloud down from grass height');
    }
    assert.deepEqual(Array.from(mesh.getVerticesData('position')), positions);
    assert.deepEqual(Array.from(mesh.getVerticesData('normal')), normals);
    assert.deepEqual(Array.from(target.getPositions()), rendered);
    // Natural completion captures the final emitter transform before destroying
    // the source, even when it moved after the last dust update.
    root.position.y = -5.4;
    const finalHeads = new Map(particles().map(p => [p.uniqueId,
      Vector3.TransformCoordinates(Vector3.FromArray(p.metadata.emitterLocalPoint), mesh.computeWorldMatrix(true))]));
    dust.release(owner, 2600); mesh.morphTargetManager = null; manager.dispose(); mesh.dispose(); root.dispose();
    const forbiddenRead = () => { throw new Error('disposed emitter was accessed'); };
    mesh.computeWorldMatrix = forbiddenRead; mesh.getVerticesData = forbiddenRead;
    dust.update(2600);
    const released = new Map(particles().map(p => [p.uniqueId, renderedTrail(p)]));
    assert.ok(particles().every(p => p.metadata.dustReleased));
    for (const particle of particles()) {
      assert.ok(Vector3.Distance(renderedTrail(particle).head, finalHeads.get(particle.uniqueId)) < 1e-5,
        'residual dust must start where the block actually disappeared');
    }
    dust.update(3300);
    assert.ok(particles().some(p => p.visibility > .02), 'the cloud must survive source disposal and fade over seconds');
    for (const particle of particles()) {
      const trail = renderedTrail(particle), previous = released.get(particle.uniqueId);
      assert.ok(Vector3.Distance(trail.head, previous.head) < .2, 'released lower dust must linger near the vanished block rather than keep falling');
      assert.ok(trail.headWidth > previous.headWidth, 'the lower stem must broaden after release as the dispersal travels downward');
      assert.ok(trail.tailAlpha < trail.headAlpha, 'older upper gas must disperse before fresh lower dust');
      assert.ok(trail.rows.every(row => row.columnAlphas.length > 2), 'the rendered surface must have enough horizontal samples to dissolve edges independently');
      const changedProfiles = trail.rows.filter((row, i) => {
        const earlier = previous.rows[i].columnAlphas, current = row.columnAlphas;
        const beforeMax = Math.max(...earlier), afterMax = Math.max(...current);
        return beforeMax > .01 && afterMax > .01 && current.some((a, j) => Math.abs(a / afterMax - earlier[j] / beforeMax) > .05);
      });
      assert.ok(changedProfiles.length > 0, 'edge/patch density must change spatially, not just multiply every vertex by one fade value');
      assert.ok(trail.rows.every(row => Number.isFinite(row.width) && row.width > 0 && row.columnAlphas.every(a => a >= 0 && a <= 1)));
    }
    dust.update(5500); assert.equal(particles().length, 0);
    dust.dispose(); owner.dispose();
    assert.equal(scene.meshes.length, 0); assert.equal(scene.geometries.length, 0); assert.equal(scene.transformNodes.length, 0); assert.equal(scene.textures.length, 0);
  } finally { scene.dispose(); engine.dispose(); }
});
