import type { Timestamp } from 'firebase/firestore';

export type PlatformType = 'android' | 'windows' | 'web';

export type DeviceStatus = 'online' | 'busy' | 'offline';

export type SessionStatus = 'waiting' | 'connecting' | 'connected' | 'ended';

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

export type RemoteControlEvent =
  | { type: 'move'; x: number; y: number }
  | { type: 'click'; x: number; y: number; button: 'left' | 'right' | 'double' }
  | { type: 'scroll'; deltaX: number; deltaY: number }
  | { type: 'key'; key: string; code?: string; ctrl?: boolean; alt?: boolean; meta?: boolean }
  | { type: 'text'; text: string }
  | { type: 'android_nav'; action: 'back' | 'home' | 'recents' }
  | { type: 'windows_shortcut'; action: 'win' | 'alt_tab' | 'copy' | 'paste' | 'esc' | 'task_manager' };

export interface ActiveFileTransfer {
  transferId: string;
  fileName: string;
  fileSize: number;
  transferredBytes: number;
  direction: 'sent' | 'received';
  status: 'in_progress' | 'completed' | 'failed';
  speedBytesPerSec: number;
}

export interface RemotePointerVisual {
  x: number;
  y: number;
  kind: 'move' | 'click' | 'right' | 'double';
  timestamp: number;
}
