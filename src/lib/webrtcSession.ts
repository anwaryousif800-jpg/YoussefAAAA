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
import { dispatchNativeControlEvent, saveReceivedBlob } from './nativeBridge';
import type {
  ActiveFileTransfer,
  PlatformType,
  RemoteControlEvent,
  RemoteSessionRecord,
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

/**
 * Buffers local ICE candidates until the Firestore /sessions/{sessionId} document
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

export interface SessionEngineCallbacks {
  onStatusChange: (status: 'idle' | 'waiting' | 'connecting' | 'connected' | 'ended') => void;
  onRemoteStream: (stream: MediaStream | null) => void;
  onControlEventReceived?: (event: RemoteControlEvent) => void;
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
  private pc: RTCPeerConnection | null = null;
  private controlChannel: RTCDataChannel | null = null;
  private fileChannel: RTCDataChannel | null = null;
  private localStream: MediaStream | null = null;
  private sessionUnsub: Unsubscribe | null = null;
  private candidatesUnsub: Unsubscribe | null = null;
  private processedCandidates = new Set<string>();
  private remoteDescriptionSet = false;
  private pendingRemoteCandidates: RTCIceCandidateInit[] = [];
  private localIceBuffer = new LocalIceCandidateBuffer();
  private disconnectRecoveryTimer: ReturnType<typeof setTimeout> | null = null;
  private handshakeTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
  private stopping = false;

  private role: 'host' | 'viewer' | null = null;
  private sessionId: string | null = null;
  private myUid: string | null = null;
  private peerDeviceName = 'جهاز بعيد';
  private allowControl = true;
  private allowFiles = true;

  // Shared local files map for remote "Pull File" (سحب الملفات)
  private localSharedFiles = new Map<string, File>();

  // Incoming binary file receiver state
  private receivingFile: {
    transferId: string;
    fileName: string;
    fileSize: number;
    mimeType: string;
    chunks: Uint8Array[];
    receivedBytes: number;
    startedAt: number;
  } | null = null;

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

  public setPermissions(allowControl: boolean, allowFiles: boolean): void {
    this.allowControl = allowControl;
    this.allowFiles = allowFiles;
  }

  /**
   * Registers local files on this device so the remote peer can browse & pull them on demand.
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

  private broadcastSharedFilesList(): void {
    if (!this.fileChannel || this.fileChannel.readyState !== 'open') return;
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
    const msg: FileChannelMessage = { type: 'shared_list', files };
    this.fileChannel.send(JSON.stringify(msg));
  }

  /**
   * Starts hosting the local screen and creates a Firestore signaling session.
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

    this.pc = new RTCPeerConnection(RTC_CONFIG);
    this.wirePeerConnectionEvents();

    // Attach video tracks from screen capture
    params.stream.getTracks().forEach((track) => {
      this.pc?.addTrack(track, params.stream);
      track.onended = () => {
        void this.stopSession(true);
      };
    });

    // Create Control & File DataChannels on Host side
    this.controlChannel = this.pc.createDataChannel('control', { ordered: true });
    this.wireControlChannel(this.controlChannel);

    this.fileChannel = this.pc.createDataChannel('files', { ordered: true });
    this.wireFileChannel(this.fileChannel);

    const offer = await this.pc.createOffer({
      offerToReceiveAudio: false,
      offerToReceiveVideo: false,
    });
    await this.pc.setLocalDescription(offer);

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
        offerSdp: normalizeSdp(offer.sdp || ''),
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

    this.localIceBuffer.markReadyAndFlush((cand) => {
      this.publishLocalIceCandidate(cand);
    });
    this.callbacks.onStatusChange('waiting');
    this.listenToSessionAndCandidates(sessionId, 'host');
    return sessionId;
  }

  /**
   * Joins an existing remote session as Viewer/Controller by session code.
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
    if (data.status !== 'waiting') {
      throw new Error('هذه الجلسة متصلة بجهاز آخر حالياً.');
    }
    if (!data.offerSdp) {
      throw new Error('الجلسة لم تكتمل تهيئتها بعد. انتظر ثانية ثم أعد المحاولة.');
    }

    this.role = 'viewer';
    this.myUid = params.uid;
    this.sessionId = normalizedId;
    this.peerDeviceName = data.hostDeviceName;
    this.allowControl = data.allowControl;
    this.allowFiles = data.allowFiles;
    this.callbacks.onPeerInfoChange?.(data.hostDeviceName, data.hostPlatform);

    this.pc = new RTCPeerConnection(RTC_CONFIG);
    this.wirePeerConnectionEvents();

    this.pc.ondatachannel = (event) => {
      if (event.channel.label === 'control') {
        this.controlChannel = event.channel;
        this.wireControlChannel(event.channel);
      } else if (event.channel.label === 'files') {
        this.fileChannel = event.channel;
        this.wireFileChannel(event.channel);
      }
    };

    const normalizedOfferSdp = normalizeSdp(data.offerSdp);
    if (!normalizedOfferSdp) {
      throw new Error('بيانات الجلسة غير مكتملة. أعد بدء مشاركة الشاشة على الجهاز الآخر.');
    }

    try {
      await this.pc.setRemoteDescription(
        new RTCSessionDescription({ type: 'offer', sdp: normalizedOfferSdp }),
      );
    } catch {
      await this.stopSession(false);
      throw new Error(
        'تعذر قراءة جلسة الجهاز الآخر. أوقف مشاركة الشاشة على الجهاز الآخر ثم أعد تفعيلها لإنشاء رمز جديد.',
      );
    }
    this.remoteDescriptionSet = true;

    const answer = await this.pc.createAnswer();
    await this.pc.setLocalDescription(answer);

    const safeViewerName =
      sanitizeString(params.deviceName || 'جهاز GlassDesk', BLUEPRINT_LIMITS.DEVICE_NAME_MAX) ||
      'جهاز GlassDesk';

    try {
      await updateDoc(sessionRef, {
        viewerUid: params.uid,
        viewerDeviceId: sanitizeId(params.deviceId, BLUEPRINT_LIMITS.DEVICE_ID_MAX),
        viewerDeviceName: safeViewerName,
        status: 'connecting',
        answerSdp: normalizeSdp(answer.sdp || ''),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      await this.stopSession(false);
      handleFirestoreError(err, OperationType.UPDATE, `sessions/${normalizedId}`);
    }

    this.localIceBuffer.markReadyAndFlush((cand) => {
      this.publishLocalIceCandidate(cand);
    });
    this.callbacks.onStatusChange('connecting');
    this.armHandshakeTimeout();
    this.listenToSessionAndCandidates(normalizedId, 'viewer');
    return data;
  }

  private publishLocalIceCandidate(candidate: RTCIceCandidateInit): void {
    if (!this.sessionId || !this.myUid || !this.role || !candidate.candidate) return;
    const candId = `c_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const candRef = doc(db, 'sessions', this.sessionId, 'candidates', candId);

    void setDoc(candRef, {
      senderUid: this.myUid,
      role: this.role,
      candidate: sanitizeString(candidate.candidate, BLUEPRINT_LIMITS.CANDIDATE_MAX),
      sdpMid: sanitizeString(candidate.sdpMid || '0', 64),
      sdpMLineIndex: candidate.sdpMLineIndex ?? 0,
      createdAt: serverTimestamp(),
    }).catch((err) => {
      console.warn('ICE candidate write skipped:', err);
    });
  }

  private clearConnectionTimers(): void {
    if (this.disconnectRecoveryTimer !== null) {
      clearTimeout(this.disconnectRecoveryTimer);
      this.disconnectRecoveryTimer = null;
    }
    if (this.handshakeTimeoutTimer !== null) {
      clearTimeout(this.handshakeTimeoutTimer);
      this.handshakeTimeoutTimer = null;
    }
  }

  private armHandshakeTimeout(): void {
    if (this.handshakeTimeoutTimer !== null) {
      clearTimeout(this.handshakeTimeoutTimer);
    }
    this.handshakeTimeoutTimer = setTimeout(() => {
      if (!this.pc || !this.sessionId) return;
      if (this.pc.connectionState !== 'connected') {
        this.callbacks.onError(
          'تعذر إتمام الاتصال المباشر بين الجهازين. تأكد من استقرار الإنترنت أو إيقاف VPN ثم أعد المحاولة.',
        );
        void this.stopSession(true);
      }
    }, 25_000);
  }

  private wirePeerConnectionEvents(): void {
    if (!this.pc) return;

    this.pc.onicecandidate = (event) => {
      if (!event.candidate || !this.sessionId || !this.myUid || !this.role) return;
      const candStr = event.candidate.candidate;
      if (!candStr) return;

      const candInit: RTCIceCandidateInit =
        typeof event.candidate.toJSON === 'function'
          ? event.candidate.toJSON()
          : {
              candidate: candStr,
              sdpMid: event.candidate.sdpMid ?? '0',
              sdpMLineIndex: event.candidate.sdpMLineIndex ?? 0,
            };

      this.localIceBuffer.enqueueOrDeliver(candInit, (cand) => {
        this.publishLocalIceCandidate(cand);
      });
    };

    this.pc.ontrack = (event) => {
      const remoteStream =
        event.streams[0] ?? (event.track ? new MediaStream([event.track]) : null);
      if (remoteStream) {
        this.callbacks.onRemoteStream(remoteStream);
      }
    };

    this.pc.onconnectionstatechange = () => {
      const action = classifyPeerConnectionState(this.pc?.connectionState);
      if (action === 'connected') {
        this.clearConnectionTimers();
        this.callbacks.onStatusChange('connected');
        if (this.sessionId && this.role === 'host') {
          void updateDoc(doc(db, 'sessions', this.sessionId), {
            status: 'connected',
            updatedAt: serverTimestamp(),
          }).catch(() => {});
        }
      } else if (action === 'recover') {
        if (this.role === 'host' && typeof this.pc?.restartIce === 'function') {
          try {
            this.pc.restartIce();
          } catch {
            // ignore
          }
        }
        if (this.disconnectRecoveryTimer === null) {
          this.disconnectRecoveryTimer = setTimeout(() => {
            this.disconnectRecoveryTimer = null;
            if (this.pc && this.pc.connectionState !== 'connected' && this.sessionId) {
              this.callbacks.onError(
                'انقطع الاتصال المباشر بين الجهازين. تحقق من الإنترنت ثم أعد المحاولة.',
              );
              void this.stopSession(true);
            }
          }, 10_000);
        }
      } else if (action === 'failed') {
        this.clearConnectionTimers();
        if (this.sessionId && !this.stopping) {
          this.callbacks.onError(
            'تعذر إنشاء اتصال مباشر (P2P) بين الجهازين. تأكد من استقرار الشبكة أو إيقاف VPN ثم أعد المحاولة.',
          );
          void this.stopSession(true);
        }
      } else if (action === 'closed') {
        this.clearConnectionTimers();
        if (!this.stopping) {
          this.callbacks.onStatusChange('ended');
        }
      }
    };
  }

  private listenToSessionAndCandidates(sessionId: string, myRole: 'host' | 'viewer'): void {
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
          return;
        }

        if (myRole === 'host') {
          if (data.viewerDeviceName) {
            this.peerDeviceName = data.viewerDeviceName;
            this.callbacks.onPeerInfoChange?.(data.viewerDeviceName);
          }
          if (data.answerSdp && !this.remoteDescriptionSet && this.pc) {
            const normalizedAnswerSdp = normalizeSdp(data.answerSdp);
            if (!normalizedAnswerSdp) return;
            this.remoteDescriptionSet = true;
            this.callbacks.onStatusChange('connecting');
            this.armHandshakeTimeout();
            void this.pc
              .setRemoteDescription(
                new RTCSessionDescription({ type: 'answer', sdp: normalizedAnswerSdp }),
              )
              .then(() => this.flushPendingCandidates())
              .catch((err) => {
                this.callbacks.onError(`تعذر إتمام المصافحة: ${err instanceof Error ? err.message : String(err)}`);
              });
          }
        }
      },
      (error) => {
        if (!this.sessionId || this.stopping) return;
        console.warn('Session listener error:', error);
        this.callbacks.onError(
          error instanceof Error ? error.message : 'تعذر مزامنة حالة الجلسة مع الخادم.',
        );
      },
    );

    const otherRole = myRole === 'host' ? 'viewer' : 'host';
    const candQuery = query(
      collection(db, 'sessions', sessionId, 'candidates'),
      where('role', '==', otherRole),
      limit(100),
    );

    this.candidatesUnsub = onSnapshot(
      candQuery,
      (snapshot) => {
        snapshot.docChanges().forEach((change) => {
          if (change.type !== 'added') return;
          if (this.processedCandidates.has(change.doc.id)) return;
          this.processedCandidates.add(change.doc.id);

          const c = change.doc.data();
          const iceInit: RTCIceCandidateInit = {
            candidate: c.candidate,
            sdpMid: c.sdpMid,
            sdpMLineIndex: c.sdpMLineIndex,
          };

          if (this.remoteDescriptionSet && this.pc) {
            void this.pc.addIceCandidate(new RTCIceCandidate(iceInit)).catch(() => {});
          } else {
            this.pendingRemoteCandidates.push(iceInit);
          }
        });
      },
      (error) => {
        if (!this.sessionId || this.stopping) return;
        console.warn('Candidates listener error:', error);
      },
    );
  }

  private async flushPendingCandidates(): Promise<void> {
    if (!this.pc) return;
    while (this.pendingRemoteCandidates.length > 0) {
      const next = this.pendingRemoteCandidates.shift();
      if (next) {
        await this.pc.addIceCandidate(new RTCIceCandidate(next)).catch(() => {});
      }
    }
  }

  private wireControlChannel(channel: RTCDataChannel): void {
    channel.onmessage = (evt) => {
      if (typeof evt.data !== 'string') return;
      if (!this.allowControl) return;
      try {
        const parsed = JSON.parse(evt.data) as RemoteControlEvent;
        this.callbacks.onControlEventReceived?.(parsed);
        void dispatchNativeControlEvent(parsed);
      } catch {
        // Ignore malformed control packets
      }
    };
  }

  private wireFileChannel(channel: RTCDataChannel): void {
    channel.binaryType = 'arraybuffer';
    channel.onopen = () => {
      this.broadcastSharedFilesList();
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
              void this.sendFile(file);
            }
          } else if (msg.type === 'file_start') {
            if (!this.allowFiles) return;
            const declaredSize = Number(msg.fileSize);
            if (!Number.isFinite(declaredSize) || declaredSize < 0 || declaredSize > MAX_RECEIVE_FILE_BYTES) {
              this.callbacks.onError('تم رفض ملف وارد لتجاوزه الحد الآمن للحجم (250 MB).');
              return;
            }
            const cleanName = sanitizeString(msg.fileName || 'received_file', BLUEPRINT_LIMITS.FILE_NAME_MAX);
            const cleanMime = sanitizeString(msg.mimeType || 'application/octet-stream', BLUEPRINT_LIMITS.MIME_TYPE_MAX);
            const cleanTransferId = sanitizeId(msg.transferId || `rx_${Date.now()}`, 64);
            this.receivingFile = {
              transferId: cleanTransferId,
              fileName: cleanName,
              fileSize: declaredSize,
              mimeType: cleanMime,
              chunks: [],
              receivedBytes: 0,
              startedAt: Date.now(),
            };
            this.callbacks.onTransferUpdate({
              transferId: cleanTransferId,
              fileName: cleanName,
              fileSize: declaredSize,
              transferredBytes: 0,
              direction: 'received',
              status: 'in_progress',
              speedBytesPerSec: 0,
            });
          } else if (msg.type === 'file_complete' && this.receivingFile) {
            if (!this.allowFiles) {
              this.receivingFile = null;
              return;
            }
            const done = this.receivingFile;
            this.receivingFile = null;
            const blob = new Blob(done.chunks as BlobPart[], { type: done.mimeType });
            void saveReceivedBlob(done.fileName, blob);

            const elapsed = Math.max(0.1, (Date.now() - done.startedAt) / 1000);
            this.callbacks.onTransferUpdate({
              transferId: done.transferId,
              fileName: done.fileName,
              fileSize: done.fileSize,
              transferredBytes: done.fileSize,
              direction: 'received',
              status: 'completed',
              speedBytesPerSec: done.fileSize / elapsed,
            });

            if (this.sessionId) {
              this.callbacks.onTransferCompleted({
                fileName: done.fileName,
                fileSize: done.fileSize,
                mimeType: done.mimeType,
                direction: 'received',
                peerDeviceName: this.peerDeviceName,
                sessionId: this.sessionId,
              });
            }
          }
        } catch {
          // Ignore malformed signaling message
        }
      } else if (evt.data instanceof ArrayBuffer && this.receivingFile) {
        if (!this.allowFiles) {
          this.receivingFile = null;
          return;
        }
        const chunk = new Uint8Array(evt.data);
        if (this.receivingFile.receivedBytes + chunk.byteLength > MAX_RECEIVE_FILE_BYTES) {
          const aborted = this.receivingFile;
          this.receivingFile = null;
          this.callbacks.onTransferUpdate({
            transferId: aborted.transferId,
            fileName: aborted.fileName,
            fileSize: aborted.fileSize,
            transferredBytes: aborted.receivedBytes,
            direction: 'received',
            status: 'failed',
            speedBytesPerSec: 0,
          });
          this.callbacks.onError('تم إيقاف استقبال الملف لتجاوزه الحد الآمن للحجم (250 MB).');
          return;
        }
        this.receivingFile.chunks.push(chunk);
        this.receivingFile.receivedBytes += chunk.byteLength;
        const elapsed = Math.max(0.1, (Date.now() - this.receivingFile.startedAt) / 1000);

        this.callbacks.onTransferUpdate({
          transferId: this.receivingFile.transferId,
          fileName: this.receivingFile.fileName,
          fileSize: this.receivingFile.fileSize,
          transferredBytes: this.receivingFile.receivedBytes,
          direction: 'received',
          status: 'in_progress',
          speedBytesPerSec: this.receivingFile.receivedBytes / elapsed,
        });
      }
    };
  }

  public sendControlEvent(event: RemoteControlEvent): void {
    if (!this.controlChannel || this.controlChannel.readyState !== 'open') return;
    this.controlChannel.send(JSON.stringify(event));
  }

  /**
   * Requests to PULL a file shared by the remote peer over P2P DataChannel.
   */
  public requestPullFile(fileId: string): void {
    if (!this.fileChannel || this.fileChannel.readyState !== 'open') {
      this.callbacks.onError('قناة نقل الملفات غير متصلة بعد.');
      return;
    }
    const msg: FileChannelMessage = { type: 'pull_request', fileId };
    this.fileChannel.send(JSON.stringify(msg));
  }

  /**
   * Sends a local file to the connected peer over WebRTC DataChannel in 48KB chunks with backpressure control.
   */
  public async sendFile(file: File): Promise<void> {
    if (!this.fileChannel || this.fileChannel.readyState !== 'open') {
      throw new Error('قناة نقل الملفات غير متصلة. اتصل بجهاز أولاً.');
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
    this.fileChannel.send(JSON.stringify(startMsg));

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
      if (!this.fileChannel || this.fileChannel.readyState !== 'open') {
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

      // Backpressure throttling for smooth high-speed transfer on Android/Windows
      if (this.fileChannel.bufferedAmount > 4 * 1024 * 1024) {
        await new Promise((resolve) => window.setTimeout(resolve, 25));
        continue;
      }

      const end = Math.min(offset + FILE_CHUNK_SIZE, buffer.byteLength);
      this.fileChannel.send(buffer.slice(offset, end));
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
    this.fileChannel.send(JSON.stringify(doneMsg));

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
        peerDeviceName: this.peerDeviceName,
        sessionId: this.sessionId,
      });
    }
  }

  public async stopSession(notifyFirestore = true): Promise<void> {
    if (this.stopping) return;
    this.stopping = true;

    try {
      this.clearConnectionTimers();
      const activeId = this.sessionId;
      this.sessionId = null;
      this.role = null;
      this.remoteDescriptionSet = false;
      this.pendingRemoteCandidates = [];
      this.localIceBuffer.reset();
      this.processedCandidates.clear();
      this.receivingFile = null;

      if (this.sessionUnsub) {
        this.sessionUnsub();
        this.sessionUnsub = null;
      }
      if (this.candidatesUnsub) {
        this.candidatesUnsub();
        this.candidatesUnsub = null;
      }

      if (this.controlChannel) {
        try {
          this.controlChannel.close();
        } catch {
          // ignore
        }
        this.controlChannel = null;
      }

      if (this.fileChannel) {
        try {
          this.fileChannel.close();
        } catch {
          // ignore
        }
        this.fileChannel = null;
      }

      if (this.localStream) {
        this.localStream.getTracks().forEach((t) => t.stop());
        this.localStream = null;
      }

      if (this.pc) {
        try {
          this.pc.close();
        } catch {
          // ignore
        }
        this.pc = null;
      }

      this.callbacks.onRemoteStream(null);
      this.callbacks.onRemoteSharedFiles([]);
      this.callbacks.onStatusChange('idle');

      if (notifyFirestore && activeId) {
        try {
          await updateDoc(doc(db, 'sessions', activeId), {
            status: 'ended',
            updatedAt: serverTimestamp(),
          });
        } catch {
          // Session may already be ended
        }
      }
    } finally {
      this.stopping = false;
    }
  }
}
