import {
  collection,
  doc,
  getDoc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  BLUEPRINT_LIMITS,
  db,
  handleFirestoreError,
  OperationType,
  sanitizeId,
  sanitizeString,
} from './firebase';
import { detectPlatform, dispatchNativeControlEvent, saveReceivedBlob } from './nativeBridge';
import type {
  ActiveFileTransfer,
  ConnectedControllerInfo,
  PlatformType,
  RemoteControlEvent,
  RemotePointerVisual,
  RemoteSessionRecord,
  SessionPeerRecord,
  SharedFileItem,
} from '../types/remote';

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun3.l.google.com:19302' },
    { urls: 'stun:stun4.l.google.com:19302' },
  ],
  iceCandidatePoolSize: 4,
};

export const MAX_SIMULTANEOUS_CONTROLLERS = 6;

export const CONTROLLER_COLORS = [
  '#38bdf8', // Sky
  '#f472b6', // Pink
  '#34d399', // Emerald
  '#fbbf24', // Amber
  '#a78bfa', // Violet
  '#fb7185', // Rose
] as const;

export function pickControllerColor(seed: string, usedColors: Iterable<string> = []): string {
  const used = new Set(usedColors);
  for (const c of CONTROLLER_COLORS) {
    if (!used.has(c)) return c;
  }
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return CONTROLLER_COLORS[hash % CONTROLLER_COLORS.length];
}

function clampCoord(val: unknown, fallback = 0.5): number {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(1, num));
}

/**
 * Coordinates multiple simultaneous remote controllers on a single host device so each
 * controller keeps an independent colored cursor, independent Mouse/Keyboard permissions,
 * and isolated keyboard focus anchor without fighting over the shared OS pointer.
 */
export class MultiControllerCoordinator {
  private controllers = new Map<string, ConnectedControllerInfo>();
  private pointers = new Map<string, RemotePointerVisual>();
  private lastKeyboardControllerId: string | null = null;

  public registerController(params: {
    peerId: string;
    deviceId: string;
    deviceName: string;
    platform: PlatformType;
    color?: string;
    allowMouse?: boolean;
    allowKeyboard?: boolean;
    allowFiles?: boolean;
    status?: 'connecting' | 'connected';
  }): ConnectedControllerInfo {
    const existing = this.controllers.get(params.peerId);
    const usedColors = Array.from(this.controllers.values()).map((c) => c.color);
    const color =
      params.color && /^#[0-9a-fA-F]{6}$/.test(params.color)
        ? params.color
        : existing?.color || pickControllerColor(params.deviceId || params.peerId, usedColors);

    const record: ConnectedControllerInfo = {
      peerId: params.peerId,
      deviceId: params.deviceId,
      deviceName: params.deviceName,
      platform: params.platform,
      color,
      status: params.status ?? existing?.status ?? 'connecting',
      allowMouse: params.allowMouse ?? existing?.allowMouse ?? true,
      allowKeyboard: params.allowKeyboard ?? existing?.allowKeyboard ?? true,
      allowFiles: params.allowFiles ?? existing?.allowFiles ?? true,
      lastX: existing?.lastX ?? 0.5,
      lastY: existing?.lastY ?? 0.5,
      lastFocusX: existing?.lastFocusX ?? null,
      lastFocusY: existing?.lastFocusY ?? null,
      lastActiveAt: Date.now(),
    };
    this.controllers.set(params.peerId, record);

    if (!this.pointers.has(params.peerId)) {
      this.pointers.set(params.peerId, {
        controllerId: params.peerId,
        controllerName: record.deviceName,
        controllerColor: record.color,
        x: record.lastX,
        y: record.lastY,
        kind: 'move',
        timestamp: Date.now(),
      });
    }
    return record;
  }

  public setControllerStatus(peerId: string, status: 'connecting' | 'connected'): void {
    const item = this.controllers.get(peerId);
    if (item) {
      item.status = status;
      item.lastActiveAt = Date.now();
    }
  }

  public updatePermissions(
    peerId: string,
    perms: Partial<Pick<ConnectedControllerInfo, 'allowMouse' | 'allowKeyboard' | 'allowFiles'>>,
  ): void {
    const item = this.controllers.get(peerId);
    if (!item) return;
    if (typeof perms.allowMouse === 'boolean') item.allowMouse = perms.allowMouse;
    if (typeof perms.allowKeyboard === 'boolean') item.allowKeyboard = perms.allowKeyboard;
    if (typeof perms.allowFiles === 'boolean') item.allowFiles = perms.allowFiles;
  }

  public unregisterController(peerId: string): void {
    this.controllers.delete(peerId);
    this.pointers.delete(peerId);
    if (this.lastKeyboardControllerId === peerId) {
      this.lastKeyboardControllerId = null;
    }
  }

  public getControllers(): ConnectedControllerInfo[] {
    return Array.from(this.controllers.values());
  }

  public getController(peerId: string): ConnectedControllerInfo | undefined {
    return this.controllers.get(peerId);
  }

  public getPointerVisuals(): RemotePointerVisual[] {
    return Array.from(this.pointers.values());
  }

  public getLastKeyboardControllerId(): string | null {
    return this.lastKeyboardControllerId;
  }

  public clear(): void {
    this.controllers.clear();
    this.pointers.clear();
    this.lastKeyboardControllerId = null;
  }

  public processIncomingControl(
    controllerId: string,
    event: RemoteControlEvent,
    globalAllowControl: boolean,
    now = Date.now(),
  ): { pointer: RemotePointerVisual | null; nativeEvents: RemoteControlEvent[] } {
    if (!globalAllowControl || event.type === 'controllers_sync') {
      return { pointer: null, nativeEvents: [] };
    }

    const ctrl = this.controllers.get(controllerId);
    if (!ctrl) {
      return { pointer: null, nativeEvents: [] };
    }

    const isMulti = this.controllers.size > 1;
    ctrl.lastActiveAt = now;

    if (
      event.type === 'move' ||
      event.type === 'mousedown' ||
      event.type === 'mouseup' ||
      event.type === 'click'
    ) {
      if (!ctrl.allowMouse) {
        return { pointer: null, nativeEvents: [] };
      }
      const x = clampCoord(event.x, ctrl.lastX);
      const y = clampCoord(event.y, ctrl.lastY);
      ctrl.lastX = x;
      ctrl.lastY = y;

      const kind: RemotePointerVisual['kind'] =
        event.type === 'move'
          ? 'move'
          : event.type === 'mousedown'
            ? 'down'
            : event.type === 'mouseup'
              ? 'up'
              : event.button === 'right'
                ? 'right'
                : event.button === 'double'
                  ? 'double'
                  : 'click';

      const pointer: RemotePointerVisual = {
        controllerId,
        controllerName: ctrl.deviceName,
        controllerColor: ctrl.color,
        x,
        y,
        kind,
        timestamp: now,
      };
      this.pointers.set(controllerId, pointer);

      if (event.type === 'move') {
        // When 2+ controllers share the host simultaneously, move only that controller's
        // independent colored cursor without fighting over the physical OS cursor.
        return {
          pointer,
          nativeEvents: isMulti ? [] : [{ type: 'move', x, y, controllerId }],
        };
      }

      if (event.type === 'mousedown' || event.type === 'click') {
        ctrl.lastFocusX = x;
        ctrl.lastFocusY = y;
        this.lastKeyboardControllerId = controllerId;
      }

      const clampedEvent: RemoteControlEvent =
        event.type === 'click'
          ? { type: 'click', x, y, button: event.button, controllerId }
          : event.type === 'mousedown'
            ? { type: 'mousedown', x, y, button: event.button, controllerId }
            : { type: 'mouseup', x, y, button: event.button, controllerId };

      return { pointer, nativeEvents: [clampedEvent] };
    }

    if (event.type === 'scroll') {
      if (!ctrl.allowMouse) {
        return { pointer: null, nativeEvents: [] };
      }
      const x = event.x !== undefined ? clampCoord(event.x, ctrl.lastX) : ctrl.lastX;
      const y = event.y !== undefined ? clampCoord(event.y, ctrl.lastY) : ctrl.lastY;
      ctrl.lastX = x;
      ctrl.lastY = y;

      const deltaX = Math.max(-2000, Math.min(2000, Number(event.deltaX) || 0));
      const deltaY = Math.max(-2000, Math.min(2000, Number(event.deltaY) || 0));
      return {
        pointer: this.pointers.get(controllerId) ?? null,
        nativeEvents: [{ type: 'scroll', x, y, deltaX, deltaY, controllerId }],
      };
    }

    // Keyboard / Shortcut / Navigation events
    if (!ctrl.allowKeyboard) {
      return { pointer: null, nativeEvents: [] };
    }

    const nativeEvents: RemoteControlEvent[] = [];

    // Separate Keyboard Focus Isolation: if another controller was typing last,
    // click back onto THIS controller's last focused field/window before typing.
    if (
      isMulti &&
      this.lastKeyboardControllerId !== null &&
      this.lastKeyboardControllerId !== controllerId &&
      ctrl.lastFocusX !== null &&
      ctrl.lastFocusY !== null &&
      (event.type === 'text' || event.type === 'key')
    ) {
      nativeEvents.push({
        type: 'click',
        x: ctrl.lastFocusX,
        y: ctrl.lastFocusY,
        button: 'left',
        controllerId,
      });
    }

    if (event.type === 'text') {
      const cleanText = String(event.text || '').slice(0, 500);
      if (!cleanText) return { pointer: null, nativeEvents: [] };
      this.lastKeyboardControllerId = controllerId;
      nativeEvents.push({ type: 'text', text: cleanText, controllerId });
    } else if (event.type === 'key') {
      const cleanKey = String(event.key || '').slice(0, 32);
      if (!cleanKey) return { pointer: null, nativeEvents: [] };
      this.lastKeyboardControllerId = controllerId;
      nativeEvents.push({
        type: 'key',
        key: cleanKey,
        code: event.code ? String(event.code).slice(0, 32) : undefined,
        ctrl: Boolean(event.ctrl),
        alt: Boolean(event.alt),
        shift: Boolean(event.shift),
        meta: Boolean(event.meta),
        controllerId,
      });
    } else {
      this.lastKeyboardControllerId = controllerId;
      nativeEvents.push({ ...event, controllerId });
    }

    return {
      pointer: this.pointers.get(controllerId) ?? null,
      nativeEvents,
    };
  }
}

