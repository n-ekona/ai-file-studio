// Settings + credential storage. API keys are encrypted with Electron safeStorage,
// which on Windows is DPAPI (per-user encryption) — never written as plaintext.
import { safeStorage } from "electron";
import crypto from "node:crypto";

export function makeCredentialStore(db) {
  return {
    isAvailable() {
      try {
        return safeStorage.isEncryptionAvailable();
      } catch {
        return false;
      }
    },

    set(providerId, apiKey) {
      if (!apiKey) {
        // Store an explicit empty marker so "key removed" is persisted.
        db.saveProvider({ ...getProviderConfig(db, providerId) }, null);
        return { stored: false, encrypted: false };
      }
      if (!this.isAvailable()) {
        throw new Error(
          "この環境ではOSの暗号化ストレージを利用できません。APIキーは保存されませんでした。",
        );
      }
      const blob = safeStorage.encryptString(apiKey);
      const config = getProviderConfig(db, providerId);
      db.saveProvider(config, blob);
      return { stored: true, encrypted: true };
    },

    get(providerId) {
      const blob = db.getSecret(providerId);
      if (!blob) return "";
      try {
        return safeStorage.decryptString(Buffer.from(blob));
      } catch {
        return "";
      }
    },

    has(providerId) {
      return Boolean(db.getSecret(providerId));
    },
  };
}

function getProviderConfig(db, providerId) {
  return db.getProviders().find((c) => c.id === providerId) || { id: providerId };
}

export const DEFAULT_SETTINGS = {
  theme: "dark",
  glassBlur: 36,        // liquid glass: backdrop blur radius in px
  glassBrightness: 90,  // liquid glass: brightness of the blurred desktop (%)
  glassShine: 34,       // liquid glass: strength of the white specular highlight (%)
  glassClear: 0,        // liquid glass: background transparency (%); 100 hides the glass veil
  thumbSize: 168,          // px, drives the virtual grid
  viewMode: "grid",        // grid | list | details
  sort: "name",
  order: "asc",
  sidebarWidth: 248,
  sidebarOpen: true,
  previewWidth: 380,
  previewOpen: true,
  allowedRoots: [],        // folders AI is allowed to operate in
  excludedRoots: [],       // folders never indexed
  privacyNoticeAccepted: false,
  autoIndex: true,
  scanLimit: 200000,
  showHidden: false,
  accentKind: "all",
  pinnedPaths: [],         // files and folders pinned to the sidebar
  onboarded: false,
  providerOrder: [],
  thumbCacheDir: "",       // empty = <userData>/thumbnails
  lanEnabled: false,      // iOS app access over the local network
  lanPort: 47831,
  lanToken: "",           // generated when LAN access is enabled
  notifications: true,    // desktop notifications
  openNotifications: true, // desktop notification that says which app was opened
  listRowWidth: 0,        // px, 0 = full width (list / details view)
  pinnedDefaultsAdded: false, // default pins (Trash / Downloads) were added once
};

export function readSettings(db) {
  const stored = db.getSetting("app", {});
  return { ...DEFAULT_SETTINGS, ...(stored || {}) };
}

export function writeSettings(db, patch) {
  const next = { ...readSettings(db), ...patch };
  db.setSetting("app", next);
  return next;
}

export function newId(prefix = "id") {
  return `${prefix}_${crypto.randomBytes(6).toString("hex")}`;
}
