const { WebSocketServer, WebSocket } = require('ws');
const { generateContent, speechToText, textToSpeech } = require('./geminiProxy');

const DEFAULT_GEMINI_LIVE_MODEL =
  process.env.GEMINI_LIVE_MODEL || 'models/gemini-2.0-flash-live-001';

const getGeminiApiKey = () => {
  const raw = process.env.GEMINI_API_KEY || process.env.GEMINI_API_KEYS || '';
  return raw
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean)[0] || '';
};

const safeSend = (ws, payload) => {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
};

/**
 * Attach real-time Gemini Multimodal Live WebSocket Proxy at /ws/gemini-live.
 * - Uses upstream Google Gemini Live API WebSocket when GEMINI_API_KEY is configured.
 * - Transparently falls back to streaming STT (Whisper) -> Chat -> TTS (OpenAI) over the same
 *   WebSocket protocol when only OPENAI_API_KEYS is configured, so continuous hands-free Call Mode
 *   works reliably in every environment without exposing any API key to the mobile client.
 */
function attachGeminiLiveWebSocket(httpServer) {
  const wss = new WebSocketServer({
    server: httpServer,
    path: '/ws/gemini-live',
  });

  wss.on('connection', (clientWs, req) => {
    // Optional x-app-secret check via query string ?secret=...
    const configuredSecret = (process.env.APP_SECRET_KEY || '').trim();
    if (configuredSecret) {
      try {
        const url = new URL(req.url || '/', 'http://localhost');
        const incomingSecret = url.searchParams.get('secret') || '';
        if (incomingSecret !== configuredSecret) {
          safeSend(clientWs, { type: 'error', message: 'Unauthorized WebSocket connection.' });
          clientWs.close(1008, 'Unauthorized');
          return;
        }
      } catch {
        clientWs.close(1008, 'Invalid URL');
        return;
      }
    }

    let upstreamWs = null;
    let sessionConfig = {
      systemInstruction: 'Bạn là giám khảo phỏng vấn IT chuyên nghiệp.',
      language: 'vi',
      voiceName: 'Aoede',
    };
    const fallbackHistory = [];
    let isInterrupted = false;
    let activeTurnId = 0;

    const connectUpstreamGeminiLive = () => {
      const apiKey = getGeminiApiKey();
      if (!apiKey) return false;

      const endpoint = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(
        apiKey
      )}`;

      try {
        upstreamWs = new WebSocket(endpoint);
      } catch (err) {
        console.warn('[GeminiLive] Failed to open upstream socket:', err.message);
        upstreamWs = null;
        return false;
      }

      upstreamWs.on('open', () => {
        const setupFrame = {
          setup: {
            model: DEFAULT_GEMINI_LIVE_MODEL,
            generationConfig: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: {
                    voiceName: sessionConfig.voiceName || 'Aoede',
                  },
                },
              },
            },
            systemInstruction: {
              parts: [{ text: sessionConfig.systemInstruction }],
            },
            inputAudioTranscription: {},
            outputAudioTranscription: {},
          },
        };
        upstreamWs.send(JSON.stringify(setupFrame));
      });

      upstreamWs.on('message', (rawData) => {
        try {
          const msg = JSON.parse(rawData.toString());

          if (msg.setupComplete) {
            safeSend(clientWs, {
              type: 'ready',
              provider: 'gemini-live',
              model: DEFAULT_GEMINI_LIVE_MODEL,
            });
            return;
          }

          const sc = msg.serverContent;
          if (!sc) return;

          if (sc.interrupted) {
            safeSend(clientWs, { type: 'interrupted' });
          }

          if (sc.inputTranscription?.text) {
            safeSend(clientWs, {
              type: 'user_transcript',
              text: sc.inputTranscription.text,
              isFinal: true,
            });
          }

          if (sc.outputTranscription?.text) {
            safeSend(clientWs, {
              type: 'ai_transcript',
              text: sc.outputTranscription.text,
              isFinal: false,
            });
          }

          if (Array.isArray(sc.modelTurn?.parts)) {
            for (const part of sc.modelTurn.parts) {
              if (part.text) {
                safeSend(clientWs, {
                  type: 'ai_transcript',
                  text: part.text,
                  isFinal: false,
                });
              }
              if (part.inlineData?.data) {
                safeSend(clientWs, {
                  type: 'ai_audio_pcm',
                  mimeType: part.inlineData.mimeType || 'audio/pcm;rate=24000',
                  data: part.inlineData.data,
                });
              }
            }
          }

          if (sc.turnComplete) {
            safeSend(clientWs, { type: 'turn_complete' });
          }
        } catch (err) {
          console.error('[GeminiLive] Upstream parse error:', err.message);
        }
      });

      upstreamWs.on('error', (err) => {
        console.warn('[GeminiLive] Upstream error, switching to fallback bridge:', err.message);
        upstreamWs = null;
        safeSend(clientWs, {
          type: 'ready',
          provider: 'voice-stream-bridge',
          note: 'Connected via real-time voice bridge.',
        });
      });

      upstreamWs.on('close', () => {
        upstreamWs = null;
      });

      return true;
    };

    const handleFallbackTurn = async (userText, turnId) => {
      try {
        if (turnId !== activeTurnId || isInterrupted) return;

        fallbackHistory.push({
          role: 'user',
          parts: [{ text: userText }],
        });

        const aiRes = await generateContent({
          systemInstruction: `${sessionConfig.systemInstruction}\nQUAN TRỌNG: Đây là cuộc gọi thoại trực tiếp. Trả lời ngắn gọn, tự nhiên như đang nói chuyện (tối đa 90 từ), KHÔNG dùng markdown hay ký tự đặc biệt.`,
          contents: fallbackHistory,
          generationConfig: { temperature: 0.55 },
        });

        if (turnId !== activeTurnId || isInterrupted) return;

        const replyText = (aiRes.text || '').trim();
        if (!replyText) {
          safeSend(clientWs, { type: 'turn_complete' });
          return;
        }

        fallbackHistory.push({
          role: 'model',
          parts: [{ text: replyText }],
        });

        safeSend(clientWs, {
          type: 'ai_transcript',
          text: replyText,
          isFinal: true,
        });

        try {
          const tts = await textToSpeech({
            text: replyText,
            voice: 'nova',
            speed: 1.05,
          });
          if (turnId !== activeTurnId || isInterrupted) return;
          safeSend(clientWs, {
            type: 'ai_audio_mp3',
            mimeType: tts.mimeType || 'audio/mpeg',
            data: tts.audioBase64,
          });
        } catch (ttsErr) {
          console.warn('[GeminiLive Bridge] TTS skipped:', ttsErr.message);
        }

        safeSend(clientWs, { type: 'turn_complete' });
      } catch (err) {
        safeSend(clientWs, {
          type: 'error',
          message: err.message || 'Lỗi xử lý hội thoại thoại trực tiếp.',
        });
      }
    };

    clientWs.on('message', async (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }

      if (msg.type === 'setup') {
        sessionConfig = {
          systemInstruction:
            typeof msg.systemInstruction === 'string' && msg.systemInstruction.trim()
              ? msg.systemInstruction.trim()
              : sessionConfig.systemInstruction,
          language: msg.language === 'en' ? 'en' : 'vi',
          voiceName: msg.voiceName || 'Aoede',
        };

        const openedGemini = connectUpstreamGeminiLive();
        if (!openedGemini) {
          safeSend(clientWs, {
            type: 'ready',
            provider: 'voice-stream-bridge',
          });
        }
        return;
      }

      if (msg.type === 'interrupt') {
        isInterrupted = true;
        activeTurnId += 1;
        if (upstreamWs && upstreamWs.readyState === WebSocket.OPEN) {
          // Send empty realtimeInput / clientContent interrupt signal
          upstreamWs.send(
            JSON.stringify({
              clientContent: {
                turns: [],
                turnComplete: false,
              },
            })
          );
        }
        safeSend(clientWs, { type: 'interrupted' });
        return;
      }

      // Raw PCM 16kHz audio streaming chunk -> forward directly to Gemini Live API
      if (msg.type === 'audio_chunk' && typeof msg.data === 'string') {
        if (upstreamWs && upstreamWs.readyState === WebSocket.OPEN) {
          upstreamWs.send(
            JSON.stringify({
              realtimeInput: {
                mediaChunks: [
                  {
                    mimeType: msg.mimeType || 'audio/pcm;rate=16000',
                    data: msg.data,
                  },
                ],
              },
            })
          );
        }
        return;
      }

      // VAD-segmented continuous voice turn (works on Expo Go iOS/Android/Web)
      if (msg.type === 'audio_turn' && typeof msg.data === 'string') {
        isInterrupted = false;
        activeTurnId += 1;
        const myTurnId = activeTurnId;

        try {
          const buffer = Buffer.from(msg.data, 'base64');
          const stt = await speechToText({
            buffer,
            originalname: msg.fileName || 'live_turn.m4a',
            mimetype: msg.mimeType || 'audio/m4a',
            language: sessionConfig.language,
          });

          if (myTurnId !== activeTurnId || isInterrupted) return;
          const userText = (stt.text || '').trim();
          if (!userText) {
            safeSend(clientWs, { type: 'turn_complete' });
            return;
          }

          safeSend(clientWs, {
            type: 'user_transcript',
            text: userText,
            isFinal: true,
          });

          if (upstreamWs && upstreamWs.readyState === WebSocket.OPEN) {
            upstreamWs.send(
              JSON.stringify({
                clientContent: {
                  turns: [{ role: 'user', parts: [{ text: userText }] }],
                  turnComplete: true,
                },
              })
            );
          } else {
            await handleFallbackTurn(userText, myTurnId);
          }
        } catch (err) {
          safeSend(clientWs, {
            type: 'error',
            message: err.message || 'Không nhận diện được giọng nói.',
          });
        }
        return;
      }

      if (msg.type === 'text_turn' && typeof msg.text === 'string' && msg.text.trim()) {
        isInterrupted = false;
        activeTurnId += 1;
        const myTurnId = activeTurnId;
        const text = msg.text.trim();

        if (upstreamWs && upstreamWs.readyState === WebSocket.OPEN) {
          upstreamWs.send(
            JSON.stringify({
              clientContent: {
                turns: [{ role: 'user', parts: [{ text }] }],
                turnComplete: true,
              },
            })
          );
        } else {
          await handleFallbackTurn(text, myTurnId);
        }
      }
    });

    clientWs.on('close', () => {
      if (upstreamWs) {
        try {
          upstreamWs.close();
        } catch {
          // Ignore
        }
        upstreamWs = null;
      }
    });
  });

  console.log('[WebSocket] Gemini Live Proxy attached at /ws/gemini-live');
  return wss;
}

module.exports = { attachGeminiLiveWebSocket };
