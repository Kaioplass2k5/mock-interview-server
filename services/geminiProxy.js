const crypto = require('crypto');
const pdfParseModule = require('pdf-parse');

const DEFAULT_MODEL = 'gpt-4o-mini';
const OPENAI_API_URL = 'https://api.openai.com/v1/chat/completions';
const OPENAI_TTS_URL = 'https://api.openai.com/v1/audio/speech';
const OPENAI_STT_URL = 'https://api.openai.com/v1/audio/transcriptions';
const MAX_TTS_CHARS = 4000;
const ALLOWED_TTS_VOICES = new Set([
  'alloy',
  'ash',
  'coral',
  'echo',
  'fable',
  'onyx',
  'nova',
  'sage',
  'shimmer',
]);
const DEFAULT_STT_PROMPT =
  'Phỏng vấn lập trình IT, React Native, Node.js, JavaScript, Frontend, Backend, API, FPS, CV, MongoDB';
const CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const MAX_CACHE_ENTRIES = 200;

// In-memory RAM cache for duplicate single-prompt requests
const responseCache = new Map();

// Round-robin pointer for OpenAI API Key Rotation
let currentKeyIndex = 0;

/**
 * Parse OPENAI_API_KEYS from environment variable (comma-separated).
 * @returns {string[]}
 */
const getApiKeys = () => {
  const raw = process.env.OPENAI_API_KEYS || '';
  return raw
    .split(',')
    .map((key) => key.trim())
    .filter(Boolean);
};

/**
 * Resolve model name: default to gpt-4o-mini if omitted or if client still passes a Gemini model name.
 * @param {string} [model]
 * @returns {string}
 */
const resolveModel = (model) => {
  if (typeof model !== 'string' || model.trim().length === 0) {
    return DEFAULT_MODEL;
  }
  const trimmed = model.trim();
  if (trimmed.toLowerCase().startsWith('gemini')) {
    return DEFAULT_MODEL;
  }
  return trimmed;
};

/**
 * Strip data URL prefix (e.g., "data:application/pdf;base64,") if present.
 * @param {string} base64Data
 * @returns {string}
 */
const sanitizeBase64 = (base64Data) => {
  if (typeof base64Data !== 'string') return '';
  const commaIdx = base64Data.indexOf(',');
  if (base64Data.startsWith('data:') && commaIdx !== -1) {
    return base64Data.slice(commaIdx + 1).trim();
  }
  return base64Data.trim();
};

/**
 * Extract plain text from a PDF Buffer using pdf-parse (compatible with both v1 and v2 APIs).
 * @param {Buffer} buffer
 * @returns {Promise<string>}
 */
const parsePdfBuffer = async (buffer) => {
  if (typeof pdfParseModule === 'function') {
    const parsed = await pdfParseModule(buffer);
    return (parsed?.text || '').trim();
  }

  if (typeof pdfParseModule?.default === 'function') {
    const parsed = await pdfParseModule.default(buffer);
    return (parsed?.text || '').trim();
  }

  if (typeof pdfParseModule?.PDFParse === 'function') {
    const parser = new pdfParseModule.PDFParse({ data: buffer });
    try {
      const result = await parser.getText();
      return (result?.text || '').trim();
    } finally {
      if (typeof parser.destroy === 'function') {
        await parser.destroy().catch(() => {});
      }
    }
  }

  throw new Error('Unsupported pdf-parse module export format.');
};

/**
 * Extract text from inlineData (single object or array of { mimeType, data }).
 * Decodes PDF Base64 to Buffer and extracts text via pdf-parse.
 * @param {object|object[]} inlineData
 * @returns {Promise<string>}
 */
const extractInlineDataText = async (inlineData) => {
  if (!inlineData) return '';

  const items = Array.isArray(inlineData) ? inlineData : [inlineData];
  const extractedSections = [];

  for (const item of items) {
    if (!item || typeof item !== 'object') continue;

    const mimeType = String(item.mimeType || item.mime_type || 'application/pdf').toLowerCase();
    const base64 = sanitizeBase64(item.data);
    if (!base64) continue;

    if (mimeType.includes('pdf')) {
      try {
        const buffer = Buffer.from(base64, 'base64');
        const pdfText = await parsePdfBuffer(buffer);
        if (pdfText) {
          extractedSections.push(pdfText);
        }
      } catch (error) {
        const err = new Error(`Failed to parse PDF inlineData: ${error.message}`);
        err.statusCode = 400;
        throw err;
      }
    } else if (mimeType.startsWith('text/')) {
      const plainText = Buffer.from(base64, 'base64').toString('utf8').trim();
      if (plainText) {
        extractedSections.push(plainText);
      }
    }
  }

  if (extractedSections.length === 0) return '';

  return `\n\n--- Nội dung CV/Tài liệu đính kèm ---\n${extractedSections.join('\n\n')}\n--- Hết nội dung đính kèm ---`;
};

