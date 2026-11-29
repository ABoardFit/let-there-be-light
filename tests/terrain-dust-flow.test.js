import test from 'node:test';
import assert from 'node:assert/strict';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { createTerrainDust } from '../src/terrain-dust.js';

const wall = [[[.65, -.8, -.6], [1.8, .24, .6]]];
const corner = [...wall, [[-.6, -.8, .65], [.6, .24, 1.8]]];
const distance = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));
const key = p => `${p.id}:${p.row ?? 'billow'}`;
const inside = (p, [min, max]) => p.every((v, i) => v > min[i] + 1e-4 && v < max[i] - 1e-4);

// Real emitter, morph-free stone, and real rendered ribbon vertices. Only the
// canvas pixel sink and GPU readiness are substituted for NullEngine.
function simulate({ obstacles = [], rotation = 0, translated = false, removeAt = Infinity, reducedMotion = false } = {}) {
  const engine = new NullEngine(), scene = new Scene(engine);
  engine.createCanvas = (width, height) => ({ width, height, getContext: () => ({
    createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData() {},
  }) });
  try {
    const board = new TransformNode('board', scene); board.rotation.y = rotation;
    if (translated) board.position.set(4, 2, -3);
    const owner = new TransformNode('tile', scene); owner.parent = board;
    const source = CreateBox('falling-stone', { size: 1 }, scene); source.parent = owner;
    source.metadata = { tileIndex: 0 }; source.material = scene.defaultMaterial; source.subMeshes[0].materialIndex = 1;
    const dust = createTerrainDust(scene, { reducedMotion });
    const bodies = obstacles.map(([min, max]) => ({ minimum: Vector3.FromArray(min), maximum: Vector3.FromArray(max) }));
    dust.setOccluders(board, bodies); dust.emitFragments([{ part: 0, mesh: source }], 3, 42, owner, 0);
    const identities = new Map(), frames = [];
    for (let now = 0; now <= 1900; now += 20) {
      source.position.y = -3.2 * now / 1000; bodies.forEach(body => { body.enabled = now < removeAt; });
      scene.meshes.filter(m => m.metadata?.terrainDust).forEach(m => { m.isReady = () => true; });
      dust.update(now); const inverse = board.computeWorldMatrix(true).clone().invert(), samples = new Map();
      for (const mesh of scene.meshes.filter(m => m.metadata?.terrainDust)) {
        if (!identities.has(mesh)) identities.set(mesh, identities.size);
        const id = identities.get(mesh), world = mesh.computeWorldMatrix(true);
        if (mesh.metadata.dustBillow) {
          const sample = { id, kind: 'billow', point: Vector3.TransformCoordinates(mesh.getAbsolutePosition(), inverse).asArray(), alpha: mesh.visibility };
          samples.set(key(sample), sample); continue;
        }
        const positions = mesh.getVerticesData('position'), uv = mesh.getVerticesData('uv'), colors = mesh.getVerticesData('color'), rows = new Map();
        for (let i = 0; i < positions.length / 3; i++) {
          const row = uv[i * 2 + 1]; if (!rows.has(row)) rows.set(row, []);
          rows.get(row).push({ point: Vector3.TransformCoordinates(Vector3.TransformCoordinates(Vector3.FromArray(positions, i * 3), world), inverse), alpha: colors[i * 4 + 3] });
        }
        for (const [row, vertices] of rows) {
          const sample = { id, kind: 'ribbon', row, point: vertices.reduce((sum, v) => sum.addInPlace(v.point), Vector3.Zero()).scale(1 / vertices.length).asArray(),
            alpha: vertices.reduce((sum, v) => sum + v.alpha, 0) / vertices.length * mesh.visibility };
          samples.set(key(sample), sample);
        }
      }
      frames.push({ now, samples });
    }
    dust.update(5000); assert.equal(scene.meshes.filter(m => m.metadata?.terrainDust).length, 0);
    dust.dispose(); source.dispose(); owner.dispose(); board.dispose();
    assert.equal(scene.meshes.length, 0); assert.equal(scene.transformNodes.length, 0); assert.equal(scene.textures.length, 0);
    return frames;
  } finally { scene.dispose(); engine.dispose(); }
}

