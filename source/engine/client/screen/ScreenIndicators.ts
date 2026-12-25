import Vector from '../../../shared/Vector.ts';
import Cvar from '../../common/Cvar.ts';
import { clientConnectionState } from '../../common/Def.ts';
import Host from '../../common/Host.ts';
import { clientRuntimeState, clientStaticState } from '../ClientState.ts';
import Draw from '../Draw.ts';
import Camera from '../renderer/scene/Camera.ts';
import VID from '../VID.ts';
import VoiceChat from '../voice/VoiceChat.ts';

/** A rectangle of a picture: left, top, width and height. */
type Rectangle = readonly [number, number, number, number];

/** The microphone: its head, the bracket around it, the stem and the foot. Quake's data has no such picture. */
const MICROPHONE: readonly Rectangle[] = [
  [4, 0, 4, 9],
  [1, 6, 2, 4],
  [9, 6, 2, 4],
  [2, 10, 8, 2],
  [5, 12, 2, 2],
  [3, 14, 6, 2],
];

const MICROPHONE_HEIGHT = 16;

/**
 * The small pictures at the edge of the screen that are the engine's to show: the turtle for a low frame rate, the net for
 * a connection that is stalling, and the microphone while the player's voice is sent. (The pause sign is the game's.)
 */
export default class ScreenIndicators {
  /** `showturtle`: show the turtle while the frame rate is low. */
  static showturtle: Cvar = null!;

  static net: ReturnType<typeof Draw.LoadPicFromWad> = null!;
  static turtle: ReturnType<typeof Draw.LoadPicFromWad> = null!;

  static readonly #microphoneColor = new Vector(1.0, 0.2, 0.15);
  static readonly #outlineColor = new Vector();

  /** How many frames in a row were slow, the turtle shows after three. */
  static #slowFrames = 0;

  /**
   * Creates the variables and loads the pictures.
   */
  static Init(): void {
    ScreenIndicators.showturtle = new Cvar('showturtle', '0');
    ScreenIndicators.net = Draw.LoadPicFromWad('NET');
    ScreenIndicators.turtle = Draw.LoadPicFromWad('TURTLE');
  }

  /**
   * Draws the net and the turtle, whichever apply.
   */
  static Draw(): void {
    ScreenIndicators.DrawNet();
    ScreenIndicators.DrawTurtle();
  }

  /**
   * Draws the microphone while the server is sent what it hears. It is the engine's to show, so that no game can leave it
   * out, and is not part of {@link ScreenIndicators.Draw} because it goes over everything else.
   */
  static DrawMicrophone(): void {
    if (!VoiceChat.isSending) {
      return;
    }

    const scale = Math.max(1, Math.floor(VID.height / 300));
    const left = 6 * scale;
    const top = Math.floor((VID.height - MICROPHONE_HEIGHT * scale) / 2);

    // the outline of all parts first, or that of one would cover its neighbor
    for (const [x, y, width, height] of MICROPHONE) {
      Draw.Fill(left + (x - 1) * scale, top + (y - 1) * scale, (width + 2) * scale, (height + 2) * scale, ScreenIndicators.#outlineColor);
    }

    for (const [x, y, width, height] of MICROPHONE) {
      Draw.Fill(left + x * scale, top + y * scale, width * scale, height * scale, ScreenIndicators.#microphoneColor);
    }
  }

  /** Draws the low-frame-rate turtle indicator. */
  static DrawTurtle(): void {
    if (ScreenIndicators.showturtle.value === 0) {
      return;
    }
    if (Host.frametime < 0.1) {
      ScreenIndicators.#slowFrames = 0;
      return;
    }
    if (++ScreenIndicators.#slowFrames >= 3) {
      Draw.Pic(Camera.refdef.vrect.x, Camera.refdef.vrect.y, ScreenIndicators.turtle);
    }
  }

  /** Draws the network-lag indicator when packets are delayed. */
  static DrawNet(): void {
    // `last_received_message` defaults to 0 and is only ever set once a message actually arrives
    // (ClientConnection.ts) -- without this guard, `Host.realtime - 0` grows past the threshold
    // within the first fraction of a second after boot and the indicator shows permanently while
    // fully disconnected, misreporting "bad connection" when there's no connection at all.
    if (clientStaticState.state !== clientConnectionState.connected) {
      return;
    }

    if ((Host.realtime - clientRuntimeState.last_received_message >= 0.3) && !clientStaticState.demoplayback) {
      Draw.Pic(Camera.refdef.vrect.x, Camera.refdef.vrect.y, ScreenIndicators.net);
    }
  }
}