/**
 * Extract string content from Gemini-style systemInstruction (string or { parts: [...] }).
 * @param {string|object} systemInstruction
 * @returns {string}
 */
const extractSystemInstructionText = (systemInstruction) => {
  if (!systemInstruction) return '';
  if (typeof systemInstruction === 'string') {
    return systemInstruction.trim();
  }
  if (typeof systemInstruction === 'object' && Array.isArray(systemInstruction.parts)) {
    return systemInstruction.parts
      .map((part) => (typeof part?.text === 'string' ? part.text : ''))
      .join('\n')
      .trim();
  }
  return '';
};

/**
 * Map Gemini role to OpenAI role.
 * @param {string} role
 * @returns {'system'|'user'|'assistant'}
 */
const mapGeminiRoleToOpenAI = (role) => {
  const normalized = String(role || 'user').toLowerCase();
  if (normalized === 'model' || normalized === 'assistant') return 'assistant';
  if (normalized === 'system') return 'system';
  return 'user';
};

/**
 * Build OpenAI Chat Completions payload from Gemini-compatible client options.
 */
const buildOpenAIPayload = async ({
  contents,
  prompt,
  systemInstruction,
  responseMimeType,
  inlineData,
  generationConfig,
  model,
}) => {
  const resolvedModel = resolveModel(model);
  const messages = [];

  // 1. System instruction
  const systemText = extractSystemInstructionText(systemInstruction);
  if (systemText) {
    messages.push({ role: 'system', content: systemText });
  }

  // 2. Extract text from top-level inlineData (PDF Base64)
  const attachedPdfText = await extractInlineDataText(inlineData);

  // 3. Convert contents (Gemini multi-turn) or prompt (single turn)
  if (Array.isArray(contents) && contents.length > 0) {
    for (const turn of contents) {
      const openAiRole = mapGeminiRoleToOpenAI(turn?.role);
      let textContent = '';

      if (Array.isArray(turn?.parts)) {
        const textParts = [];
        for (const part of turn.parts) {
          if (typeof part?.text === 'string') {
            textParts.push(part.text);
          } else if (part?.inline_data || part?.inlineData) {
            const inlineText = await extractInlineDataText(part.inline_data || part.inlineData);
            if (inlineText) textParts.push(inlineText);
          }
        }
        textContent = textParts.join('\n').trim();
      } else {
        textContent = String(turn?.text ?? turn?.content ?? '').trim();
      }

      if (textContent) {
        messages.push({ role: openAiRole, content: textContent });
      }
    }

    if (attachedPdfText) {
      const lastUserReverseIdx = [...messages].reverse().findIndex((m) => m.role === 'user');
      if (lastUserReverseIdx !== -1) {
        const targetIdx = messages.length - 1 - lastUserReverseIdx;
        messages[targetIdx].content = `${messages[targetIdx].content}${attachedPdfText}`;
      } else {
        messages.push({ role: 'user', content: attachedPdfText.trim() });
      }
    }
  } else if (typeof prompt === 'string' && prompt.trim().length > 0) {
    messages.push({
      role: 'user',
      content: `${prompt.trim()}${attachedPdfText}`,
    });
  } else {
    const err = new Error('Either a non-empty "prompt" string or a non-empty "contents" array is required.');
    err.statusCode = 400;
    throw err;
  }

  // 4. JSON Mode handling (OpenAI requires the word "JSON" in messages when response_format is json_object)
  const isJsonMode = responseMimeType === 'application/json';
  if (isJsonMode) {
    const hasJsonKeyword = messages.some(
      (msg) => typeof msg.content === 'string' && /json/i.test(msg.content)
    );

    if (!hasJsonKeyword) {
      const systemMsg = messages.find((msg) => msg.role === 'system');
      if (systemMsg) {
        systemMsg.content = `${systemMsg.content}\nReturn valid JSON.`;
      } else {
        messages.unshift({ role: 'system', content: 'Return valid JSON.' });
      }
    }
  }

  const payload = {
    model: resolvedModel,
    messages,
  };

  if (isJsonMode) {
    payload.response_format = { type: 'json_object' };
  }

  // Map optional Gemini generationConfig fields to OpenAI parameters
  if (generationConfig && typeof generationConfig === 'object') {
    if (typeof generationConfig.temperature === 'number') {
      payload.temperature = generationConfig.temperature;
    }
    if (typeof generationConfig.topP === 'number') {
      payload.top_p = generationConfig.topP;
    }
    if (typeof generationConfig.maxOutputTokens === 'number') {
      payload.max_tokens = generationConfig.maxOutputTokens;
    }
    if (typeof generationConfig.max_tokens === 'number') {
      payload.max_tokens = generationConfig.max_tokens;
    }
  }

  return payload;
};