/**
 * Buffers local ICE candidates until the Firestore /sessions/{sessionId} or /peers/{peerId} document
 * is written/updated with the participant UID so Firestore Rules never reject early candidates.
 */
export class LocalIceCandidateBuffer {
  private ready = false;
  private queue: RTCIceCandidateInit[] = [];

  public isReady(): boolean {
    return this.ready;
  }

  public enqueueOrDeliver(
    candidate: RTCIceCandidateInit,
    deliver: (cand: RTCIceCandidateInit) => void,
  ): void {
    if (!this.ready) {
      this.queue.push(candidate);
      return;
    }
    deliver(candidate);
  }

  public markReadyAndFlush(deliver: (cand: RTCIceCandidateInit) => void): number {
    this.ready = true;
    const drained = this.queue.splice(0, this.queue.length);
    for (const item of drained) {
      deliver(item);
    }
    return drained.length;
  }

  public reset(): void {
    this.ready = false;
    this.queue = [];
  }
}

export function normalizeSdp(rawSdp: string): string {
  if (!rawSdp || !rawSdp.trim()) return '';
  const normalized = rawSdp
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/^\n+/, '')
    .replace(/\n*$/, '\n')
    .replace(/\n/g, '\r\n');
  if (normalized.length <= BLUEPRINT_LIMITS.SDP_MAX) {
    return normalized;
  }
  const sliced = normalized.slice(0, BLUEPRINT_LIMITS.SDP_MAX - 2);
  const lastCrlf = sliced.lastIndexOf('\r\n');
  return lastCrlf > 0 ? sliced.slice(0, lastCrlf + 2) : `${sliced}\r\n`;
}

export function classifyPeerConnectionState(
  state: RTCPeerConnectionState | undefined,
): 'connected' | 'recover' | 'failed' | 'closed' | 'ignore' {
  if (state === 'connected') return 'connected';
  if (state === 'disconnected') return 'recover';
  if (state === 'failed') return 'failed';
  if (state === 'closed') return 'closed';
  return 'ignore';
}

const FILE_CHUNK_SIZE = 48 * 1024; // 48KB safe across WebRTC SCTP mobile/desktop stacks
const MAX_RECEIVE_FILE_BYTES = 250 * 1024 * 1024; // 250MB in-memory cap to prevent OOM DoS

type FileChannelMessage =
  | { type: 'shared_list'; files: SharedFileItem[] }
  | { type: 'pull_request'; fileId: string }
  | {
      type: 'file_start';
      transferId: string;
      fileName: string;
      fileSize: number;
      mimeType: string;
    }
  | { type: 'file_complete'; transferId: string }
  | { type: 'file_error'; transferId: string; reason: string };

interface ReceivingFileBuffer {
  transferId: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  chunks: Uint8Array[];
  receivedBytes: number;
  startedAt: number;
}

interface HostPeerEntry {
  peerId: string;
  deviceId: string;
  deviceName: string;
  platform: PlatformType;
  cursorColor: string;
  pc: RTCPeerConnection;
  controlChannel: RTCDataChannel;
  fileChannel: RTCDataChannel;
  candidatesUnsub: Unsubscribe | null;
  processedCandidates: Set<string>;
  remoteDescriptionSet: boolean;
  pendingRemoteCandidates: RTCIceCandidateInit[];
  localIceBuffer: LocalIceCandidateBuffer;
  disconnectRecoveryTimer: ReturnType<typeof setTimeout> | null;
  handshakeTimeoutTimer: ReturnType<typeof setTimeout> | null;
  receivingFile: ReceivingFileBuffer | null;
  status: 'connecting' | 'connected';
}

export interface SessionEngineCallbacks {
  onStatusChange: (status: 'idle' | 'waiting' | 'connecting' | 'connected' | 'ended') => void;
  onRemoteStream: (stream: MediaStream | null) => void;
  onControlEventReceived?: (event: RemoteControlEvent) => void;
  onPointersChange?: (pointers: RemotePointerVisual[]) => void;
  onControllersChange?: (controllers: ConnectedControllerInfo[]) => void;
  onViewerPermissionsChange?: (perms: { allowMouse: boolean; allowKeyboard: boolean; allowFiles: boolean }) => void;
  onRemoteSharedFiles: (files: SharedFileItem[]) => void;
  onTransferUpdate: (transfer: ActiveFileTransfer) => void;
  onTransferCompleted: (meta: {
    fileName: string;
    fileSize: number;
    mimeType: string;
    direction: 'sent' | 'received';
    peerDeviceName: string;
    sessionId: string;
  }) => void;
  onPeerInfoChange?: (peerName: string, peerPlatform?: PlatformType) => void;
  onError: (message: string) => void;
}

export function generateSessionCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  const part1 = Array.from(bytes.slice(0, 4), (b) => chars[b % chars.length]).join('');
  const part2 = Array.from(bytes.slice(4, 8), (b) => chars[b % chars.length]).join('');
  return `GD-${part1}-${part2}`;
}

export class GlassDeskSessionEngine {
  // Host multi-controller map
  private hostPeers = new Map<string, HostPeerEntry>();
  private peersCollectionUnsub: Unsubscribe | null = null;
  private coordinator = new MultiControllerCoordinator();
  private lastPointersBroadcastAt = 0;
  private pendingPointerSyncTimer: ReturnType<typeof setTimeout> | null = null;
  private nativeDispatchChain: Promise<void> = Promise.resolve();

