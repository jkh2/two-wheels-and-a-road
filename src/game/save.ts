import type { BikeId, CamMode } from "@/game/catalog";

export const SAVE_KEY = "twr-save-v1";

export type RideSave = {
  version: 1;
  graphVersion: string;
  ridden: string[];
  visited: string[];
  odometer: number;
  bike: BikeId;
  camera: CamMode;
  pose: { x: number; y: number; z: number; yaw: number; speed: number } | null;
};

export function loadSave(): RideSave | null {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw) as RideSave;
    if (data.version !== 1 || !Array.isArray(data.ridden)) return null;
    return data;
  } catch {
    return null;
  }
}

export function writeSave(save: RideSave) {
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify(save));
  } catch {
    /* private mode or a full disk — the ride still runs */
  }
}
