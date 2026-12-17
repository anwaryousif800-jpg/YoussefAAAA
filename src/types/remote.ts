import type { Timestamp } from 'firebase/firestore';

export type PlatformType = 'android' | 'windows' | 'web';

export type DeviceStatus = 'online' | 'busy' | 'offline';

export type SessionStatus = 'waiting' | 'connecting' | 'connected' | 'ended';

export type SessionPeerStatus = 'requesting' | 'offering' | 'answering' | 'connected' | 'ended';

export interface UserProfile {
  uid: string;
  displayName: string;
  email: string;
  photoURL: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface DeviceRecord {
  deviceId: string;
  ownerUid: string;
  name: string;
  platform: PlatformType;
  pairingCode: string;
  status: DeviceStatus;
  screenResolution: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface RemoteSessionRecord {
  sessionId: string;
  hostUid: string;
  hostDeviceId: string;
  hostDeviceName: string;
  hostPlatform: PlatformType;
  viewerUid: string;
  viewerDeviceId: string;
  viewerDeviceName: string;
  status: SessionStatus;
  offerSdp: string;
  answerSdp: string;
  allowControl: boolean;
  allowFiles: boolean;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface SessionPeerRecord {
  peerId: string;
  sessionId: string;
  hostUid: string;
  viewerUid: string;
  viewerDeviceId: string;
  viewerDeviceName: string;
  viewerPlatform: PlatformType;
  cursorColor: string;
  status: SessionPeerStatus;
  offerSdp: string;
  answerSdp: string;
  allowMouse: boolean;
  allowKeyboard: boolean;
  allowFiles: boolean;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface ConnectedControllerInfo {
  peerId: string;
  deviceId: string;
  deviceName: string;
  platform: PlatformType;
  color: string;
  status: 'connecting' | 'connected';
  allowMouse: boolean;
  allowKeyboard: boolean;
  allowFiles: boolean;
  lastX: number;
  lastY: number;
  lastFocusX: number | null;
  lastFocusY: number | null;
  lastActiveAt: number;
}

export interface FileTransferRecord {
  id: string;
  ownerUid: string;
  sessionId: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  direction: 'sent' | 'received';
  peerDeviceName: string;
  status: 'completed' | 'failed';
  createdAt?: Timestamp | null;
}

export interface SharedFileItem {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  lastModified: number;
}

export interface RemotePointerVisual {
  controllerId: string;
  controllerName: string;
  controllerColor: string;
  x: number;
  y: number;
  kind: 'move' | 'click' | 'right' | 'double' | 'down' | 'up';
  timestamp: number;
}

export type RemoteControlEvent =
  | { type: 'move'; x: number; y: number; controllerId?: string }
  | { type: 'mousedown'; x: number; y: number; button: 'left' | 'right'; controllerId?: string }
  | { type: 'mouseup'; x: number; y: number; button: 'left' | 'right'; controllerId?: string }
  | { type: 'click'; x: number; y: number; button: 'left' | 'right' | 'double'; controllerId?: string }
  | { type: 'scroll'; x?: number; y?: number; deltaX: number; deltaY: number; controllerId?: string }
  | {
      type: 'key';
      key: string;
      code?: string;
      ctrl?: boolean;
      alt?: boolean;
      shift?: boolean;
      meta?: boolean;
      controllerId?: string;
    }
  | { type: 'text'; text: string; controllerId?: string }
  | { type: 'android_nav'; action: 'back' | 'home' | 'recents'; controllerId?: string }
  | {
      type: 'windows_shortcut';
      action: 'win' | 'alt_tab' | 'copy' | 'paste' | 'esc' | 'task_manager' | 'show_desktop';
      controllerId?: string;
    }
  | { type: 'controllers_sync'; controllers: RemotePointerVisual[]; myControllerId?: string };

export interface ActiveFileTransfer {
  transferId: string;
  fileName: string;
  fileSize: number;
  transferredBytes: number;
  direction: 'sent' | 'received';
  status: 'in_progress' | 'completed' | 'failed';
  speedBytesPerSec: number;
}

export interface SystemControlStatus {
  systemWide: boolean;
  platform: PlatformType;
  needsAccessibility: boolean;
}
