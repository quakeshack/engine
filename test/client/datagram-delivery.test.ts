import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import * as Protocol from '../../source/engine/network/Protocol.ts';
import { clientRuntimeState } from '../../source/engine/client/ClientState.ts';
import { withLossyChannel } from '../support/lossyChannel.ts';

/**
 * The server's datagrams and the client's acknowledgements, from the real writer to the real parser and back. The pieces
 * on their own are in `datagram-acks`, `client-datagrams` and `datagram-log`.
 */
void describe('datagrams over a connection that loses and reorders', () => {
  void test('a datagram carries the entity to the client, behind its number', () => {
    withLossyChannel((channel) => {
      channel.serverEntity.origin.setTo(50, 0, 0);
      channel.deliver(channel.send());

      assert.equal(channel.clientEntity.classname, 'test');
      assert.equal(channel.clientEntity.msg_origins[0][0], 50);
      assert.equal(clientRuntimeState.gameAPI!.clientdata!.health, 100);
    });
  });

  void test('the server knows which datagrams arrived', () => {
    withLossyChannel((channel) => {
      channel.send(4);
      channel.deliver(0, 2, 3);

      assert.equal(channel.deliverAcks(channel.writeAcks()), true);
      assert.equal(channel.client.loss, 25);
    });
  });

  void test('a datagram another one overtook counts as lost', () => {
    withLossyChannel((channel) => {
      channel.send(4);
      channel.deliver(0, 2, 1, 3);
      channel.deliverAcks(channel.writeAcks());

      assert.equal(channel.client.loss, 25);
    });
  });

  void test('a lost acknowledgement costs nothing, and one that comes late changes nothing', () => {
    withLossyChannel((channel) => {
      channel.deliver(channel.send());
      const late = channel.writeAcks();
      channel.deliver(channel.send());
      channel.writeAcks(); // lost
      channel.deliver(channel.send());
      channel.deliverAcks(channel.writeAcks());
      channel.deliverAcks(late);

      assert.equal(channel.client.loss, 0);
    });
  });

  void test('a page that took many datagrams in one frame loses none of them', () => {
    withLossyChannel((channel) => {
      const first = channel.send(Protocol.update_backup);

      channel.deliver(...Array.from({ length: Protocol.update_backup }, (_unused, index) => first + index));
      channel.deliverAcks(channel.writeAcks());

      assert.equal(channel.client.loss, 0);
      channel.send(); // nothing is still open that this one would push out
      assert.equal(channel.client.loss, 0);
    });
  });

  void test('the ping is the time from sending to the acknowledgement, also while the server time stands still', () => {
    withLossyChannel((channel) => {
      channel.deliver(channel.send());
      channel.realtime += 0.08; // the server time stays: the game is paused
      channel.deliverAcks(channel.writeAcks());

      assert.equal(channel.client.ping, 80);
    });
  });

  void test('a level change on the server drops what is under way without calling it lost', () => {
    withLossyChannel((channel) => {
      channel.deliver(channel.send());
      channel.send(3);
      channel.client.netconnection!.SendMessage = (): number => 1;
      channel.client.changelevel('e1m2');
      channel.deliverAcks(channel.writeAcks());
      channel.send(Protocol.update_backup);

      assert.equal(channel.client.loss, 0);
    });
  });
});
