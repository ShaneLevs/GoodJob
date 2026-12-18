import fs from "node:fs";

import type {
  CommuteMode,
  CommuteProfile,
  CommuteProfileDraft,
  GeoPoint,
  SavedHomeAddress,
} from "@shared/types";

import { writeJsonFile, type WorkspacePaths } from "../workspace/paths";

const MODES: readonly CommuteMode[] = ["transit", "bicycling", "driving"];

const DEFAULTS: CommuteProfile = {
  homeAddress: "",
  homeCity: "",
  homeLocation: null,
  mode: "transit",
  savedHomes: [],
};

/**
 * 通勤偏好（`<workspace>/commute.json`，0600）：当前居住地、保存过的多个居住地址、
 * 常用交通方式。地址只有在渲染层调用高德地理编码成功并由用户点「保存」后才写入。
 *
 * 兼容旧文件：之前只有单个 homeAddress / homeLocation，没有 savedHomes；
 * 读取时把那条有效地址自动补进 savedHomes。
 */
export class CommuteStore {
  private readonly workspace: WorkspacePaths;
  private doc: CommuteProfile;

  constructor(workspace: WorkspacePaths) {
    this.workspace = workspace;
    this.doc = this.read();
  }

  get(): CommuteProfile {
    return this.doc;
  }

  save(draft: CommuteProfileDraft): CommuteProfile {
    const current = this.doc;
    let savedHomes =
      draft.savedHomes === undefined ? current.savedHomes : normalizeSavedHomes(draft.savedHomes);

    const homeAddress =
      draft.homeAddress === undefined ? current.homeAddress : draft.homeAddress.trim();
    let homeCity =
      draft.homeCity === undefined ? current.homeCity : draft.homeCity.trim();
    let homeLocation =
      draft.homeLocation === undefined ? current.homeLocation : normalizePoint(draft.homeLocation);

    // 地址变了但没传新坐标：清掉旧坐标 / 旧城市，避免新地址配旧坐标。
    if (
      draft.homeAddress !== undefined &&
      homeAddress !== current.homeAddress &&
      draft.homeLocation === undefined
    ) {
      homeLocation = null;
      if (draft.homeCity === undefined) homeCity = "";
    }
    if (homeAddress === "") {
      homeLocation = null;
      homeCity = "";
    }

    // 旧调用方只改当前居住地、没带 savedHomes 时，把有效地址补进历史列表。
    if (
      draft.homeAddress !== undefined &&
      homeLocation !== null &&
      draft.savedHomes === undefined &&
      !savedHomes.some((home) => addressKey(home.address) === addressKey(homeAddress))
    ) {
      savedHomes = normalizeSavedHomes([
        ...savedHomes,
        { address: homeAddress, city: homeCity, location: homeLocation },
      ]);
    }

    const mode =
      draft.mode !== undefined && MODES.includes(draft.mode) ? draft.mode : current.mode;

    this.doc = normalizeProfile({
      homeAddress,
      homeCity,
      homeLocation,
      mode,
      savedHomes,
    });
    writeJsonFile(this.workspace.commute, this.doc);
    return this.doc;
  }

  private read(): CommuteProfile {
    try {
      const raw: unknown = JSON.parse(fs.readFileSync(this.workspace.commute, "utf8"));
      if (typeof raw !== "object" || raw === null) return { ...DEFAULTS, savedHomes: [] };
      const record = raw as Record<string, unknown>;
      const homeAddress = typeof record.homeAddress === "string" ? record.homeAddress : "";
      const homeCity = typeof record.homeCity === "string" ? record.homeCity : "";
      const homeLocation = normalizePoint(record.homeLocation);
      let savedHomes: SavedHomeAddress[];
      if (Array.isArray(record.savedHomes)) {
        savedHomes = normalizeSavedHomes(record.savedHomes);
      } else if (homeAddress.trim() !== "" && homeLocation !== null) {
        // 旧版单地址文件：自动迁进多地址历史。
        savedHomes = [
          { address: homeAddress.trim(), city: homeCity.trim(), location: homeLocation },
        ];
      } else {
        savedHomes = [];
      }
      return normalizeProfile({
        homeAddress,
        homeCity,
        homeLocation,
        mode: typeof record.mode === "string" ? (record.mode as CommuteMode) : undefined,
        savedHomes,
      });
    } catch {
      return { ...DEFAULTS, savedHomes: [] };
    }
  }
}

function normalizeProfile(input: {
  homeAddress: string;
  homeCity: string;
  homeLocation: GeoPoint | null;
  mode?: CommuteMode;
  savedHomes: SavedHomeAddress[];
}): CommuteProfile {
  const homeAddress = input.homeAddress.trim();
  return {
    homeAddress,
    homeCity: homeAddress === "" ? "" : input.homeCity.trim(),
    // 没有地址就没有坐标：避免散落的旧坐标被拿来算通勤。
    homeLocation: homeAddress === "" ? null : normalizePoint(input.homeLocation),
    mode: input.mode !== undefined && MODES.includes(input.mode) ? input.mode : DEFAULTS.mode,
    savedHomes: input.savedHomes,
  };
}

function normalizeSavedHomes(list: unknown[]): SavedHomeAddress[] {
  const byKey = new Map<string, SavedHomeAddress>();
  for (const raw of list) {
    if (typeof raw !== "object" || raw === null) continue;
    const record = raw as Record<string, unknown>;
    const address = typeof record.address === "string" ? record.address.trim() : "";
    const location = normalizePoint(record.location);
    if (address === "" || location === null) continue;
    const home: SavedHomeAddress = {
      address,
      city: typeof record.city === "string" ? record.city.trim() : "",
      location,
    };
    byKey.set(addressKey(address), home);
  }
  return [...byKey.values()];
}

function addressKey(address: string): string {
  return address.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
}

function normalizePoint(value: unknown): GeoPoint | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const lng = typeof record.lng === "number" ? record.lng : Number.NaN;
  const lat = typeof record.lat === "number" ? record.lat : Number.NaN;
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  if (lng < -180 || lng > 180 || lat < -90 || lat > 90) return null;
  return { lng, lat };
}