/**
 * Create a deterministic SHA-256 cache key for single-request caching.
 */
const buildCacheKey = (payload) => {
  const serialized = JSON.stringify(payload);
  return crypto.createHash('sha256').update(serialized).digest('hex');
};

/**
 * Evict expired cache entries and enforce max size cap.
 */
const pruneCache = () => {
  const now = Date.now();
  for (const [key, entry] of responseCache.entries()) {
    if (entry.expiresAt <= now) {
      responseCache.delete(key);
    }
  }

  while (responseCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = responseCache.keys().next().value;
    if (oldestKey === undefined) break;
    responseCache.delete(oldestKey);
  }
};

const getFromCache = (cacheKey) => {
  const entry = responseCache.get(cacheKey);
  if (!entry) return null;

  if (entry.expiresAt <= Date.now()) {
    responseCache.delete(cacheKey);
    return null;
  }

  return entry.value;
};

const setInCache = (cacheKey, value) => {
  pruneCache();
  responseCache.set(cacheKey, {
    value,
    expiresAt: Date.now() + CACHE_TTL_MS,
  });
};

/**
 * Call OpenAI Chat Completions API (gpt-4o-mini) with automatic Key Rotation on HTTP 429,
 * PDF Base64 extraction via pdf-parse, and 30-minute RAM caching for duplicate single requests.
 * Preserves 100% of the Gemini response contract for mobile clients.
 */
const generateContent = async (options) => {
  const {
    contents,
    prompt,
    systemInstruction,
    responseMimeType,
    inlineData,
    generationConfig,
    model,
  } = options || {};

  const apiKeys = getApiKeys();
  if (apiKeys.length === 0) {
    const err = new Error('OPENAI_API_KEYS is not configured on the server.');
    err.statusCode = 500;
    throw err;
  }

  const payload = await buildOpenAIPayload({
    contents,
    prompt,
    systemInstruction,
    responseMimeType,
    inlineData,
    generationConfig,
    model,
  });

  // Enable 30-minute RAM cache for single-prompt requests (not multi-turn chat histories)
  const isSingleRequest = !Array.isArray(contents) || contents.length === 0;
  const cacheKey = isSingleRequest ? buildCacheKey(payload) : null;

  if (cacheKey) {
    const cachedResult = getFromCache(cacheKey);
    if (cachedResult) {
      return {
        ...cachedResult,
        cached: true,
      };
    }
  }

  const totalKeys = apiKeys.length;
  const startIndex = currentKeyIndex % totalKeys;
  let lastError = null;
  let quotaExceededCount = 0;

  for (let attempt = 0; attempt < totalKeys; attempt++) {
    const keyIndex = (startIndex + attempt) % totalKeys;
    const apiKey = apiKeys[keyIndex];

    try {
      const response = await fetch(OPENAI_API_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(payload),
      });

      if (response.status === 429) {
        quotaExceededCount += 1;
        console.warn(
          `[OpenAIProxy] API key #${keyIndex + 1} hit 429 Quota/Rate limit. Rotating to next key...`
        );
        currentKeyIndex = (keyIndex + 1) % totalKeys;
        lastError = new Error('OpenAI API quota or rate limit exceeded (429).');
        lastError.statusCode = 429;
        continue;
      }

      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        const message =
          data?.error?.message || `OpenAI API request failed with status ${response.status}`;
        const err = new Error(message);
        err.statusCode = response.status >= 400 && response.status < 600 ? response.status : 502;
        err.details = data?.error || null;
        throw err;
      }

      // Advance round-robin pointer for balanced load across keys
      currentKeyIndex = (keyIndex + 1) % totalKeys;

      const choice = data?.choices?.[0];
      const text =
        typeof choice?.message?.content === 'string' ? choice.message.content.trim() : '';

      let parsed = null;
      if (responseMimeType === 'application/json' && text) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = null;
        }
      }

      const usageMetadata = data?.usage
        ? {
            promptTokenCount: data.usage.prompt_tokens ?? 0,
            candidatesTokenCount: data.usage.completion_tokens ?? 0,
            totalTokenCount: data.usage.total_tokens ?? 0,
          }
        : null;

      const result = {
        text,
        parsed,
        model: data?.model || payload.model,
        cached: false,
        finishReason: choice?.finish_reason || null,
        usageMetadata,
        candidates: [
          {
            content: {
              role: 'model',
              parts: [{ text }],
            },
            finishReason: choice?.finish_reason || null,
          },
        ],
      };

      if (cacheKey) {
        setInCache(cacheKey, result);
      }

      return result;
    } catch (error) {
      if (error.statusCode === 429) {
        lastError = error;
        continue;
      }
      throw error;
    }
  }

  if (quotaExceededCount === totalKeys) {
    const err = new Error('All configured OpenAI API keys have exceeded their quota (429). Please try again later.');
    err.statusCode = 429;
    throw err;
  }

  throw lastError || new Error('Failed to generate content from OpenAI API.');
};

