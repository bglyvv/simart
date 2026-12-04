/**
 * Live lesson connections (WebRTC), teacher as the hub.
 *
 * Every student opens one connection, to the teacher's browser only, with an
 * audio channel both ways and a data channel for the board. The teacher's
 * browser:
 *  - sends each student its own audio mix: the teacher's mic plus every other
 *    student (never the student's own voice back), built with Web Audio;
 *  - plays every student's voice locally;
 *  - sends board updates to every student, and relays strokes from a student
 *    who has the pen to the others.
 * Students send their mic only while the teacher allows it (the track is
 * swapped in and out without renegotiating).
 *
 * Setup is one offer (from the student) and one answer, each sent after ICE
 * gathering (no trickle), through the lesson server's signal mailbox.
 */
import type { IceServer } from './lessonService';
import type { BoardMessage } from './whiteboard';

const GATHER_TIMEOUT_MS = 3000;

function gathered(pc: RTCPeerConnection): Promise<void> {
  return new Promise((resolve) => {
    if (pc.iceGatheringState === 'complete') return resolve();
    const timer = setTimeout(resolve, GATHER_TIMEOUT_MS);
    pc.addEventListener('icegatheringstatechange', () => {
      if (pc.iceGatheringState === 'complete') {
        clearTimeout(timer);
        resolve();
      }
    });
  });
}

/** Chrome only feeds a remote WebRTC stream into Web Audio while it is also
 *  attached to a media element, so keep a muted one per stream. */
function keepFlowing(stream: MediaStream): HTMLAudioElement {
  const el = new Audio();
  el.muted = true;
  el.srcObject = stream;
  el.play().catch(() => {});
  return el;
}

type PeerStatus = 'connecting' | 'connected' | 'failed';

interface Peer {
  pc: RTCPeerConnection;
  dc: RTCDataChannel | null;
  out: MediaStreamAudioDestinationNode;
  input: MediaStreamAudioSourceNode | null;
  keepAlive: HTMLAudioElement | null;
  status: PeerStatus;
}

export interface TeacherHubEvents {
  /** A student's board channel opened (send them the whole board). */
  onChannelOpen: (childId: string) => void;
  /** A board message from a student (check they hold the pen). */
  onMessage: (childId: string, msg: BoardMessage) => void;
  onStatus: (childId: string, status: PeerStatus) => void;
}

export class TeacherHub {
  private ctx: AudioContext;
  private micGain: GainNode;
  private mic: MediaStream | null = null;
  private peers = new Map<string, Peer>();
  private ice: IceServer[];
  private events: TeacherHubEvents;
  micError = '';

  constructor(ice: IceServer[], events: TeacherHubEvents) {
    this.ice = ice;
    this.events = events;
    this.ctx = new AudioContext();
    this.micGain = this.ctx.createGain();
  }

  /** Turns the mic on (asks for permission). The lesson works without it. */
  async startMic(): Promise<boolean> {
    try {
      this.mic = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      this.ctx.createMediaStreamSource(this.mic).connect(this.micGain);
      this.micError = '';
      return true;
    } catch {
      this.micError = 'Mikrofona icazə verilmədi. Brauzerin ünvan sətrindən icazə verib səhifəni yeniləyin.';
      return false;
    }
  }

  get audioSuspended(): boolean {
    return this.ctx.state === 'suspended';
  }

  resumeAudio(): Promise<void> {
    return this.ctx.resume();
  }

  setMuted(muted: boolean) {
    this.micGain.gain.value = muted ? 0 : 1;
  }

  /** Answers a student's offer (replacing any earlier connection of theirs). */
  async answer(childId: string, sdp: string): Promise<string> {
    this.remove(childId);
    const pc = new RTCPeerConnection({ iceServers: this.ice });
    const out = this.ctx.createMediaStreamDestination();
    this.micGain.connect(out);
    const peer: Peer = { pc, dc: null, out, input: null, keepAlive: null, status: 'connecting' };
    this.peers.set(childId, peer);
    // everyone else's voice into this student's mix
    for (const [id, other] of this.peers) {
      if (id !== childId && other.input) other.input.connect(out);
    }

    pc.ontrack = (e) => {
      const stream = e.streams[0] ?? new MediaStream([e.track]);
      peer.keepAlive = keepFlowing(stream);
      peer.input = this.ctx.createMediaStreamSource(stream);
      peer.input.connect(this.ctx.destination); // the teacher hears them
      for (const [id, other] of this.peers) {
        if (id !== childId) peer.input.connect(other.out);
      }
    };
    pc.ondatachannel = (e) => {
      const dc = e.channel;
      peer.dc = dc;
      dc.onopen = () => this.events.onChannelOpen(childId);
      dc.onmessage = (m) => {
        try {
          this.events.onMessage(childId, JSON.parse(m.data) as BoardMessage);
        } catch {
          /* ignore malformed */
        }
      };
    };
    pc.onconnectionstatechange = () => {
      const s = pc.connectionState;
      const status: PeerStatus = s === 'connected' ? 'connected' : s === 'failed' || s === 'closed' ? 'failed' : 'connecting';
      if (status !== peer.status) {
        peer.status = status;
        this.events.onStatus(childId, status);
      }
    };

    await pc.setRemoteDescription({ type: 'offer', sdp });
    const transceiver = pc.getTransceivers().find((t) => t.receiver.track.kind === 'audio');
    if (transceiver) {
      await transceiver.sender.replaceTrack(out.stream.getAudioTracks()[0]);
      transceiver.direction = 'sendrecv';
    }
    await pc.setLocalDescription(await pc.createAnswer());
    await gathered(pc);
    return pc.localDescription?.sdp ?? '';
  }

