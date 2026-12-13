const express = require('express');
const path = require('path');
const multer = require('multer');
const { generateContent, textToSpeech, speechToText } = require('../services/geminiProxy');

const router = express.Router();

const ALLOWED_AUDIO_EXTENSIONS = new Set(['.m4a', '.mp3', '.wav', '.webm']);
const ALLOWED_AUDIO_MIMES = new Set([
  'audio/m4a',
  'audio/x-m4a',
  'audio/mp4',
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/webm',
  'video/webm',
]);

const audioUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 25 * 1024 * 1024, // 25MB (OpenAI Whisper limit)
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const mime = (file.mimetype || '').toLowerCase();

    if (ALLOWED_AUDIO_EXTENSIONS.has(ext) || ALLOWED_AUDIO_MIMES.has(mime)) {
      return cb(null, true);
    }

    const err = new Error('Unsupported audio format. Supported formats: .m4a, .mp3, .wav, .webm.');
    err.statusCode = 400;
    return cb(err);
  },
});

const handleAudioUpload = (req, res, next) => {
  audioUpload.single('audio')(req, res, (err) => {
    if (!err) return next();

    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({
          success: false,
          message: 'Audio file is too large. Maximum allowed size is 25MB.',
        });
      }
      return res.status(400).json({
        success: false,
        message: `Audio upload error: ${err.message}`,
      });
    }

    return res.status(err.statusCode || 400).json({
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
 * Transcribe uploaded audio file (field "audio": .m4a, .mp3, .wav, .webm) using OpenAI Whisper.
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
      originalname: req.file.originalname,
      mimetype: req.file.mimetype,
    });

    return res.status(200).json({
      success: true,
      text: result.text,
    });
  } catch (error) {
    const statusCode = error.statusCode || 500;
    console.error(`[AI STT Error] (${statusCode}):`, error.message);

    return res.status(statusCode).json({
      success: false,
      message: error.message || 'Internal server error while transcribing audio.',
      ...(error.details ? { details: error.details } : {}),
    });
  }
});

module.exports = router;