/**
 * Truncate overly long TTS text safely at MAX_TTS_CHARS (preferring sentence/word boundary).
 * @param {string} text
 * @returns {string}
 */
const truncateTtsText = (text) => {
  const trimmed = text.trim();
  if (trimmed.length <= MAX_TTS_CHARS) return trimmed;

  const sliced = trimmed.slice(0, MAX_TTS_CHARS);
  const lastSentenceEnd = Math.max(
    sliced.lastIndexOf('. '),
    sliced.lastIndexOf('! '),
    sliced.lastIndexOf('? '),
    sliced.lastIndexOf('\n')
  );

  if (lastSentenceEnd > MAX_TTS_CHARS * 0.7) {
    return sliced.slice(0, lastSentenceEnd + 1).trim();
  }

  const lastSpace = sliced.lastIndexOf(' ');
  return (lastSpace > MAX_TTS_CHARS * 0.8 ? sliced.slice(0, lastSpace) : sliced).trim();
};

/**
 * Convert text to MP3 Base64 audio using OpenAI TTS (tts-1) with Key Rotation on 429.
 */
const textToSpeech = async ({ text, voice = 'nova', speed = 1.05 } = {}) => {
  if (typeof text !== 'string' || text.trim().length === 0) {
    const err = new Error('A non-empty "text" string is required.');
    err.statusCode = 400;
    throw err;
  }

  const resolvedVoice =
    typeof voice === 'string' && voice.trim().length > 0 ? voice.trim().toLowerCase() : 'nova';

  if (!ALLOWED_TTS_VOICES.has(resolvedVoice)) {
    const err = new Error(
      `Invalid voice "${voice}". Supported voices: ${[...ALLOWED_TTS_VOICES].join(', ')}.`
    );
    err.statusCode = 400;
    throw err;
  }

  const parsedSpeed = speed === undefined || speed === null ? 1.05 : Number(speed);
  if (Number.isNaN(parsedSpeed) || parsedSpeed < 0.25 || parsedSpeed > 4.0) {
    const err = new Error('speed must be a number between 0.25 and 4.0.');
    err.statusCode = 400;
    throw err;
  }

  const apiKeys = getApiKeys();
  if (apiKeys.length === 0) {
    const err = new Error('OPENAI_API_KEYS is not configured on the server.');
    err.statusCode = 500;
    throw err;
  }

  const safeInput = truncateTtsText(text);
  const payload = {
    model: 'tts-1',
    voice: resolvedVoice,
    input: safeInput,
    speed: parsedSpeed,
    response_format: 'mp3',
  };

  const totalKeys = apiKeys.length;
  const startIndex = currentKeyIndex % totalKeys;
  let lastError = null;
  let quotaExceededCount = 0;

  for (let attempt = 0; attempt < totalKeys; attempt++) {
    const keyIndex = (startIndex + attempt) % totalKeys;
    const apiKey = apiKeys[keyIndex];

    try {
      const response = await fetch(OPENAI_TTS_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(payload),
      });

      if (response.status === 429) {
        quotaExceededCount += 1;
        console.warn(
          `[OpenAIProxy][TTS] API key #${keyIndex + 1} hit 429 Quota/Rate limit. Rotating to next key...`
        );
        currentKeyIndex = (keyIndex + 1) % totalKeys;
        lastError = new Error('OpenAI TTS API quota or rate limit exceeded (429).');
        lastError.statusCode = 429;
        continue;
      }

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        const message =
          errorData?.error?.message || `OpenAI TTS request failed with status ${response.status}`;
        const err = new Error(message);
        err.statusCode = response.status >= 400 && response.status < 600 ? response.status : 502;
        err.details = errorData?.error || null;
        throw err;
      }

      currentKeyIndex = (keyIndex + 1) % totalKeys;

      const arrayBuffer = await response.arrayBuffer();
      const audioBase64 = Buffer.from(arrayBuffer).toString('base64');

      return {
        audioBase64,
        mimeType: 'audio/mpeg',
      };
    } catch (error) {
      if (error.statusCode === 429) {
        lastError = error;
        continue;
      }
      throw error;
    }
  }

  if (quotaExceededCount === totalKeys) {
    const err = new Error('All configured OpenAI API keys have exceeded their quota (429). Please try again later.');
    err.statusCode = 429;
    throw err;
  }

  throw lastError || new Error('Failed to synthesize speech via OpenAI TTS API.');
};

