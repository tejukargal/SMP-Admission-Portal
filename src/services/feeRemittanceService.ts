import {
  collection, query, where, onSnapshot,
  deleteDoc, updateDoc, setDoc, doc, deleteField,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  ref as storageRef, uploadBytes, getDownloadURL, deleteObject,
} from 'firebase/storage';
import { db, storage } from '../config/firebase';
import type { FeeRemittance, AcademicYear, GovHeadAmounts, GovHeadChallan, RemittanceScope } from '../types';

// WP (Working Professional) remittances live in their own collection + Storage
// folder so they never mix with the main Fee Distribution tracker.
const COLLECTIONS: Record<RemittanceScope, string> = { main: 'feeRemittances', wp: 'wpFeeRemittances' };
const STORAGE_ROOTS: Record<RemittanceScope, string> = { main: 'remittanceChallans', wp: 'wpRemittanceChallans' };

type HeadFileMap = Partial<Record<keyof GovHeadAmounts, File>>;
type HeadFlagMap = Partial<Record<keyof GovHeadAmounts, boolean>>;
type HeadChallanMap = Partial<Record<keyof GovHeadAmounts, GovHeadChallan>>;

export function subscribeFeeRemittances(
  academicYear: AcademicYear,
  onData: (data: FeeRemittance[]) => void,
  onError: (err: Error) => void,
  scope: RemittanceScope = 'main',
): Unsubscribe {
  // A year's tracker shows payments RECORDED in that year plus payments recorded in a
  // later year that BELONG to it (forYear) — two equality listeners merged by doc id.
  const col = collection(db, COLLECTIONS[scope]);
  let recorded: FeeRemittance[] | null = null;
  let belonging: FeeRemittance[] | null = null;
  const emit = () => {
    if (!recorded || !belonging) return;
    const byId = new Map<string, FeeRemittance>();
    for (const r of recorded)  byId.set(r.id, r);
    for (const r of belonging) byId.set(r.id, r);
    onData([...byId.values()]);
  };
  const toList = (docs: { id: string; data: () => unknown }[]) =>
    docs.map((d) => ({ id: d.id, ...(d.data() as object) } as FeeRemittance));
  const unsubA = onSnapshot(
    query(col, where('academicYear', '==', academicYear)),
    (snap) => { recorded = toList(snap.docs); emit(); },
    onError,
  );
  const unsubB = onSnapshot(
    query(col, where('forYear', '==', academicYear)),
    (snap) => { belonging = toList(snap.docs); emit(); },
    onError,
  );
  return () => { unsubA(); unsubB(); };
}

/** The academic year whose dues a remittance clears. */
export function remittanceYear(r: Pick<FeeRemittance, 'academicYear' | 'forYear'>): AcademicYear {
  return r.forYear ?? r.academicYear;
}

async function uploadChallan(path: string, file: File): Promise<GovHeadChallan> {
  const sref = storageRef(storage, path);
  await uploadBytes(sref, file);
  const url = await getDownloadURL(sref);
  return { url, path };
}

async function deleteChallanFile(challanPath: string): Promise<void> {
  try { await deleteObject(storageRef(storage, challanPath)); } catch { /* ignore — file may already be gone */ }
}

export async function addFeeRemittance(
  data: Omit<FeeRemittance, 'id' | 'createdAt' | 'updatedAt'>,
  attachments?: { challanFile?: File; headChallans?: HeadFileMap },
  scope: RemittanceScope = 'main',
): Promise<string> {
  const now = new Date().toISOString();
  const root = STORAGE_ROOTS[scope];
  const ref = doc(collection(db, COLLECTIONS[scope]));
  const patch: Record<string, unknown> = { ...data, createdAt: now, updatedAt: now };

  if (attachments?.challanFile) {
    const { url, path } = await uploadChallan(`${root}/${ref.id}/${Date.now()}_${attachments.challanFile.name}`, attachments.challanFile);
    patch.challanUrl  = url;
    patch.challanPath = path;
  }

  if (attachments?.headChallans) {
    const map: HeadChallanMap = {};
    for (const [key, file] of Object.entries(attachments.headChallans)) {
      if (!file) continue;
      map[key as keyof GovHeadAmounts] = await uploadChallan(`${root}/${ref.id}/${key}/${Date.now()}_${file.name}`, file);
    }
    if (Object.keys(map).length) patch.govHeadChallans = map;
  }

  await setDoc(ref, patch);
  return ref.id;
}

export async function updateFeeRemittance(
  id: string,
  data: Omit<FeeRemittance, 'id' | 'createdAt' | 'updatedAt'>,
  options?: {
    challanFile?: File; removeChallan?: boolean; previousChallanPath?: string;
    headChallans?: HeadFileMap; removeHeadChallans?: HeadFlagMap; previousHeadChallans?: HeadChallanMap;
  },
  scope: RemittanceScope = 'main',
): Promise<void> {
  const root = STORAGE_ROOTS[scope];
  const patch: Record<string, unknown> = { ...data, updatedAt: new Date().toISOString() };

  if (options?.challanFile) {
    if (options.previousChallanPath) await deleteChallanFile(options.previousChallanPath);
    const { url, path } = await uploadChallan(`${root}/${id}/${Date.now()}_${options.challanFile.name}`, options.challanFile);
    patch.challanUrl  = url;
    patch.challanPath = path;
  } else if (options?.removeChallan) {
    if (options.previousChallanPath) await deleteChallanFile(options.previousChallanPath);
    patch.challanUrl  = deleteField();
    patch.challanPath = deleteField();
  }

  const headKeys = new Set([
    ...Object.keys(options?.headChallans ?? {}),
    ...Object.keys(options?.removeHeadChallans ?? {}),
  ]) as Set<keyof GovHeadAmounts>;
  for (const key of headKeys) {
    const file     = options?.headChallans?.[key];
    const remove   = options?.removeHeadChallans?.[key];
    const previous = options?.previousHeadChallans?.[key];
    if (file) {
      if (previous) await deleteChallanFile(previous.path);
      const challan = await uploadChallan(`${root}/${id}/${key}/${Date.now()}_${file.name}`, file);
      patch[`govHeadChallans.${key}`] = challan;
    } else if (remove) {
      if (previous) await deleteChallanFile(previous.path);
      patch[`govHeadChallans.${key}`] = deleteField();
    }
  }

  await updateDoc(doc(db, COLLECTIONS[scope], id), patch);
}

export async function deleteFeeRemittance(
  id: string,
  challanPath?: string,
  headChallans?: HeadChallanMap,
  scope: RemittanceScope = 'main',
): Promise<void> {
  if (challanPath) await deleteChallanFile(challanPath);
  if (headChallans) await Promise.all(Object.values(headChallans).map((c) => c && deleteChallanFile(c.path)));
  await deleteDoc(doc(db, COLLECTIONS[scope], id));
}
