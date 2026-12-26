import { clientConnectionState } from '../common/Def.ts';
import { CharacterCode } from '../../shared/CharacterCodes.ts';
import * as Protocol from '../network/Protocol.ts';
import { HostError } from '../common/Errors.ts';
import Con from '../common/Console.ts';
import { clientRuntimeState, clientStaticState } from './ClientState.ts';
import CL from './CL.ts';
import Host from '../common/Host.ts';
import { com, net } from './PageServices.ts';

/**
 * Returns a readable error message for demo playback failures.
 * @returns Readable error message.
 */
function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default class ClientDemos {
  demoname: string | null = null;
  demonum = 0;
  demoplayback = false;
  demorecording = false;
  demos: string[] = [];

  demofile: ArrayBuffer | null = null;
  demoofs = 0;
  demosize = 0;
  timedemo = false;
  td_starttime = 0;
  td_startframe = 0;
  td_lastframe = -1;
  forcetrack = -1;

  /** Host.realtime when gameplay (signon 4) first began. */
  demoBaseRealtime: number | null = null;

  /** Server time (clientMessages.mtime[0]) at demoBaseRealtime. */
  demoBaseServertime = 0;

  #getDemoFile(): ArrayBuffer {
    if (this.demofile === null) {
      throw new HostError('demo file is not open');
    }

    return this.demofile;
  }

  writeDemoMessage(): void {
    const currentFile = this.#getDemoFile();
    const len = this.demoofs + 16 + net.message.cursize;

    if (currentFile.byteLength < len) {
      const src = new Uint8Array(currentFile, 0, this.demoofs);
      let newSize = currentFile.byteLength;

      while (newSize < len) {
        newSize += 16384;
      }

      this.demofile = new ArrayBuffer(newSize);
      new Uint8Array(this.demofile).set(src);
    }

    const demoFile = this.#getDemoFile();
    const view = new DataView(demoFile, this.demoofs, 16);
    view.setInt32(0, net.message.cursize, true);
    view.setFloat32(4, clientRuntimeState.viewangles[0], true);
    view.setFloat32(8, clientRuntimeState.viewangles[1], true);
    view.setFloat32(12, clientRuntimeState.viewangles[2], true);
    new Uint8Array(demoFile).set(new Uint8Array(net.message.data, 0, net.message.cursize), this.demoofs + 16);

    this.demoofs = len;
  }

  getMessage(): 0 | 1 {
    console.assert(this.demoplayback, 'must be in playback mode to get message');

    if (clientStaticState.signon === 4) {
      if (this.timedemo) {
        if (Host.framecount === this.td_lastframe) {
          return 0;
        }
        this.td_lastframe = Host.framecount;
        if (Host.framecount === (this.td_startframe + 1)) {
          this.td_starttime = Host.realtime;
        }
      } else {
        // keep track of time when the first frame with time kicks in
        // we need to make sure we stick to the timeline
        if (this.demoBaseRealtime === null) {
          this.demoBaseRealtime = Host.realtime;
          this.demoBaseServertime = clientRuntimeState.clientMessages.mtime[0];
        }

        const elapsed = Host.realtime - this.demoBaseRealtime;
        const demoTime = this.demoBaseServertime + elapsed;

        if (demoTime <= clientRuntimeState.clientMessages.mtime[0]) {
          return 0;
        }
      }
    }

    if ((this.demoofs + 16) >= this.demosize) {
      this.#finishPlayback();
      return 0;
    }

    const demoFile = this.#getDemoFile();
    const view = new DataView(demoFile);
    net.message.cursize = view.getUint32(this.demoofs, true);

    if (net.message.cursize > 8000) {
      throw new HostError('Demo message > MAX_MSGLEN');
    }

    clientRuntimeState.viewangles.setTo(
      view.getFloat32(this.demoofs + 4, true),
      view.getFloat32(this.demoofs + 8, true),
      view.getFloat32(this.demoofs + 12, true),
    );

    this.demoofs += 16;

    if ((this.demoofs + net.message.cursize) > this.demosize) {
      this.#finishPlayback();
      return 0;
    }

    const src = new Uint8Array(demoFile, this.demoofs, net.message.cursize);
    const dest = new Uint8Array(net.message.data, 0, net.message.cursize);

    for (let index = 0; index < net.message.cursize; index++) {
      dest[index] = src[index];
    }

    this.demoofs += net.message.cursize;

    return 1;
  }

  async startPlayback(demoname: string, timedemo = false): Promise<void> {
    console.assert(clientStaticState.state === clientConnectionState.disconnected, 'must be disconnected to start playback');
    console.assert(!this.demoplayback, 'must not be in playback mode');

    const name = com.DefaultExtension(demoname, '.dem');
    Con.Print(`Playing demo from ${name}.\n`);

    this.demofile = await com.LoadFile(name);
    if (this.demofile === null) {
      Con.PrintError(`ERROR: couldn't open ${demoname}\n`);
      this.demonum = -1;
      return;
    }

    const demoFileBytes = new Uint8Array(this.demofile);
    this.demosize = demoFileBytes.length;
    this.demoplayback = true;
    // eslint-disable-next-line require-atomic-updates
    clientStaticState.state = clientConnectionState.connected;
    // A demo loop does not disconnect between two demos. The signon of the last one would tie the clock of this one to
    // the last one's time, and it would play as fast as it can to catch up.
    // eslint-disable-next-line require-atomic-updates
    clientStaticState.signon = 0;
    this.forcetrack = 0;

    let index: number;
    let neg = false;

    for (index = 0; index < demoFileBytes.length; index++) {
      const character = demoFileBytes[index] as CharacterCode;

      if (character === CharacterCode.LINE_FEED) {
        break;
      }

      if (character === CharacterCode.MINUS) {
        neg = true;
      } else {
        this.forcetrack = this.forcetrack * 10 + character - CharacterCode.DIGIT_ZERO;
      }
    }

    if (neg) {
      this.forcetrack = -this.forcetrack;
    }

    this.demoofs = index + 1;

    this.demoBaseRealtime = null;
    this.demoBaseServertime = 0;

    if (timedemo) {
      this.timedemo = true;
      this.td_startframe = Host.framecount;
      this.td_lastframe = -1;
    }
  }

  stopPlayback(): void {
    if (!this.demoplayback) {
      return;
    }

    this.demoplayback = false;
    this.demofile = null;
    this.demoBaseRealtime = null;
    this.demoBaseServertime = 0;
    clientStaticState.state = clientConnectionState.disconnected;

    if (this.timedemo) {
      this.#finishTimeDemo();
    }
  }

  startRecording(demoname: string, forcetrack = -1): void {
    console.assert(clientStaticState.state === clientConnectionState.connected, 'must be connected to start recording a demo');

    if (forcetrack !== -1) {
      Con.Print(`Forcing track ${forcetrack} for demo recording.\n`);
    }

    this.forcetrack = forcetrack;

    this.demoname = com.DefaultExtension(demoname, '.dem');

    Con.PrintSuccess(`recording to ${this.demoname}.\n`);

    this.demofile = new ArrayBuffer(16384);

    const trackString = `${this.forcetrack.toString()}\n`;
    const dest = new Uint8Array(this.demofile, 0, trackString.length);

    for (let index = 0; index < trackString.length; index++) {
      dest[index] = trackString.charCodeAt(index);
    }

    this.demoofs = trackString.length;
    this.demorecording = true;
  }

  async stopRecording(): Promise<boolean> {
    if (!this.demorecording) {
      Con.Print('Not recording a demo.\n');
      return false;
    }

    net.message.clear();
    net.message.writeByte(Protocol.svc.disconnect);
    net.message.writeString('ClientDemos.stopRecording: stopping demo recording');

    this.writeDemoMessage();

    const demoname = this.demoname;
    const demoFile = this.demofile;
    if (demoname === null || demoFile === null) {
      throw new HostError('demo recording state is incomplete');
    }

    if (!await com.WriteFile(demoname, new Uint8Array(demoFile), this.demoofs)) {
      Con.PrintError(`ERROR: couldn't write demo file ${demoname}!`);
      return false;
    }

    this.demofile = null;
    this.demorecording = false;

    Con.PrintSuccess('Completed demo\n');

    return true;
  }

  startDemos(demos: string[]): void {
    this.demos.length = 0;
    this.demos.push(...demos);

    if (this.demonum !== -1 && !this.demoplayback) {
      this.demonum = 0;
      this.playNext();
    } else {
      this.demonum = -1;
    }
  }

  playNext(): void {
    if (this.demonum === -1) {
      return;
    }

    if (this.demonum >= this.demos.length) {
      if (this.demos.length === 0) {
        Con.Print('No demos listed with startdemos\n');
        this.demonum = -1;
        return;
      }

      this.demonum = 0;
    }

    this.stopPlayback();
    this.startPlayback(this.demos[this.demonum++]).catch((error: unknown) => {
      Con.PrintError(`Failed to start playback: ${getErrorMessage(error)}\n`);
    });
  }

  /**
   * Ends a demo whose file ran out before its disconnect message, as that message would have: a demo loop goes on with
   * the next demo, otherwise the client disconnects, which shuts the client game down and brings the menu back.
   */
  #finishPlayback(): void {
    if (this.demonum !== -1) {
      this.playNext();
      return;
    }

    CL.Disconnect();
  }

  #finishTimeDemo(): void {
    this.timedemo = false;

    const frames = Host.framecount - this.td_startframe - 1;
    const time = Math.max(1, Host.realtime - this.td_starttime);

    Con.Print(`${frames} frames ${time.toFixed(1)} seconds ${(frames / time).toFixed(1)} fps\n`);
  }
}
