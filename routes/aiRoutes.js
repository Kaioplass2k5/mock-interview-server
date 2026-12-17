const express = require('express');
const multer = require('multer');
const {
  generateContent,
  textToSpeech,
  speechToText,
  parsePdfBuffer,
  sanitizeBase64,
} = require('../services/geminiProxy');

const router = express.Router();

const uploadAudio = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024, // 10MB
  },
}).single('audio');

const handleAudioUpload = (req, res, next) => {
  uploadAudio(req, res, (err) => {
    if (!err) return next();

    console.error('[STT Error]', err);
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({
        success: false,
        message: 'Audio file is too large. Maximum allowed size is 10MB.',
      });
    }

    return res.status(400).json({
      success: false,
      message: err.message || 'Invalid audio file upload.',
    });
  });
};

/**
 * POST /api/ai/generate
 * Flexible AI Proxy endpoint supporting contents, prompt, systemInstruction,
 * responseMimeType, inlineData (PDF Base64), generationConfig, and model.
 */
router.post('/generate', async (req, res) => {
  try {
    const {
      contents,
      prompt,
      systemInstruction,
      responseMimeType,
      inlineData,
      generationConfig,
      model,
    } = req.body || {};

    const hasContents = Array.isArray(contents) && contents.length > 0;
    const hasPrompt = typeof prompt === 'string' && prompt.trim().length > 0;

    if (!hasContents && !hasPrompt) {
      return res.status(400).json({
        success: false,
        message: 'Request body must include either a non-empty "prompt" string or a non-empty "contents" array.',
      });
    }

    const result = await generateContent({
      contents,
      prompt,
      systemInstruction,
      responseMimeType,
      inlineData,
      generationConfig,
      model,
    });

    return res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    const statusCode = error.statusCode || 500;
    console.error(`[AI Generate Error] (${statusCode}):`, error.message);

    return res.status(statusCode).json({
      success: false,
      message: error.message || 'Internal server error while calling AI API.',
      ...(error.details ? { details: error.details } : {}),
    });
  }
});

/**
 * POST /api/ai/tts
 * Synthesize high-quality AI voice (OpenAI tts-1) and return MP3 as Base64.
 * Body: { text, voice = "nova", speed = 1.05 }
 */
router.post('/tts', async (req, res) => {
  try {
    const { text, voice = 'nova', speed = 1.05 } = req.body || {};

    if (typeof text !== 'string' || text.trim().length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Request body must include a non-empty "text" string.',
      });
    }

    const result = await textToSpeech({ text, voice, speed });

    return res.status(200).json({
      success: true,
      audioBase64: result.audioBase64,
      mimeType: result.mimeType,
    });
  } catch (error) {
    const statusCode = error.statusCode || 500;
    console.error(`[AI TTS Error] (${statusCode}):`, error.message);

    return res.status(statusCode).json({
      success: false,
      message: error.message || 'Internal server error while generating speech.',
      ...(error.details ? { details: error.details } : {}),
    });
  }
});

/**
 * POST /api/ai/stt
 * Transcribe uploaded audio file (field "audio", e.g., .m4a from Expo) using OpenAI Whisper SDK + toFile.
 */
router.post('/stt', handleAudioUpload, async (req, res) => {
  try {
    if (!req.file || !req.file.buffer || req.file.buffer.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Audio file is required under multipart form field "audio".',
      });
    }

    const result = await speechToText({
      buffer: req.file.buffer,
      originalname: req.file.originalname || 'recording.m4a',
      mimetype: req.file.mimetype || 'audio/m4a',
    });

    return res.status(200).json({
      success: true,
      text: result.text,
    });
  } catch (err) {
    console.error('[STT Error]', err);
    return res.status(500).json({
      success: false,
      message: err.message || 'Internal server error while transcribing audio.',
    });
  }
});

/**
 * POST /api/ai/parse-pdf
 * Extract plain text from a Base64 PDF CV for Campaign Mode / HR Booking.
 */
router.post('/parse-pdf', async (req, res) => {
  try {
    const { pdfBase64 } = req.body || {};
    const clean = sanitizeBase64(pdfBase64);
    if (!clean) {
      return res.status(400).json({
        success: false,
        message: 'pdfBase64 is required.',
      });
    }

    const buffer = Buffer.from(clean, 'base64');
    const text = await parsePdfBuffer(buffer);

    return res.status(200).json({
      success: true,
      text: text || '',
    });
  } catch (err) {
    console.error('[Parse PDF Error]:', err.message);
    return res.status(400).json({
      success: false,
      message: err.message || 'Không thể đọc nội dung file PDF.',
    });
  }
});

module.exports = router;
