/**
 * 本機設定與偏好管理（僅存放於瀏覽器 localStorage）
 */

const STORAGE_KEY_SETTINGS = 'lls_settings_v2';
const STORAGE_KEY_LEGACY = 'lls_settings_v1';
const STORAGE_KEY_APIKEY = 'lls_gemini_api_key_v1';

export const DEFAULT_SETTINGS = {
  sourceLang: 'zh-TW',
  targetLang: 'English',
  engineMode: 'live', // 'live' | 'hybrid' | 'chunk'
  flashModel: 'gemini-3.5-flash-lite',
  liveModel: 'gemini-3.1-flash-live-preview',
  micDeviceId: '',
  micSensitivity: 'normal', // 'high' | 'normal' | 'low'
  vadSilenceMs: 650,
  useWebSpeechDraft: true,
  autoInjectContext: true,
  displayMode: 'bilingual-trans-first',
  fontSize: 28,
  highContrast: false,
  domainHint: '',
  glossaryText: '',
};

const DEPRECATED_FLASH_MODELS = new Set([
  'gemini-2.5-flash',
  'gemini-2.0-flash',
  'gemini-1.5-flash',
]);

export function loadSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_SETTINGS);
    if (raw) {
      const parsed = JSON.parse(raw);
      const merged = { ...DEFAULT_SETTINGS, ...parsed };
      if (DEPRECATED_FLASH_MODELS.has(merged.flashModel)) {
        merged.flashModel = DEFAULT_SETTINGS.flashModel;
      }
      return merged;
    }
    // 從 v1 舊版設定無痛遷移（保留術語表、語言與字體，但預設引擎升級為 Gemini Live）
    const legacyRaw = localStorage.getItem(STORAGE_KEY_LEGACY);
    if (legacyRaw) {
      const legacy = JSON.parse(legacyRaw);
      const migrated = {
        ...DEFAULT_SETTINGS,
        sourceLang: legacy.sourceLang || DEFAULT_SETTINGS.sourceLang,
        targetLang: legacy.targetLang || DEFAULT_SETTINGS.targetLang,
        displayMode: legacy.displayMode || DEFAULT_SETTINGS.displayMode,
        fontSize: legacy.fontSize || DEFAULT_SETTINGS.fontSize,
        highContrast: Boolean(legacy.highContrast),
        domainHint: legacy.domainHint || '',
        glossaryText: legacy.glossaryText || '',
        micDeviceId: legacy.micDeviceId || '',
      };
      saveSettings(migrated);
      return migrated;
    }
    return { ...DEFAULT_SETTINGS };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings) {
  try {
    localStorage.setItem(STORAGE_KEY_SETTINGS, JSON.stringify(settings));
  } catch (err) {
    console.warn('儲存設定失敗:', err);
  }
}

export function loadApiKey() {
  try {
    return localStorage.getItem(STORAGE_KEY_APIKEY) || '';
  } catch {
    return '';
  }
}

export function saveApiKey(key) {
  try {
    const clean = (key || '').trim();
    if (!clean) {
      localStorage.removeItem(STORAGE_KEY_APIKEY);
    } else {
      localStorage.setItem(STORAGE_KEY_APIKEY, clean);
    }
  } catch (err) {
    console.warn('儲存 API Key 失敗:', err);
  }
}

export function clearApiKey() {
  try {
    localStorage.removeItem(STORAGE_KEY_APIKEY);
  } catch {
    // ignore
  }
}

export function exportSettingsPayload(settings) {
  return JSON.stringify(
    {
      format: 'lecture-live-subtitle-config',
      version: 2,
      exportedAt: new Date().toISOString(),
      settings,
    },
    null,
    2
  );
}

export function parseImportedSettings(jsonText) {
  const data = JSON.parse(jsonText);
  if (data && data.settings && typeof data.settings === 'object') {
    return { ...DEFAULT_SETTINGS, ...data.settings };
  }
  if (data && typeof data === 'object' && ('targetLang' in data || 'glossaryText' in data)) {
    return { ...DEFAULT_SETTINGS, ...data };
  }
  throw new Error('設定檔格式不符');
}