  // Viewer single-upstream peer state
  private viewerPc: RTCPeerConnection | null = null;
  private viewerControlChannel: RTCDataChannel | null = null;
  private viewerFileChannel: RTCDataChannel | null = null;
  private viewerPeerUnsub: Unsubscribe | null = null;
  private viewerCandidatesUnsub: Unsubscribe | null = null;
  private viewerProcessedCandidates = new Set<string>();
  private viewerRemoteDescriptionSet = false;
  private viewerPendingCandidates: RTCIceCandidateInit[] = [];
  private viewerIceBuffer = new LocalIceCandidateBuffer();
  private viewerDisconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private viewerHandshakeTimer: ReturnType<typeof setTimeout> | null = null;
  private viewerReceivingFile: ReceivingFileBuffer | null = null;
  private myPeerId: string | null = null;
  private viewerAllowMouse = true;
  private viewerAllowKeyboard = true;

  // Shared session state
  private localStream: MediaStream | null = null;
  private sessionUnsub: Unsubscribe | null = null;
  private stopping = false;
  private role: 'host' | 'viewer' | null = null;
  private sessionId: string | null = null;
  private myUid: string | null = null;
  private peerDeviceName = 'جهاز بعيد';
  private allowControl = true;
  private allowFiles = true;

  // Shared local files map for remote "Pull File" (سحب الملفات)
  private localSharedFiles = new Map<string, File>();

  private callbacks: SessionEngineCallbacks;

  constructor(callbacks: SessionEngineCallbacks) {
    this.callbacks = callbacks;
  }

  public getSessionId(): string | null {
    return this.sessionId;
  }

  public getRole(): 'host' | 'viewer' | null {
    return this.role;
  }

  public getMyPeerId(): string | null {
    return this.myPeerId;
  }

  public setPermissions(allowControl: boolean, allowFiles: boolean): void {
    this.allowControl = allowControl;
    this.allowFiles = allowFiles;
  }

  public async updateControllerPermissions(
    peerId: string,
    perms: { allowMouse?: boolean; allowKeyboard?: boolean; allowFiles?: boolean },
  ): Promise<void> {
    if (this.role !== 'host' || !this.sessionId) return;
    this.coordinator.updatePermissions(peerId, perms);
    this.emitControllers();

    const updated = this.coordinator.getController(peerId);
    if (!updated) return;
    try {
      await updateDoc(doc(db, 'sessions', this.sessionId, 'peers', peerId), {
        allowMouse: updated.allowMouse,
        allowKeyboard: updated.allowKeyboard,
        allowFiles: updated.allowFiles,
        updatedAt: serverTimestamp(),
      });
    } catch {
      // ignore transient error
    }
  }

  public async disconnectController(peerId: string): Promise<void> {
    if (this.role !== 'host' || !this.sessionId) return;
    const activeSessionId = this.sessionId;
    this.teardownHostPeer(peerId);
    try {
      await updateDoc(doc(db, 'sessions', activeSessionId, 'peers', peerId), {
        status: 'ended',
        updatedAt: serverTimestamp(),
      });
    } catch {
      // already ended
    }
  }

  private emitControllers(): void {
    const list = this.coordinator.getControllers();
    this.callbacks.onControllersChange?.(list);
    if (list.length > 0) {
      this.peerDeviceName =
        list.length === 1 ? list[0].deviceName : `${list.length} أجهزة متصلة`;
      this.callbacks.onPeerInfoChange?.(this.peerDeviceName, list[0].platform);
    } else if (this.role === 'host') {
      this.peerDeviceName = 'في انتظار الأجهزة';
      this.callbacks.onPeerInfoChange?.(this.peerDeviceName);
    }
  }

  private emitAndBroadcastPointers(force = false): void {
    if (this.role !== 'host') return;
    const pointers = this.coordinator.getPointerVisuals();
    this.callbacks.onPointersChange?.(pointers);

    const now = Date.now();
    const sendNow = () => {
      this.lastPointersBroadcastAt = Date.now();
      const latest = this.coordinator.getPointerVisuals();
      this.hostPeers.forEach((entry) => {
        if (entry.controlChannel.readyState === 'open') {
          try {
            const msg: RemoteControlEvent = {
              type: 'controllers_sync',
              controllers: latest,
              myControllerId: entry.peerId,
            };
            entry.controlChannel.send(JSON.stringify(msg));
          } catch {
            // ignore
          }
        }
      });
    };

    if (force || now - this.lastPointersBroadcastAt >= 40) {
      if (this.pendingPointerSyncTimer) {
        clearTimeout(this.pendingPointerSyncTimer);
        this.pendingPointerSyncTimer = null;
      }
      sendNow();
    } else if (!this.pendingPointerSyncTimer) {
      this.pendingPointerSyncTimer = setTimeout(() => {
        this.pendingPointerSyncTimer = null;
        sendNow();
      }, 40);
    }
  }

  /**
   * Registers local files on this device so the remote peer(s) can browse & pull them on demand.
   */
  public setLocalSharedFiles(files: File[]): SharedFileItem[] {
    this.localSharedFiles.clear();
    const list: SharedFileItem[] = [];
    files.forEach((file, idx) => {
      const id = `f_${idx}_${file.lastModified}_${file.size}`;
      this.localSharedFiles.set(id, file);
      list.push({
        id,
        name: sanitizeString(file.name, BLUEPRINT_LIMITS.FILE_NAME_MAX),
        size: file.size,
        mimeType: sanitizeString(file.type || 'application/octet-stream', BLUEPRINT_LIMITS.MIME_TYPE_MAX),
        lastModified: file.lastModified,
      });
    });

    this.broadcastSharedFilesList();
    return list;
  }

  private getSharedFilesPayload(): SharedFileItem[] {
    const files: SharedFileItem[] = [];
    this.localSharedFiles.forEach((file, id) => {
      files.push({
        id,
        name: file.name,
        size: file.size,
        mimeType: file.type || 'application/octet-stream',
        lastModified: file.lastModified,
      });
    });
    return files;
  }

  private broadcastSharedFilesList(): void {
    const msg: FileChannelMessage = {
      type: 'shared_list',
      files: this.getSharedFilesPayload(),
    };
    const encoded = JSON.stringify(msg);
    if (this.role === 'host') {
      this.hostPeers.forEach((entry) => {
        if (entry.fileChannel.readyState === 'open') {
          try {
            entry.fileChannel.send(encoded);
          } catch {
            // ignore
          }
        }
      });
      return;
    }
    if (this.viewerFileChannel?.readyState === 'open') {
      this.viewerFileChannel.send(encoded);
    }
  }

