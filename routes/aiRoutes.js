const express = require('express');
const { generateContent } = require('../services/geminiProxy');

const router = express.Router();

/**
 * POST /api/ai/generate
 * Flexible Gemini AI Proxy endpoint supporting:
 * - contents: Gemini multi-turn chat history array
 * - prompt: single prompt string
 * - systemInstruction: optional string or Gemini systemInstruction object
 * - responseMimeType: optional MIME type (e.g., "application/json")
 * - inlineData: optional PDF/image Base64 object { mimeType, data } or array
 * - generationConfig: optional Gemini generationConfig overrides
 * - model: optional model name (defaults to gemini-2.5-flash)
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
    console.error(`[AI Route Error] (${statusCode}):`, error.message);

    return res.status(statusCode).json({
      success: false,
      message: error.message || 'Internal server error while calling Gemini API.',
      ...(error.details ? { details: error.details } : {}),
    });
  }
});

module.exports = router;
