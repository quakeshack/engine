import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import BrushEnvProbeWorld from '../../source/engine/client/renderer/lighting/BrushEnvProbeWorld.ts';
import { OPEN_COLLISION, createProbeWorldModel } from '../support/probeWorldModel.ts';

void describe('BrushEnvProbeWorld', () => {
  void test('reads the center of a face from the first corner of each of its edges, whichever way the edge is walked', () => {
    const world = new BrushEnvProbeWorld(createProbeWorldModel(''), OPEN_COLLISION);
    const [face] = [...world.iterateLeafFaces(1)];

    assert.deepEqual([...face.center], [50, 50, 0]);
    assert.deepEqual([...face.styles], [3, 255, 255, 255]);
  });
});