/**
 * Transcribe uploaded audio buffer using OpenAI Whisper (whisper-1) with Key Rotation on 429.
 */
const speechToText = async ({
  buffer,
  originalname = 'audio.m4a',
  mimetype = 'audio/m4a',
  language = 'vi',
  prompt = DEFAULT_STT_PROMPT,
} = {}) => {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    const err = new Error('A non-empty audio file buffer is required.');
    err.statusCode = 400;
    throw err;
  }

  const apiKeys = getApiKeys();
  if (apiKeys.length === 0) {
    const err = new Error('OPENAI_API_KEYS is not configured on the server.');
    err.statusCode = 500;
    throw err;
  }

  const totalKeys = apiKeys.length;
  const startIndex = currentKeyIndex % totalKeys;
  let lastError = null;
  let quotaExceededCount = 0;

  for (let attempt = 0; attempt < totalKeys; attempt++) {
    const keyIndex = (startIndex + attempt) % totalKeys;
    const apiKey = apiKeys[keyIndex];

    try {
      const formData = new FormData();
      const audioBlob = new Blob([buffer], { type: mimetype || 'audio/m4a' });
      formData.append('file', audioBlob, originalname || 'audio.m4a');
      formData.append('model', 'whisper-1');
      formData.append('language', language);
      formData.append('prompt', prompt);

      const response = await fetch(OPENAI_STT_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
        },
        body: formData,
      });

      if (response.status === 429) {
        quotaExceededCount += 1;
        console.warn(
          `[OpenAIProxy][STT] API key #${keyIndex + 1} hit 429 Quota/Rate limit. Rotating to next key...`
        );
        currentKeyIndex = (keyIndex + 1) % totalKeys;
        lastError = new Error('OpenAI Whisper API quota or rate limit exceeded (429).');
        lastError.statusCode = 429;
        continue;
      }

      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        const message =
          data?.error?.message || `OpenAI Whisper request failed with status ${response.status}`;
        const err = new Error(message);
        err.statusCode = response.status >= 400 && response.status < 600 ? response.status : 502;
        err.details = data?.error || null;
        throw err;
      }

      currentKeyIndex = (keyIndex + 1) % totalKeys;

      return {
        text: typeof data?.text === 'string' ? data.text.trim() : '',
      };
    } catch (error) {
      if (error.statusCode === 429) {
        lastError = error;
        continue;
      }
      throw error;
    }
  }

  if (quotaExceededCount === totalKeys) {
    const err = new Error('All configured OpenAI API keys have exceeded their quota (429). Please try again later.');
    err.statusCode = 429;
    throw err;
  }

  throw lastError || new Error('Failed to transcribe audio via OpenAI Whisper API.');
};

module.exports = {
  generateContent,
  textToSpeech,
  speechToText,
  getCacheSize: () => responseCache.size,
  clearCache: () => responseCache.clear(),
};