  /**
   * Starts hosting the local screen and listens for any number of simultaneous controller peers (up to 6).
   */
  public async startHosting(params: {
    uid: string;
    deviceId: string;
    deviceName: string;
    platform: PlatformType;
    stream: MediaStream;
    allowControl: boolean;
    allowFiles: boolean;
  }): Promise<string> {
    await this.stopSession(false);

    this.role = 'host';
    this.myUid = params.uid;
    this.localStream = params.stream;
    this.allowControl = params.allowControl;
    this.allowFiles = params.allowFiles;

    const sessionId = generateSessionCode();
    this.sessionId = sessionId;

    params.stream.getTracks().forEach((track) => {
      track.onended = () => {
        void this.stopSession(true);
      };
    });

    const safeHostName =
      sanitizeString(params.deviceName || 'جهاز GlassDesk', BLUEPRINT_LIMITS.DEVICE_NAME_MAX) ||
      'جهاز GlassDesk';

    const sessionRef = doc(db, 'sessions', sessionId);
    try {
      await setDoc(sessionRef, {
        sessionId,
        hostUid: params.uid,
        hostDeviceId: sanitizeId(params.deviceId, BLUEPRINT_LIMITS.DEVICE_ID_MAX),
        hostDeviceName: safeHostName,
        hostPlatform: params.platform,
        viewerUid: '',
        viewerDeviceId: '',
        viewerDeviceName: '',
        status: 'waiting',
        offerSdp: '',
        answerSdp: '',
        allowControl: params.allowControl,
        allowFiles: params.allowFiles,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      await this.stopSession(false);
      handleFirestoreError(err, OperationType.CREATE, `sessions/${sessionId}`);
    }

    this.callbacks.onStatusChange('waiting');
    this.listenAsHost(sessionId);
    return sessionId;
  }

  private listenAsHost(sessionId: string): void {
    const sessionRef = doc(db, 'sessions', sessionId);
    this.sessionUnsub = onSnapshot(
      sessionRef,
      (snap) => {
        if (!snap.exists()) return;
        const data = snap.data() as RemoteSessionRecord;
        this.allowControl = data.allowControl;
        this.allowFiles = data.allowFiles;
        if (data.status === 'ended') {
          void this.stopSession(false);
        }
      },
      (error) => {
        if (!this.sessionId || this.stopping) return;
        console.warn('Host session listener error:', error);
      },
    );

    const peersQuery = query(collection(db, 'sessions', sessionId, 'peers'), limit(10));
    this.peersCollectionUnsub = onSnapshot(
      peersQuery,
      (snapshot) => {
        snapshot.docs.forEach((docSnap) => {
          const peerData = docSnap.data() as SessionPeerRecord;
          const peerId = peerData.peerId || docSnap.id;

          if (peerData.status === 'ended') {
            if (this.hostPeers.has(peerId)) {
              this.teardownHostPeer(peerId);
            }
            return;
          }

          if (!this.hostPeers.has(peerId) && peerData.status === 'requesting') {
            if (this.hostPeers.size >= MAX_SIMULTANEOUS_CONTROLLERS) {
              void updateDoc(doc(db, 'sessions', sessionId, 'peers', peerId), {
                status: 'ended',
                updatedAt: serverTimestamp(),
              }).catch(() => {});
              return;
            }
            void this.acceptIncomingHostPeer(sessionId, peerData);
            return;
          }

          const existingEntry = this.hostPeers.get(peerId);
          if (existingEntry) {
            this.coordinator.updatePermissions(peerId, {
              allowMouse: peerData.allowMouse,
              allowKeyboard: peerData.allowKeyboard,
              allowFiles: peerData.allowFiles,
            });
            this.emitControllers();

            if (peerData.answerSdp && !existingEntry.remoteDescriptionSet) {
              const normalizedAnswerSdp = normalizeSdp(peerData.answerSdp);
              if (!normalizedAnswerSdp) return;
              existingEntry.remoteDescriptionSet = true;
              this.updateHostAggregateStatus();
              this.armHostPeerHandshakeTimeout(existingEntry);

              void existingEntry.pc
                .setRemoteDescription(
                  new RTCSessionDescription({ type: 'answer', sdp: normalizedAnswerSdp }),
                )
                .then(() => this.flushHostPeerPendingCandidates(existingEntry))
                .catch((err) => {
                  this.callbacks.onError(
                    `تعذر إتمام المصافحة مع ${existingEntry.deviceName}: ${
                      err instanceof Error ? err.message : String(err)
                    }`,
                  );
                });
            }
          }
        });
      },
      (error) => {
        if (!this.sessionId || this.stopping) return;
        console.warn('Peers listener error:', error);
      },
    );
  }

  private async acceptIncomingHostPeer(sessionId: string, peer: SessionPeerRecord): Promise<void> {
    if (!this.localStream || !this.myUid) return;

    const pc = new RTCPeerConnection(RTC_CONFIG);
    const controlChannel = pc.createDataChannel('control', { ordered: true });
    const fileChannel = pc.createDataChannel('files', { ordered: true });

    const coordinatorInfo = this.coordinator.registerController({
      peerId: peer.peerId,
      deviceId: peer.viewerDeviceId,
      deviceName: peer.viewerDeviceName,
      platform: peer.viewerPlatform || 'web',
      color: peer.cursorColor,
      allowMouse: peer.allowMouse && this.allowControl,
      allowKeyboard: peer.allowKeyboard && this.allowControl,
      allowFiles: peer.allowFiles && this.allowFiles,
      status: 'connecting',
    });

    const entry: HostPeerEntry = {
      peerId: peer.peerId,
      deviceId: peer.viewerDeviceId,
      deviceName: peer.viewerDeviceName,
      platform: peer.viewerPlatform || 'web',
      cursorColor: coordinatorInfo.color,
      pc,
      controlChannel,
      fileChannel,
      candidatesUnsub: null,
      processedCandidates: new Set(),
      remoteDescriptionSet: false,
      pendingRemoteCandidates: [],
      localIceBuffer: new LocalIceCandidateBuffer(),
      disconnectRecoveryTimer: null,
      handshakeTimeoutTimer: null,
      receivingFile: null,
      status: 'connecting',
    };

    this.hostPeers.set(peer.peerId, entry);
    this.emitControllers();
    this.emitAndBroadcastPointers(true);
    this.updateHostAggregateStatus();

    this.localStream.getTracks().forEach((track) => {
      pc.addTrack(track, this.localStream!);
    });

    this.wireHostControlChannel(entry);
    this.wireHostFileChannel(entry);

    pc.onicecandidate = (event) => {
      if (!event.candidate || !event.candidate.candidate || !this.sessionId) return;
      const candInit: RTCIceCandidateInit =
        typeof event.candidate.toJSON === 'function'
          ? event.candidate.toJSON()
          : {
              candidate: event.candidate.candidate,
              sdpMid: event.candidate.sdpMid ?? '0',
              sdpMLineIndex: event.candidate.sdpMLineIndex ?? 0,
            };
      entry.localIceBuffer.enqueueOrDeliver(candInit, (cand) => {
        this.publishIceCandidate(sessionId, entry.peerId, 'host', cand);
      });
    };

    pc.onconnectionstatechange = () => {
      const action = classifyPeerConnectionState(pc.connectionState);
      if (action === 'connected') {
        this.clearHostPeerTimers(entry);
        entry.status = 'connected';
        this.coordinator.setControllerStatus(entry.peerId, 'connected');
        this.emitControllers();
        this.emitAndBroadcastPointers(true);
        this.updateHostAggregateStatus();

        void updateDoc(doc(db, 'sessions', sessionId), {
          status: 'connected',
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      } else if (action === 'recover') {
        if (typeof pc.restartIce === 'function') {
          try {
            pc.restartIce();
          } catch {
            // ignore
          }
        }
        if (entry.disconnectRecoveryTimer === null) {
          entry.disconnectRecoveryTimer = setTimeout(() => {
            entry.disconnectRecoveryTimer = null;
            if (pc.connectionState !== 'connected' && this.hostPeers.has(entry.peerId)) {
              void this.disconnectController(entry.peerId);
            }
          }, 10_000);
        }
      } else if (action === 'failed' || action === 'closed') {
        this.clearHostPeerTimers(entry);
        if (this.hostPeers.has(entry.peerId) && !this.stopping) {
          void this.disconnectController(entry.peerId);
        }
      }
    };

    const candQuery = query(
      collection(db, 'sessions', sessionId, 'peers', entry.peerId, 'candidates'),
      where('role', '==', 'viewer'),
      limit(100),
    );
    entry.candidatesUnsub = onSnapshot(
      candQuery,
      (snapshot) => {
        snapshot.docChanges().forEach((change) => {
          if (change.type !== 'added') return;
          if (entry.processedCandidates.has(change.doc.id)) return;
          entry.processedCandidates.add(change.doc.id);

          const c = change.doc.data();
          const iceInit: RTCIceCandidateInit = {
            candidate: c.candidate,
            sdpMid: c.sdpMid,
            sdpMLineIndex: c.sdpMLineIndex,
          };
          if (entry.remoteDescriptionSet) {
            void entry.pc.addIceCandidate(new RTCIceCandidate(iceInit)).catch(() => {});
          } else {
            entry.pendingRemoteCandidates.push(iceInit);
          }
        });
      },
      (err) => {
        console.warn('Host peer candidates listener error:', err);
      },
    );

    try {
      const offer = await pc.createOffer({
        offerToReceiveAudio: false,
        offerToReceiveVideo: false,
      });
      await pc.setLocalDescription(offer);

      await updateDoc(doc(db, 'sessions', sessionId, 'peers', entry.peerId), {
        offerSdp: normalizeSdp(offer.sdp || ''),
        status: 'offering',
        updatedAt: serverTimestamp(),
      });

      entry.localIceBuffer.markReadyAndFlush((cand) => {
        this.publishIceCandidate(sessionId, entry.peerId, 'host', cand);
      });
    } catch (err) {
      console.warn('Failed creating offer for peer:', err);
      void this.disconnectController(entry.peerId);
    }
  }

  private clearHostPeerTimers(entry: HostPeerEntry): void {
    if (entry.disconnectRecoveryTimer !== null) {
      clearTimeout(entry.disconnectRecoveryTimer);
      entry.disconnectRecoveryTimer = null;
    }
    if (entry.handshakeTimeoutTimer !== null) {
      clearTimeout(entry.handshakeTimeoutTimer);
      entry.handshakeTimeoutTimer = null;
    }
  }

  private armHostPeerHandshakeTimeout(entry: HostPeerEntry): void {
    if (entry.handshakeTimeoutTimer !== null) {
      clearTimeout(entry.handshakeTimeoutTimer);
    }
    entry.handshakeTimeoutTimer = setTimeout(() => {
      if (this.hostPeers.has(entry.peerId) && entry.pc.connectionState !== 'connected') {
        void this.disconnectController(entry.peerId);
      }
    }, 25_000);
  }

  private async flushHostPeerPendingCandidates(entry: HostPeerEntry): Promise<void> {
    while (entry.pendingRemoteCandidates.length > 0) {
      const next = entry.pendingRemoteCandidates.shift();
      if (next) {
        await entry.pc.addIceCandidate(new RTCIceCandidate(next)).catch(() => {});
      }
    }
  }

  private updateHostAggregateStatus(): void {
    if (this.role !== 'host' || this.stopping) return;
    const peers = Array.from(this.hostPeers.values());
    if (peers.some((p) => p.status === 'connected')) {
      this.callbacks.onStatusChange('connected');
    } else if (peers.length > 0) {
      this.callbacks.onStatusChange('connecting');
    } else {
      this.callbacks.onStatusChange('waiting');
    }
  }

  private teardownHostPeer(peerId: string): void {
    const entry = this.hostPeers.get(peerId);
    if (!entry) return;
    this.clearHostPeerTimers(entry);
    this.hostPeers.delete(peerId);
    this.coordinator.unregisterController(peerId);

    if (entry.candidatesUnsub) {
      entry.candidatesUnsub();
      entry.candidatesUnsub = null;
    }
    try {
      entry.controlChannel.close();
    } catch {
      // ignore
    }
    try {
      entry.fileChannel.close();
    } catch {
      // ignore
    }
    try {
      entry.pc.close();
    } catch {
      // ignore
    }

    this.emitControllers();
    this.emitAndBroadcastPointers(true);
    this.updateHostAggregateStatus();
  }

  private wireHostControlChannel(entry: HostPeerEntry): void {
    entry.controlChannel.onopen = () => {
      this.emitAndBroadcastPointers(true);
    };
    entry.controlChannel.onmessage = (evt) => {
      if (typeof evt.data !== 'string') return;
      try {
        const parsed = JSON.parse(evt.data) as RemoteControlEvent;
        const result = this.coordinator.processIncomingControl(
          entry.peerId,
          parsed,
          this.allowControl,
        );

        if (result.pointer) {
          this.callbacks.onControlEventReceived?.(parsed);
          this.emitAndBroadcastPointers(parsed.type !== 'move');
        }

        for (const nativeEvt of result.nativeEvents) {
          // Serialize async OS injections so focus-click + typing always land in exact sequence
          this.nativeDispatchChain = this.nativeDispatchChain
            .then(() => dispatchNativeControlEvent(nativeEvt).then(() => undefined))
            .catch(() => undefined);
        }
      } catch {
        // Ignore malformed control packet
      }
    };
  }

  private wireHostFileChannel(entry: HostPeerEntry): void {
    entry.fileChannel.binaryType = 'arraybuffer';
    entry.fileChannel.onopen = () => {
      const msg: FileChannelMessage = {
        type: 'shared_list',
        files: this.getSharedFilesPayload(),
      };
      try {
        entry.fileChannel.send(JSON.stringify(msg));
      } catch {
        // ignore
      }
    };

    entry.fileChannel.onmessage = (evt) => {
      const ctrlInfo = this.coordinator.getController(entry.peerId);
      const canFiles = this.allowFiles && (ctrlInfo?.allowFiles ?? true);

      if (typeof evt.data === 'string') {
        try {
          const msg = JSON.parse(evt.data) as FileChannelMessage;
          if (msg.type === 'shared_list') {
            this.callbacks.onRemoteSharedFiles(msg.files);
          } else if (msg.type === 'pull_request') {
            if (!canFiles) return;
            const file = this.localSharedFiles.get(msg.fileId);
            if (file) {
              void this.sendFileOverChannel(entry.fileChannel, file, entry.deviceName);
            }
          } else if (msg.type === 'file_start') {
            if (!canFiles) return;
            const started = this.createReceivingBuffer(msg);
            if (started) {
              entry.receivingFile = started;
            }
          } else if (msg.type === 'file_complete' && entry.receivingFile) {
            if (!canFiles) {
              entry.receivingFile = null;
              return;
            }
            this.finishReceivingBuffer(entry.receivingFile, entry.deviceName);
            entry.receivingFile = null;
          }
        } catch {
          // ignore
        }
      } else if (evt.data instanceof ArrayBuffer && entry.receivingFile) {
        if (!canFiles) {
          entry.receivingFile = null;
          return;
        }
        const keep = this.appendChunkToReceivingBuffer(entry.receivingFile, evt.data);
        if (!keep) {
          entry.receivingFile = null;
        }
      }
    };
  }

  /**
   * Joins an existing remote session as one of N simultaneous controllers by session code.
   */
  public async joinSession(params: {
    sessionId: string;
    uid: string;
    deviceId: string;
    deviceName: string;
  }): Promise<RemoteSessionRecord> {
    await this.stopSession(false);

    const normalizedId = sanitizeId(params.sessionId.trim().toUpperCase(), BLUEPRINT_LIMITS.SESSION_ID_MAX);
    const sessionRef = doc(db, 'sessions', normalizedId);

    let snap;
    try {
      snap = await getDoc(sessionRef);
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, `sessions/${normalizedId}`);
    }

    if (!snap.exists()) {
      throw new Error('لم يتم العثور على جلسة بهذا الرمز. تأكد من بدء مشاركة الشاشة على الجهاز الآخر.');
    }

    const data = snap.data() as RemoteSessionRecord;
    if (data.status === 'ended') {
      throw new Error('هذه الجلسة انتهت بالفعل. أنشئ جلسة جديدة من الجهاز المضيف.');
    }

    const cleanDevId = sanitizeId(params.deviceId, BLUEPRINT_LIMITS.DEVICE_ID_MAX);
    const peerId = sanitizeId(
      `peer_${cleanDevId.slice(0, 20)}_${Math.random().toString(36).slice(2, 8)}`,
      64,
    );
    const cursorColor = pickControllerColor(`${cleanDevId}_${Date.now()}`);
    const safeViewerName =
      sanitizeString(params.deviceName || 'جهاز GlassDesk', BLUEPRINT_LIMITS.DEVICE_NAME_MAX) ||
      'جهاز GlassDesk';
    const myPlatform = detectPlatform();

    this.role = 'viewer';
    this.myUid = params.uid;
    this.sessionId = normalizedId;
    this.myPeerId = peerId;
    this.peerDeviceName = data.hostDeviceName;
    this.allowControl = data.allowControl;
    this.allowFiles = data.allowFiles;
    this.viewerAllowMouse = data.allowControl;
    this.viewerAllowKeyboard = data.allowControl;
    this.callbacks.onPeerInfoChange?.(data.hostDeviceName, data.hostPlatform);
    this.callbacks.onViewerPermissionsChange?.({
      allowMouse: data.allowControl,
      allowKeyboard: data.allowControl,
      allowFiles: data.allowFiles,
    });

    this.viewerPc = new RTCPeerConnection(RTC_CONFIG);
    this.wireViewerPeerConnectionEvents(normalizedId, peerId);

    const peerRef = doc(db, 'sessions', normalizedId, 'peers', peerId);
    try {
      await setDoc(peerRef, {
        peerId,
        sessionId: normalizedId,
        hostUid: data.hostUid,
        viewerUid: params.uid,
        viewerDeviceId: cleanDevId,
        viewerDeviceName: safeViewerName,
        viewerPlatform: myPlatform,
        cursorColor,
        status: 'requesting',
        offerSdp: '',
        answerSdp: '',
        allowMouse: data.allowControl,
        allowKeyboard: data.allowControl,
        allowFiles: data.allowFiles,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      await this.stopSession(false);
      handleFirestoreError(err, OperationType.CREATE, `sessions/${normalizedId}/peers/${peerId}`);
    }

    this.viewerIceBuffer.markReadyAndFlush((cand) => {
      this.publishIceCandidate(normalizedId, peerId, 'viewer', cand);
    });
    this.callbacks.onStatusChange('connecting');
    this.armViewerHandshakeTimeout();
    this.listenAsViewer(normalizedId, peerId);
    return data;
  }

  private wireViewerPeerConnectionEvents(sessionId: string, peerId: string): void {
    const pc = this.viewerPc;
    if (!pc) return;

    pc.ondatachannel = (event) => {
      if (event.channel.label === 'control') {
        this.viewerControlChannel = event.channel;
        this.wireViewerControlChannel(event.channel);
      } else if (event.channel.label === 'files') {
        this.viewerFileChannel = event.channel;
        this.wireViewerFileChannel(event.channel);
      }
    };

    pc.onicecandidate = (event) => {
      if (!event.candidate || !event.candidate.candidate) return;
      const candInit: RTCIceCandidateInit =
        typeof event.candidate.toJSON === 'function'
          ? event.candidate.toJSON()
          : {
              candidate: event.candidate.candidate,
              sdpMid: event.candidate.sdpMid ?? '0',
              sdpMLineIndex: event.candidate.sdpMLineIndex ?? 0,
            };

      this.viewerIceBuffer.enqueueOrDeliver(candInit, (cand) => {
        this.publishIceCandidate(sessionId, peerId, 'viewer', cand);
      });
    };

    pc.ontrack = (event) => {
      const remoteStream =
        event.streams[0] ?? (event.track ? new MediaStream([event.track]) : null);
      if (remoteStream) {
        this.callbacks.onRemoteStream(remoteStream);
      }
    };

    pc.onconnectionstatechange = () => {
      const action = classifyPeerConnectionState(pc.connectionState);
      if (action === 'connected') {
        this.clearViewerTimers();
        this.callbacks.onStatusChange('connected');
        void updateDoc(doc(db, 'sessions', sessionId, 'peers', peerId), {
          status: 'connected',
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      } else if (action === 'recover') {
        if (this.viewerDisconnectTimer === null) {
          this.viewerDisconnectTimer = setTimeout(() => {
            this.viewerDisconnectTimer = null;
            if (this.viewerPc && this.viewerPc.connectionState !== 'connected' && this.sessionId) {
              this.callbacks.onError(
                'انقطع الاتصال المباشر بين الجهازين. تحقق من الإنترنت ثم أعد المحاولة.',
              );
              void this.stopSession(true);
            }
          }, 10_000);
        }
      } else if (action === 'failed') {
        this.clearViewerTimers();
        if (this.sessionId && !this.stopping) {
          this.callbacks.onError(
            'تعذر إنشاء اتصال مباشر (P2P) مع الجهاز المضيف. تأكد من استقرار الشبكة أو إيقاف VPN ثم أعد المحاولة.',
          );
          void this.stopSession(true);
        }
      } else if (action === 'closed') {
        this.clearViewerTimers();
        if (!this.stopping) {
          this.callbacks.onStatusChange('ended');
        }
      }
    };
  }

  private listenAsViewer(sessionId: string, peerId: string): void {
    this.sessionUnsub = onSnapshot(
      doc(db, 'sessions', sessionId),
      (snap) => {
        if (!snap.exists()) return;
        const data = snap.data() as RemoteSessionRecord;
        this.allowControl = data.allowControl;
        this.allowFiles = data.allowFiles;
        if (data.status === 'ended') {
          void this.stopSession(false);
        }
      },
      (err) => {
        if (!this.sessionId || this.stopping) return;
        console.warn('Viewer session watch error:', err);
      },
    );

    const peerRef = doc(db, 'sessions', sessionId, 'peers', peerId);
    this.viewerPeerUnsub = onSnapshot(
      peerRef,
      (snap) => {
        if (!snap.exists()) return;
        const peer = snap.data() as SessionPeerRecord;
        this.viewerAllowMouse = peer.allowMouse;
        this.viewerAllowKeyboard = peer.allowKeyboard;
        this.allowFiles = peer.allowFiles;
        this.callbacks.onViewerPermissionsChange?.({
          allowMouse: peer.allowMouse,
          allowKeyboard: peer.allowKeyboard,
          allowFiles: peer.allowFiles,
        });

        if (peer.status === 'ended') {
          void this.stopSession(false);
          return;
        }

        if (peer.offerSdp && !this.viewerRemoteDescriptionSet && this.viewerPc) {
          const normalizedOfferSdp = normalizeSdp(peer.offerSdp);
          if (!normalizedOfferSdp) return;
          this.viewerRemoteDescriptionSet = true;

          void (async () => {
            if (!this.viewerPc) return;
            await this.viewerPc.setRemoteDescription(
              new RTCSessionDescription({ type: 'offer', sdp: normalizedOfferSdp }),
            );
            await this.flushViewerPendingCandidates();
            const answer = await this.viewerPc.createAnswer();
            await this.viewerPc.setLocalDescription(answer);
            await updateDoc(peerRef, {
              answerSdp: normalizeSdp(answer.sdp || ''),
              status: 'answering',
              updatedAt: serverTimestamp(),
            });
          })().catch((err) => {
            this.callbacks.onError(
              `تعذر الرد على دعوة الاتصال: ${err instanceof Error ? err.message : String(err)}`,
            );
            void this.stopSession(true);
          });
        }
      },
      (error) => {
        if (!this.sessionId || this.stopping) return;
        console.warn('Viewer peer listener error:', error);
        this.callbacks.onError(
          error instanceof Error ? error.message : 'تعذر مزامنة حالة الاتصال مع المضيف.',
        );
      },
    );

    const candQuery = query(
      collection(db, 'sessions', sessionId, 'peers', peerId, 'candidates'),
      where('role', '==', 'host'),
      limit(100),
    );
    this.viewerCandidatesUnsub = onSnapshot(
      candQuery,
      (snapshot) => {
        snapshot.docChanges().forEach((change) => {
          if (change.type !== 'added') return;
          if (this.viewerProcessedCandidates.has(change.doc.id)) return;
          this.viewerProcessedCandidates.add(change.doc.id);

          const c = change.doc.data();
          const iceInit: RTCIceCandidateInit = {
            candidate: c.candidate,
            sdpMid: c.sdpMid,
            sdpMLineIndex: c.sdpMLineIndex,
          };

          if (this.viewerRemoteDescriptionSet && this.viewerPc) {
            void this.viewerPc.addIceCandidate(new RTCIceCandidate(iceInit)).catch(() => {});
          } else {
            this.viewerPendingCandidates.push(iceInit);
          }
        });
      },
      (err) => {
        if (!this.sessionId || this.stopping) return;
        console.warn('Viewer candidates listener error:', err);
      },
    );
  }

  private async flushViewerPendingCandidates(): Promise<void> {
    if (!this.viewerPc) return;
    while (this.viewerPendingCandidates.length > 0) {
      const next = this.viewerPendingCandidates.shift();
      if (next) {
        await this.viewerPc.addIceCandidate(new RTCIceCandidate(next)).catch(() => {});
      }
    }
  }

  private wireViewerControlChannel(channel: RTCDataChannel): void {
    channel.onmessage = (evt) => {
      if (typeof evt.data !== 'string') return;
      try {
        const parsed = JSON.parse(evt.data) as RemoteControlEvent;
        if (parsed.type === 'controllers_sync') {
          this.callbacks.onPointersChange?.(parsed.controllers);
        } else {
          this.callbacks.onControlEventReceived?.(parsed);
        }
      } catch {
        // ignore
      }
    };
  }

  private wireViewerFileChannel(channel: RTCDataChannel): void {
    channel.binaryType = 'arraybuffer';
    channel.onopen = () => {
      const msg: FileChannelMessage = {
        type: 'shared_list',
        files: this.getSharedFilesPayload(),
      };
      try {
        channel.send(JSON.stringify(msg));
      } catch {
        // ignore
      }
    };

    channel.onmessage = (evt) => {
      if (typeof evt.data === 'string') {
        try {
          const msg = JSON.parse(evt.data) as FileChannelMessage;
          if (msg.type === 'shared_list') {
            this.callbacks.onRemoteSharedFiles(msg.files);
          } else if (msg.type === 'pull_request') {
            if (!this.allowFiles) return;
            const file = this.localSharedFiles.get(msg.fileId);
            if (file) {
              void this.sendFileOverChannel(channel, file, this.peerDeviceName);
            }
          } else if (msg.type === 'file_start') {
            if (!this.allowFiles) return;
            const started = this.createReceivingBuffer(msg);
            if (started) this.viewerReceivingFile = started;
          } else if (msg.type === 'file_complete' && this.viewerReceivingFile) {
            if (!this.allowFiles) {
              this.viewerReceivingFile = null;
              return;
            }
            this.finishReceivingBuffer(this.viewerReceivingFile, this.peerDeviceName);
            this.viewerReceivingFile = null;
          }
        } catch {
          // ignore
        }
      } else if (evt.data instanceof ArrayBuffer && this.viewerReceivingFile) {
        if (!this.allowFiles) {
          this.viewerReceivingFile = null;
          return;
        }
        const keep = this.appendChunkToReceivingBuffer(this.viewerReceivingFile, evt.data);
        if (!keep) {
          this.viewerReceivingFile = null;
        }
      }
    };
  }

  private clearViewerTimers(): void {
    if (this.viewerDisconnectTimer !== null) {
      clearTimeout(this.viewerDisconnectTimer);
      this.viewerDisconnectTimer = null;
    }
    if (this.viewerHandshakeTimer !== null) {
      clearTimeout(this.viewerHandshakeTimer);
      this.viewerHandshakeTimer = null;
    }
  }

  private armViewerHandshakeTimeout(): void {
    if (this.viewerHandshakeTimer !== null) {
      clearTimeout(this.viewerHandshakeTimer);
    }
    this.viewerHandshakeTimer = setTimeout(() => {
      if (!this.viewerPc || !this.sessionId) return;
      if (this.viewerPc.connectionState !== 'connected') {
        this.callbacks.onError(
          'تعذر إتمام الاتصال المباشر بين الجهازين. تأكد من استقرار الإنترنت أو إيقاف VPN ثم أعد المحاولة.',
        );
        void this.stopSession(true);
      }
    }, 25_000);
  }

  private publishIceCandidate(
    sessionId: string,
    peerId: string,
    role: 'host' | 'viewer',
    candidate: RTCIceCandidateInit,
  ): void {
    if (!this.myUid || !candidate.candidate) return;
    const candId = `c_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const candRef = doc(db, 'sessions', sessionId, 'peers', peerId, 'candidates', candId);

    void setDoc(candRef, {
      senderUid: this.myUid,
      role,
      candidate: sanitizeString(candidate.candidate, BLUEPRINT_LIMITS.CANDIDATE_MAX),
      sdpMid: sanitizeString(candidate.sdpMid || '0', 64),
      sdpMLineIndex: candidate.sdpMLineIndex ?? 0,
      createdAt: serverTimestamp(),
    }).catch((err) => {
      console.warn('ICE candidate write skipped:', err);
    });
  }

  private createReceivingBuffer(
    msg: Extract<FileChannelMessage, { type: 'file_start' }>,
  ): ReceivingFileBuffer | null {
    const declaredSize = Number(msg.fileSize);
    if (!Number.isFinite(declaredSize) || declaredSize < 0 || declaredSize > MAX_RECEIVE_FILE_BYTES) {
      this.callbacks.onError('تم رفض ملف وارد لتجاوزه الحد الآمن للحجم (250 MB).');
      return null;
    }
    const cleanName = sanitizeString(msg.fileName || 'received_file', BLUEPRINT_LIMITS.FILE_NAME_MAX);
    const cleanMime = sanitizeString(msg.mimeType || 'application/octet-stream', BLUEPRINT_LIMITS.MIME_TYPE_MAX);
    const cleanTransferId = sanitizeId(msg.transferId || `rx_${Date.now()}`, 64);

    this.callbacks.onTransferUpdate({
      transferId: cleanTransferId,
      fileName: cleanName,
      fileSize: declaredSize,
      transferredBytes: 0,
      direction: 'received',
      status: 'in_progress',
      speedBytesPerSec: 0,
    });

    return {
      transferId: cleanTransferId,
      fileName: cleanName,
      fileSize: declaredSize,
      mimeType: cleanMime,
      chunks: [],
      receivedBytes: 0,
      startedAt: Date.now(),
    };
  }

  private appendChunkToReceivingBuffer(buf: ReceivingFileBuffer, data: ArrayBuffer): boolean {
    const chunk = new Uint8Array(data);
    if (buf.receivedBytes + chunk.byteLength > MAX_RECEIVE_FILE_BYTES) {
      this.callbacks.onTransferUpdate({
        transferId: buf.transferId,
        fileName: buf.fileName,
        fileSize: buf.fileSize,
        transferredBytes: buf.receivedBytes,
        direction: 'received',
        status: 'failed',
        speedBytesPerSec: 0,
      });
      this.callbacks.onError('تم إيقاف استقبال الملف لتجاوزه الحد الآمن للحجم (250 MB).');
      return false;
    }
    buf.chunks.push(chunk);
    buf.receivedBytes += chunk.byteLength;
    const elapsed = Math.max(0.1, (Date.now() - buf.startedAt) / 1000);
    this.callbacks.onTransferUpdate({
      transferId: buf.transferId,
      fileName: buf.fileName,
      fileSize: buf.fileSize,
      transferredBytes: buf.receivedBytes,
      direction: 'received',
      status: 'in_progress',
      speedBytesPerSec: buf.receivedBytes / elapsed,
    });
    return true;
  }

  private finishReceivingBuffer(buf: ReceivingFileBuffer, senderName: string): void {
    const blob = new Blob(buf.chunks as BlobPart[], { type: buf.mimeType });
    void saveReceivedBlob(buf.fileName, blob);

    const elapsed = Math.max(0.1, (Date.now() - buf.startedAt) / 1000);
    this.callbacks.onTransferUpdate({
      transferId: buf.transferId,
      fileName: buf.fileName,
      fileSize: buf.fileSize,
      transferredBytes: buf.fileSize,
      direction: 'received',
      status: 'completed',
      speedBytesPerSec: buf.fileSize / elapsed,
    });

    if (this.sessionId) {
      this.callbacks.onTransferCompleted({
        fileName: buf.fileName,
        fileSize: buf.fileSize,
        mimeType: buf.mimeType,
        direction: 'received',
        peerDeviceName: senderName,
        sessionId: this.sessionId,
      });
    }
  }

  public sendControlEvent(event: RemoteControlEvent): void {
    if (this.role !== 'viewer') return;
    if (!this.viewerControlChannel || this.viewerControlChannel.readyState !== 'open') return;
    if (
      (event.type === 'move' ||
        event.type === 'mousedown' ||
        event.type === 'mouseup' ||
        event.type === 'click' ||
        event.type === 'scroll') &&
      !this.viewerAllowMouse
    ) {
      return;
    }
    if (
      (event.type === 'key' ||
        event.type === 'text' ||
        event.type === 'android_nav' ||
        event.type === 'windows_shortcut') &&
      !this.viewerAllowKeyboard
    ) {
      return;
    }

    const tagged: RemoteControlEvent =
      event.type === 'controllers_sync'
        ? event
        : { ...event, controllerId: this.myPeerId || undefined };
    this.viewerControlChannel.send(JSON.stringify(tagged));
  }

  public requestPullFile(fileId: string): void {
    const channel =
      this.role === 'host'
        ? Array.from(this.hostPeers.values()).find((p) => p.fileChannel.readyState === 'open')?.fileChannel
        : this.viewerFileChannel;

    if (!channel || channel.readyState !== 'open') {
      this.callbacks.onError('قناة نقل الملفات غير متصلة بعد.');
      return;
    }
    const msg: FileChannelMessage = { type: 'pull_request', fileId };
    channel.send(JSON.stringify(msg));
  }

  public async sendFile(file: File, targetPeerId?: string): Promise<void> {
    if (this.role === 'host') {
      const target = targetPeerId
        ? this.hostPeers.get(targetPeerId)
        : Array.from(this.hostPeers.values()).find((p) => p.fileChannel.readyState === 'open');
      if (!target || target.fileChannel.readyState !== 'open') {
        throw new Error('قناة نقل الملفات غير متصلة. انتظر اتصال جهاز واحد على الأقل.');
      }
      await this.sendFileOverChannel(target.fileChannel, file, target.deviceName);
      return;
    }

    if (!this.viewerFileChannel || this.viewerFileChannel.readyState !== 'open') {
      throw new Error('قناة نقل الملفات غير متصلة. اتصل بجهاز أولاً.');
    }
    await this.sendFileOverChannel(this.viewerFileChannel, file, this.peerDeviceName);
  }

  private async sendFileOverChannel(
    channel: RTCDataChannel,
    file: File,
    receiverName: string,
  ): Promise<void> {
    if (channel.readyState !== 'open') {
      throw new Error('قناة نقل الملفات غير متصلة.');
    }

    const transferId = `tx_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const safeName = sanitizeString(file.name, BLUEPRINT_LIMITS.FILE_NAME_MAX);
    const safeMime = sanitizeString(file.type || 'application/octet-stream', BLUEPRINT_LIMITS.MIME_TYPE_MAX);
    const startedAt = Date.now();

    const startMsg: FileChannelMessage = {
      type: 'file_start',
      transferId,
      fileName: safeName,
      fileSize: file.size,
      mimeType: safeMime,
    };
    channel.send(JSON.stringify(startMsg));

    this.callbacks.onTransferUpdate({
      transferId,
      fileName: safeName,
      fileSize: file.size,
      transferredBytes: 0,
      direction: 'sent',
      status: 'in_progress',
      speedBytesPerSec: 0,
    });

    const buffer = await file.arrayBuffer();
    let offset = 0;

    while (offset < buffer.byteLength) {
      if (channel.readyState !== 'open') {
        this.callbacks.onTransferUpdate({
          transferId,
          fileName: safeName,
          fileSize: file.size,
          transferredBytes: offset,
          direction: 'sent',
          status: 'failed',
          speedBytesPerSec: 0,
        });
        throw new Error('انقطع الاتصال أثناء نقل الملف.');
      }

      if (channel.bufferedAmount > 4 * 1024 * 1024) {
        await new Promise((resolve) => window.setTimeout(resolve, 25));
        continue;
      }

      const end = Math.min(offset + FILE_CHUNK_SIZE, buffer.byteLength);
      channel.send(buffer.slice(offset, end));
      offset = end;

      const elapsed = Math.max(0.1, (Date.now() - startedAt) / 1000);
      this.callbacks.onTransferUpdate({
        transferId,
        fileName: safeName,
        fileSize: file.size,
        transferredBytes: offset,
        direction: 'sent',
        status: 'in_progress',
        speedBytesPerSec: offset / elapsed,
      });
    }

    const doneMsg: FileChannelMessage = { type: 'file_complete', transferId };
    channel.send(JSON.stringify(doneMsg));

    const totalElapsed = Math.max(0.1, (Date.now() - startedAt) / 1000);
    this.callbacks.onTransferUpdate({
      transferId,
      fileName: safeName,
      fileSize: file.size,
      transferredBytes: file.size,
      direction: 'sent',
      status: 'completed',
      speedBytesPerSec: file.size / totalElapsed,
    });

    if (this.sessionId) {
      this.callbacks.onTransferCompleted({
        fileName: safeName,
        fileSize: file.size,
        mimeType: safeMime,
        direction: 'sent',
        peerDeviceName: receiverName,
        sessionId: this.sessionId,
      });
    }
  }

  public async stopSession(notifyFirestore = true): Promise<void> {
    if (this.stopping) return;
    this.stopping = true;

    try {
      const activeId = this.sessionId;
      const activeRole = this.role;
      const activePeerId = this.myPeerId;

      this.sessionId = null;
      this.role = null;
      this.myPeerId = null;

      if (this.pendingPointerSyncTimer) {
        clearTimeout(this.pendingPointerSyncTimer);
        this.pendingPointerSyncTimer = null;
      }

      if (this.sessionUnsub) {
        this.sessionUnsub();
        this.sessionUnsub = null;
      }
      if (this.peersCollectionUnsub) {
        this.peersCollectionUnsub();
        this.peersCollectionUnsub = null;
      }

      // Tear down all host peer connections
      const peerIds = Array.from(this.hostPeers.keys());
      peerIds.forEach((pid) => this.teardownHostPeer(pid));
      this.coordinator.clear();

      // Tear down viewer peer connection
      this.clearViewerTimers();
      this.viewerRemoteDescriptionSet = false;
      this.viewerPendingCandidates = [];
      this.viewerIceBuffer.reset();
      this.viewerProcessedCandidates.clear();
      this.viewerReceivingFile = null;

      if (this.viewerPeerUnsub) {
        this.viewerPeerUnsub();
        this.viewerPeerUnsub = null;
      }
      if (this.viewerCandidatesUnsub) {
        this.viewerCandidatesUnsub();
        this.viewerCandidatesUnsub = null;
      }
      if (this.viewerControlChannel) {
        try {
          this.viewerControlChannel.close();
        } catch {
          // ignore
        }
        this.viewerControlChannel = null;
      }
      if (this.viewerFileChannel) {
        try {
          this.viewerFileChannel.close();
        } catch {
          // ignore
        }
        this.viewerFileChannel = null;
      }
      if (this.viewerPc) {
        try {
          this.viewerPc.close();
        } catch {
          // ignore
        }
        this.viewerPc = null;
      }

      if (this.localStream) {
        this.localStream.getTracks().forEach((t) => t.stop());
        this.localStream = null;
      }

      this.callbacks.onRemoteStream(null);
      this.callbacks.onRemoteSharedFiles([]);
      this.callbacks.onPointersChange?.([]);
      this.callbacks.onControllersChange?.([]);
      this.callbacks.onStatusChange('idle');

      if (notifyFirestore && activeId) {
        if (activeRole === 'host') {
          try {
            await updateDoc(doc(db, 'sessions', activeId), {
              status: 'ended',
              updatedAt: serverTimestamp(),
            });
          } catch {
            // already ended
          }
        } else if (activeRole === 'viewer' && activePeerId) {
          try {
            await updateDoc(doc(db, 'sessions', activeId, 'peers', activePeerId), {
              status: 'ended',
              updatedAt: serverTimestamp(),
            });
          } catch {
            // already ended
          }
        }
      }
    } finally {
      this.stopping = false;
    }
  }
}
