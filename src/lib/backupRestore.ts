import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  BLUEPRINT_LIMITS,
  db,
  handleFirestoreError,
  OperationType,
  sanitizeId,
  sanitizeString,
} from './firebase';
import { APP_RELEASE_VERSION } from './observability';
import type { DeviceRecord, FileTransferRecord, PlatformType } from '../types/remote';

export const BACKUP_SCHEMA_VERSION = 1;

export interface BackupDeviceSnapshot {
  deviceId: string;
  name: string;
  platform: PlatformType;
  pairingCode: string;
  screenResolution: string;
}

export interface BackupTransferSnapshot {
  id: string;
  sessionId: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  direction: 'sent' | 'received';
  peerDeviceName: string;
  status: 'completed' | 'failed';
}

export interface GlassDeskBackupPayload {
  schemaVersion: number;
  appVersion: string;
  exportedAt: string;
  ownerUid: string;
  profile: {
    displayName: string;
  };
  devices: BackupDeviceSnapshot[];
  transfers: BackupTransferSnapshot[];
}

export interface SignedGlassDeskBackup {
  payload: GlassDeskBackupPayload;
  checksumSha256: string;
}

export async function computePayloadChecksum(payload: GlassDeskBackupPayload): Promise<string> {
  const canonical = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(canonical);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function exportUserBackup(uid: string): Promise<SignedGlassDeskBackup> {
  let displayName = 'مستخدم GlassDesk';
  try {
    const profileSnap = await getDoc(doc(db, 'users', uid));
    if (profileSnap.exists()) {
      const data = profileSnap.data();
      if (typeof data.displayName === 'string') displayName = data.displayName;
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `users/${uid}`);
  }

  let devices: BackupDeviceSnapshot[] = [];
  try {
    const devSnap = await getDocs(
      query(collection(db, 'devices'), where('ownerUid', '==', uid), limit(25)),
    );
    devices = devSnap.docs.map((d) => {
      const data = d.data() as DeviceRecord;
      return {
        deviceId: data.deviceId,
        name: data.name,
        platform: data.platform,
        pairingCode: data.pairingCode,
        screenResolution: data.screenResolution,
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'devices');
  }

  let transfers: BackupTransferSnapshot[] = [];
  try {
    const trSnap = await getDocs(
      query(collection(db, 'transfers'), where('ownerUid', '==', uid), limit(50)),
    );
    transfers = trSnap.docs.map((d) => {
      const data = d.data() as Omit<FileTransferRecord, 'id'>;
      return {
        id: d.id,
        sessionId: data.sessionId,
        fileName: data.fileName,
        fileSize: data.fileSize,
        mimeType: data.mimeType,
        direction: data.direction,
        peerDeviceName: data.peerDeviceName,
        status: data.status,
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'transfers');
  }

  const payload: GlassDeskBackupPayload = {
    schemaVersion: BACKUP_SCHEMA_VERSION,
    appVersion: APP_RELEASE_VERSION,
    exportedAt: new Date().toISOString(),
    ownerUid: uid,
    profile: { displayName },
    devices,
    transfers,
  };

  const checksumSha256 = await computePayloadChecksum(payload);
  return { payload, checksumSha256 };
}

export function triggerBackupDownload(backup: SignedGlassDeskBackup): void {
  const dateStamp = new Date().toISOString().slice(0, 10);
  const blob = new Blob([JSON.stringify(backup, null, 2)], {
    type: 'application/json;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `glassdesk-backup-${dateStamp}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export interface BackupVerificationResult {
  valid: boolean;
  reason?: string;
  backup?: SignedGlassDeskBackup;
}

export async function verifyBackupJson(rawText: string): Promise<BackupVerificationResult> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { valid: false, reason: 'ملف النسخة الاحتياطية غير صالح (صيغة JSON تالفة).' };
  }

  if (!parsed || typeof parsed !== 'object') {
    return { valid: false, reason: 'بنية ملف النسخة الاحتياطية غير صحيحة.' };
  }

  const candidate = parsed as Partial<SignedGlassDeskBackup>;
  if (!candidate.payload || typeof candidate.checksumSha256 !== 'string') {
    return { valid: false, reason: 'الملف يفتقد إلى التوقيع الرقمي SHA-256 للتحقق من السلامة.' };
  }

  if (candidate.payload.schemaVersion !== BACKUP_SCHEMA_VERSION) {
    return {
      valid: false,
      reason: `إصدار النسخة الاحتياطية (${String(candidate.payload.schemaVersion)}) غير مدعوم.`,
    };
  }

  if (!Array.isArray(candidate.payload.devices) || !Array.isArray(candidate.payload.transfers)) {
    return { valid: false, reason: 'قائمة الأجهزة أو السجلات غير مكتملة داخل النسخة.' };
  }

  const recomputed = await computePayloadChecksum(candidate.payload);
  if (recomputed !== candidate.checksumSha256) {
    return {
      valid: false,
      reason: 'فشل التحقق من سلامة الملف (Checksum mismatch) — تم تعديل الملف أو تلفه.',
    };
  }

  return { valid: true, backup: candidate as SignedGlassDeskBackup };
}

export interface RestoreReport {
  mode: 'dry-run' | 'apply';
  devicesValidated: number;
  devicesRestored: number;
  transfersArchivedInBackup: number;
  checksumVerified: boolean;
}

/**
 * Restores user devices & profile metadata idempotently to Firestore (or runs a Dry-Run test).
 */
export async function restoreUserBackup(
  uid: string,
  backup: SignedGlassDeskBackup,
  mode: 'dry-run' | 'apply',
): Promise<RestoreReport> {
  const recomputed = await computePayloadChecksum(backup.payload);
  if (recomputed !== backup.checksumSha256) {
    throw new Error('فشل التحقق من بصمة SHA-256 للنسخة الاحتياطية.');
  }

  const validDevices = backup.payload.devices.filter(
    (d) =>
      BLUEPRINT_LIMITS.ID_PATTERN.test(d.deviceId) &&
      BLUEPRINT_LIMITS.PAIRING_CODE_PATTERN.test(d.pairingCode) &&
      ['android', 'windows', 'web'].includes(d.platform),
  );

  if (mode === 'dry-run') {
    return {
      mode: 'dry-run',
      devicesValidated: validDevices.length,
      devicesRestored: 0,
      transfersArchivedInBackup: backup.payload.transfers.length,
      checksumVerified: true,
    };
  }

  let restoredCount = 0;
  for (const dev of validDevices) {
    const safeDevId = sanitizeId(dev.deviceId, BLUEPRINT_LIMITS.DEVICE_ID_MAX);
    const devRef = doc(db, 'devices', safeDevId);
    try {
      const existing = await getDoc(devRef);
      const safeName = sanitizeString(dev.name, BLUEPRINT_LIMITS.DEVICE_NAME_MAX);
      const safeRes = sanitizeString(dev.screenResolution || '1920x1080', BLUEPRINT_LIMITS.SCREEN_RES_MAX);

      if (existing.exists()) {
        await updateDoc(devRef, {
          name: safeName,
          status: 'offline',
          screenResolution: safeRes,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(devRef, {
          deviceId: safeDevId,
          ownerUid: uid,
          name: safeName,
          platform: dev.platform,
          pairingCode: dev.pairingCode.slice(0, 16),
          status: 'offline',
          screenResolution: safeRes,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      restoredCount += 1;
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `devices/${safeDevId}`);
    }
  }

  return {
    mode: 'apply',
    devicesValidated: validDevices.length,
    devicesRestored: restoredCount,
    transfersArchivedInBackup: backup.payload.transfers.length,
    checksumVerified: true,
  };
}
