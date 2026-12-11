/**
 * 動態探索 Gemini API Key 可用的 Flash 與 Live (bidiGenerateContent) 模型
 */

export async function discoverGeminiModels(apiKey) {
  const cleanKey = (apiKey || '').trim();
  if (!cleanKey) {
    throw new Error('請先輸入 Gemini API Key');
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(cleanKey)}&pageSize=100`;
  const resp = await fetch(url);
  if (!resp.ok) {
    let errDetail = `HTTP ${resp.status}`;
    try {
      const errJson = await resp.json();
      if (errJson?.error?.message) errDetail = errJson.error.message;
    } catch {
      // ignore
    }
    throw new Error(`API 驗證失敗：${errDetail}`);
  }

  const data = await resp.json();
  const models = Array.isArray(data.models) ? data.models : [];

  const flashModels = [];
  const liveModels = [];

  for (const m of models) {
    const id = (m.name || '').replace(/^models\//, '');
    const methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : [];

    if (methods.includes('bidiGenerateContent')) {
      liveModels.push(id);
    }
    if (methods.includes('generateContent') && /gemini/i.test(id) && !/embedding|imagen|veo|tts/i.test(id)) {
      flashModels.push(id);
    }
  }

  const sortPriority = (list, patterns) => {
    return [...new Set(list)].sort((a, b) => {
      const score = (name) => {
        const idx = patterns.findIndex((p) => p.test(name));
        return idx === -1 ? 999 : idx;
      };
      return score(a) - score(b);
    });
  };

  return {
    total: models.length,
    flashModels: sortPriority(flashModels, [
      /^gemini-3\.5-flash-lite$/i,
      /^gemini-3\.5-flash$/i,
      /^gemini-4.*flash/i,
      /^gemini-3.*flash-lite/i,
      /^gemini-3.*flash/i,
      /^gemini-2\.5-flash-lite/i,
      /flash-lite/i,
      /flash/i,
    ]),
    liveModels: sortPriority(liveModels, [
      /^gemini-3\.1-flash-live/i,
      /^gemini-4.*live/i,
      /^gemini-3.*live/i,
      /^gemini-2\.5-flash-native-audio-preview-12-2025$/i,
      /native-audio/i,
      /flash-live/i,
      /live/i,
    ]),
  };
}
