// The one category mapping. Each Device Library category maps to the Project Asset category it
// belongs under, its Workbook quote section per system, its install device type, its inventory
// category name and its CAMS import type. Asset categories with no catalog device picked fall back
// to ASSET_CATEGORIES. No imports, so the frontend can use it too (like teamMembers.ts).

export type DeviceCategory = "camera" | "access-control" | "nvr" | "analytics" | "intercom" | "other" | "switch" | "poe-injector" | "patch-panel" | "rack" | "ups" | "server";
export type AssetCategoryId = "camera" | "access-control" | "network-hardware" | "cable-wire" | "intercom" | "software" | "other";
export type QuoteSystem = "VSS" | "EAC" | "Intercom";
export type InstallDeviceType = "camera" | "access" | "nvr" | "door" | "panel" | "power" | "server" | "intercom" | "software";
export type CamsType = "cameras" | "doors" | "servers" | "storage" | "switches" | "intrusion" | "stations" | "monitors" | "software" | "other_equipment";

interface Mapping {
  sections: Record<QuoteSystem, number>; // Workbook section number per system
  installType: InstallDeviceType | null;  // null: no install device (cable runs)
  // null: not a CAMS asset type by its category alone. lib/cams.ts then goes by the device's name
  // and model (intrusion, workstations, monitors…), else it goes to CAMS's Other equipment (R1).
  // "other_equipment": UPS, racks, patch panels and intercoms, which have no CAMS type of their own.
  cams: CamsType | null;
}

// Section numbers (see workbookSections.ts): VSS 100 software, 200 compute & storage, 400 video
// equipment, 500 network, 600 network infrastructure; EAC 900 software, 1000 hardware, 1050
// computers, 1100 infrastructure; Intercom 1400 software, 1500 hardware, 1600 infrastructure.
const HARDWARE = { VSS: 400, EAC: 1000, Intercom: 1500 };
const NETWORK = { VSS: 500, EAC: 1000, Intercom: 1500 };
const COMPUTE = { VSS: 200, EAC: 1050, Intercom: 1500 };
const SOFTWARE = { VSS: 100, EAC: 900, Intercom: 1400 };
const CABLE = { VSS: 600, EAC: 1100, Intercom: 1600 };

export const DEVICE_CATEGORIES: Record<DeviceCategory, Mapping & { assetCategory: AssetCategoryId; inventoryCategory: string }> = {
  camera: { assetCategory: "camera", sections: HARDWARE, installType: "camera", inventoryCategory: "Cameras", cams: "cameras" },
  "access-control": { assetCategory: "access-control", sections: HARDWARE, installType: "access", inventoryCategory: "Access Control", cams: "doors" },
  nvr: { assetCategory: "network-hardware", sections: COMPUTE, installType: "nvr", inventoryCategory: "Servers & Recorders", cams: "storage" },
  server: { assetCategory: "network-hardware", sections: COMPUTE, installType: "server", inventoryCategory: "Servers & Recorders", cams: "servers" },
  switch: { assetCategory: "network-hardware", sections: NETWORK, installType: "panel", inventoryCategory: "Network", cams: "switches" },
  "poe-injector": { assetCategory: "network-hardware", sections: NETWORK, installType: "panel", inventoryCategory: "Network", cams: "switches" },
  "patch-panel": { assetCategory: "network-hardware", sections: NETWORK, installType: "panel", inventoryCategory: "Network", cams: "other_equipment" },
  rack: { assetCategory: "network-hardware", sections: NETWORK, installType: "panel", inventoryCategory: "Mounts & Brackets", cams: "other_equipment" },
  ups: { assetCategory: "network-hardware", sections: NETWORK, installType: "power", inventoryCategory: "Power (PSU/UPS)", cams: "other_equipment" },
  analytics: { assetCategory: "software", sections: SOFTWARE, installType: "software", inventoryCategory: "Other", cams: "software" },
  intercom: { assetCategory: "intercom", sections: HARDWARE, installType: "intercom", inventoryCategory: "Intercom", cams: "other_equipment" },
  other: { assetCategory: "other", sections: HARDWARE, installType: "panel", inventoryCategory: "Other", cams: null },
};

// An asset with no catalog device picked.
export const ASSET_CATEGORIES: Record<AssetCategoryId, Mapping> = {
  camera: { sections: HARDWARE, installType: "camera", cams: "cameras" },
  "access-control": { sections: HARDWARE, installType: "access", cams: "doors" },
  // Can't be told apart as a server or switch without a catalog device.
  "network-hardware": { sections: NETWORK, installType: "server", cams: null },
  "cable-wire": { sections: CABLE, installType: null, cams: null },
  intercom: { sections: HARDWARE, installType: "intercom", cams: "other_equipment" },
  software: { sections: SOFTWARE, installType: "software", cams: "software" },
  other: { sections: HARDWARE, installType: "panel", cams: null },
};

// Install device type -> asset category, for devices with no linked asset.
export const ASSET_CATEGORY_FOR_INSTALL_TYPE: Partial<Record<string, AssetCategoryId>> = {
  camera: "camera", access: "access-control", door: "access-control", nvr: "network-hardware", server: "network-hardware", software: "software", intercom: "intercom",
};

const isDeviceCategory = (c: unknown): c is DeviceCategory => typeof c === "string" && c in DEVICE_CATEGORIES;
const isAssetCategory = (c: unknown): c is AssetCategoryId => typeof c === "string" && c in ASSET_CATEGORIES;

// The mapping for an asset: its catalog device's, when the device belongs under that asset category
// (or the asset is "other"), otherwise the asset category's own.
function mappingFor(assetCategory: string | null | undefined, deviceCategory?: string | null): Mapping {
  if (assetCategory === "cable-wire") return ASSET_CATEGORIES["cable-wire"];
  if (isDeviceCategory(deviceCategory)) {
    const d = DEVICE_CATEGORIES[deviceCategory];
    if (!isAssetCategory(assetCategory) || assetCategory === "other" || d.assetCategory === assetCategory) return d;
  }
  return isAssetCategory(assetCategory) ? ASSET_CATEGORIES[assetCategory] : ASSET_CATEGORIES.other;
}

export const quoteSectionFor = (assetCategory: string, system: QuoteSystem, deviceCategory?: string | null): number =>
  mappingFor(assetCategory, deviceCategory).sections[system];

export const installTypeFor = (assetCategory: string, deviceCategory?: string | null): InstallDeviceType | null =>
  mappingFor(assetCategory, deviceCategory).installType;

export const camsTypeForCategories = (assetCategory: string | null | undefined, deviceCategory?: string | null): CamsType | null =>
  mappingFor(assetCategory, deviceCategory).cams;

export const inventoryCategoryFor = (deviceCategory: string | null | undefined): string | null =>
  isDeviceCategory(deviceCategory) ? DEVICE_CATEGORIES[deviceCategory].inventoryCategory : null;

// Device Library categories offered when picking a device for an asset category ("other" takes any).
export const deviceCategoriesForAsset = (assetCategory: AssetCategoryId): DeviceCategory[] =>
  (Object.keys(DEVICE_CATEGORIES) as DeviceCategory[]).filter((c) => assetCategory === "other" || DEVICE_CATEGORIES[c].assetCategory === assetCategory);