test('falling dust follows continuous paths up and around occupied walls and corners', () => {
  const free = simulate();
  for (const obstacles of [wall, corner]) {
    const blocked = simulate({ obstacles }), motion = { billow: { moved: 0, raised: 0, slipped: 0 }, ribbon: { moved: 0, raised: 0, slipped: 0 } };
    for (let i = 0; i < blocked.length; i++) for (const [id, sample] of blocked[i].samples) {
      const baseline = free[i].samples.get(id); if (!baseline) continue;
      if (sample.alpha > .02) {
        assert.ok(!obstacles.some(body => inside(sample.point, body)), `visible ${sample.kind} center entered solid at ${blocked[i].now}ms: ${sample.point}`);
        const previous = blocked[i - 1]?.samples.get(id);
        if (previous?.alpha > .02) assert.ok(distance(sample.point, previous.point) < .10, 'contact must redirect a continuous path without a positional jump');
      }
      if (distance(sample.point, baseline.point) > .02) motion[sample.kind].moved++;
      if (sample.point[1] - baseline.point[1] > .03) motion[sample.kind].raised++;
      if (Math.abs(sample.point[2] - baseline.point[2]) > .03) motion[sample.kind].slipped++;
    }
    for (const [kind, counts] of Object.entries(motion)) assert.ok(counts.moved > 20 && counts.raised > 20 && counts.slipped > 20,
      `real ${kind} geometry must rise and slide around the obstacle, not merely disappear through shader clipping: ${JSON.stringify(counts)}`);
  }
});

test('dust advection is covariant with board transforms and releases continuously when a neighbor disappears', () => {
  const base = simulate({ obstacles: wall }), removed = simulate({ obstacles: wall, removeAt: 900 });
  for (const rotation of [Math.PI / 2, Math.PI]) {
    const rotated = simulate({ obstacles: wall, rotation, translated: true });
    for (let i = 0; i < base.length; i++) for (const [id, sample] of base[i].samples) {
      const actual = rotated[i].samples.get(id); if (actual) assert.ok(distance(sample.point, actual.point) < 2e-5, 'the same flow must be preserved in board coordinates after rotation/translation');
    }
  }
  for (let i = 1; i < removed.length; i++) for (const [id, sample] of removed[i].samples) {
    const previous = removed[i - 1].samples.get(id);
    if (sample.alpha > .02 && previous?.alpha > .02) assert.ok(distance(sample.point, previous.point) < .10, 'removing contact cannot snap gas back to its old unimpeded path');
  }
  const highBody = simulate({ obstacles: [[[-2, 2, -2], [2, 3, 2]]] }), free = simulate();
  for (let i = 0; i < free.length; i++) for (const [id, sample] of free[i].samples) {
    const actual = highBody[i].samples.get(id); if (actual) assert.ok(distance(sample.point, actual.point) < 2e-5, 'gas wholly below a body must remain free instead of being attracted upward');
  }
});

test('reduced-motion dust keeps its shortened lifetime while redirecting at a nearby wall', () => {
  const obstacles = [[[.58, -.8, -.6], [1.8, .24, .6]]];
  const free = simulate({ reducedMotion: true }), blocked = simulate({ obstacles, reducedMotion: true }); let changed = 0;
  for (let i = 0; i < blocked.length; i++) for (const [id, sample] of blocked[i].samples) {
    const baseline = free[i].samples.get(id);
    if (baseline && distance(sample.point, baseline.point) > .01) changed++;
    if (sample.alpha > .02) {
      assert.ok(!obstacles.some(body => inside(sample.point, body)), 'reduced-motion paths cannot enter the solid either');
      const previous = blocked[i - 1]?.samples.get(id);
      if (previous?.alpha > .02) assert.ok(distance(sample.point, previous.point) < .10);
    }
  }
  assert.ok(changed > 20, 'reduced-motion dust must still respond spatially to a wall');
  assert.equal(blocked.at(-1).samples.size, 0, 'wall contact cannot extend the reduced-motion lifetime');
});
