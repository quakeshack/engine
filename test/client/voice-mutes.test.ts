import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';

import { ScoreSlot } from '../../source/engine/client/ClientState.ts';
import VoiceMutes from '../../source/engine/client/voice/VoiceMutes.ts';

void describe('VoiceMutes', () => {
  let scores: ScoreSlot[];
  let mutes: VoiceMutes;

  beforeEach(() => {
    scores = ['host', 'loud', ''].map((name, index) => Object.assign(new ScoreSlot(index), { name }));
    mutes = new VoiceMutes();
    mutes.update(scores);
    mutes.set(scores[1], true);
  });

  /**
   * Loads another map, during which nobody can tell who is there.
   * @param name Who is in the muted player's slot afterwards.
   */
  function changeMap(name: string): void {
    mutes.update(null);
    scores[1].name = name;
    mutes.update(scores);
  }

  void test('keeps a player muted who takes another name', () => {
    scores[1].name = 'innocent';
    mutes.update(scores);
    // and over a map change after that
    changeMap('innocent');

    assert.equal(mutes.has(1), true);
  });

  void test('forgets a player who leaves, so that the next one in the slot is heard', () => {
    scores[1].name = '';
    mutes.update(scores);
    scores[1].name = 'newcomer';
    mutes.update(scores);

    assert.equal(mutes.has(1), false);
  });

  void test('forgets a player whose slot somebody else has after a map change', () => {
    changeMap('newcomer');

    assert.equal(mutes.has(1), false);
  });

  void test('keeps a player muted who loads the new map more slowly, and has no name until then', () => {
    changeMap('client #1');
    assert.equal(mutes.has(1), true);

    scores[1].name = 'loud';
    mutes.update(scores);
    assert.equal(mutes.has(1), true);
  });

  void test('forgets a player when it was somebody else who loaded the map more slowly', () => {
    changeMap('client #1');
    scores[1].name = 'newcomer';
    mutes.update(scores);

    assert.equal(mutes.has(1), false);
  });

  void test('does not mute an empty slot, and with it whoever joins next', () => {
    mutes.set(scores[2], true);

    assert.equal(mutes.has(2), false);
  });
});