  /** Sends a board message to every connected student but `except`. */
  broadcast(msg: BoardMessage, except?: string) {
    const data = JSON.stringify(msg);
    for (const [id, peer] of this.peers) {
      if (id !== except && peer.dc?.readyState === 'open') peer.dc.send(data);
    }
  }

  sendTo(childId: string, msg: BoardMessage) {
    const dc = this.peers.get(childId)?.dc;
    if (dc?.readyState === 'open') dc.send(JSON.stringify(msg));
  }

  has(childId: string): boolean {
    return this.peers.has(childId);
  }

  remove(childId: string) {
    const peer = this.peers.get(childId);
    if (!peer) return;
    this.peers.delete(childId);
    try {
      peer.input?.disconnect();
      this.micGain.disconnect(peer.out);
    } catch {
      /* already disconnected */
    }
    for (const other of this.peers.values()) {
      try {
        other.input?.disconnect(peer.out);
      } catch {
        /* not connected */
      }
    }
    if (peer.keepAlive) peer.keepAlive.srcObject = null;
    peer.dc?.close();
    peer.pc.close();
  }

  close() {
    for (const id of [...this.peers.keys()]) this.remove(id);
    this.mic?.getTracks().forEach((t) => t.stop());
    this.ctx.close().catch(() => {});
  }
}

export interface StudentLinkEvents {
  onMessage: (msg: BoardMessage) => void;
  onStatus: (status: PeerStatus) => void;
}

/** A student's connection to the teacher. */
export class StudentLink {
  readonly epoch: string;
  readonly offerId = Math.random().toString(36).slice(2);
  private pc: RTCPeerConnection;
  private dc: RTCDataChannel;
  private sender: RTCRtpSender;
  private mic: MediaStream | null = null;
  private audio: HTMLAudioElement;
  status: PeerStatus = 'connecting';

  constructor(ice: IceServer[], epoch: string, audio: HTMLAudioElement, events: StudentLinkEvents) {
    this.epoch = epoch;
    this.audio = audio;
    this.pc = new RTCPeerConnection({ iceServers: ice });
    this.sender = this.pc.addTransceiver('audio', { direction: 'sendrecv' }).sender;
    this.dc = this.pc.createDataChannel('board');
    this.dc.onmessage = (m) => {
      try {
        events.onMessage(JSON.parse(m.data) as BoardMessage);
      } catch {
        /* ignore malformed */
      }
    };
    this.pc.ontrack = (e) => {
      this.audio.srcObject = e.streams[0] ?? new MediaStream([e.track]);
      this.audio.play().catch(() => {});
    };
    this.pc.onconnectionstatechange = () => {
      const s = this.pc.connectionState;
      const status: PeerStatus = s === 'connected' ? 'connected' : s === 'failed' || s === 'closed' ? 'failed' : 'connecting';
      if (status !== this.status) {
        this.status = status;
        events.onStatus(status);
      }
    };
  }

  async offer(): Promise<string> {
    await this.pc.setLocalDescription(await this.pc.createOffer());
    await gathered(this.pc);
    return this.pc.localDescription?.sdp ?? '';
  }

  async accept(sdp: string) {
    if (this.pc.signalingState !== 'have-local-offer') return;
    await this.pc.setRemoteDescription({ type: 'answer', sdp });
  }

  get boardOpen(): boolean {
    return this.dc.readyState === 'open';
  }

  send(msg: BoardMessage) {
    if (this.dc.readyState === 'open') this.dc.send(JSON.stringify(msg));
  }

  /** Sends the mic (asking for permission the first time) or stops it. */
  async setMic(on: boolean): Promise<boolean> {
    if (!on) {
      await this.sender.replaceTrack(null);
      this.mic?.getTracks().forEach((t) => t.stop());
      this.mic = null;
      return true;
    }
    try {
      if (!this.mic) {
        this.mic = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
      }
      await this.sender.replaceTrack(this.mic.getAudioTracks()[0]);
      return true;
    } catch {
      return false;
    }
  }

  close() {
    this.mic?.getTracks().forEach((t) => t.stop());
    this.dc.close();
    this.pc.close();
  }
}
