// clienteIA.js — Adaptador Google Gemini API (gemini-2.5-pro) para ACL Worker
// Mantiene la interfaz .messages.create() para preservar intactos todos los
// prompts, esquemas JSON estructurados, reintentos y lectura visual de PDFs.

'use strict';

const https = require('https');

const MODELO_POR_DEFECTO = process.env.GEMINI_MODEL || 'gemini-2.5-pro';
const TIMEOUT_MS = 600_000; // 10 min para leyes extensas
const REINTENTOS_RED = 3;

const SAFETY_SETTINGS_LEGALES = [
  { category: 'HARM_CATEGORY_HARASSMENT',        threshold: 'BLOCK_NONE' },
  { category: 'HARM_CATEGORY_HATE_SPEECH',       threshold: 'BLOCK_NONE' },
  { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_NONE' },
  { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_NONE' },
];

function limpiarSchemaParaGemini(nodo) {
  if (!nodo || typeof nodo !== 'object') return nodo;
  if (Array.isArray(nodo)) return nodo.map(limpiarSchemaParaGemini);

  const copia = {};
  for (const [clave, valor] of Object.entries(nodo)) {
    if (clave === 'additionalProperties' || clave === '$schema') continue;
    copia[clave] = limpiarSchemaParaGemini(valor);
  }
  return copia;
}

function convertirMensajesAGemini(messages) {
  return (messages || []).map(msg => {
    const role = msg.role === 'assistant' ? 'model' : 'user';
    if (typeof msg.content === 'string') {
      return { role, parts: [{ text: msg.content }] };
    }
    if (Array.isArray(msg.content)) {
      const parts = msg.content.map(bloque => {
        if (bloque.type === 'text') {
          return { text: String(bloque.text || '') };
        }
        if ((bloque.type === 'document' || bloque.type === 'image') && bloque.source?.type === 'base64') {
          return {
            inlineData: {
              mimeType: bloque.source.media_type || 'application/pdf',
              data: bloque.source.data,
            },
          };
        }
        return { text: JSON.stringify(bloque) };
      });
      return { role, parts };
    }
    return { role, parts: [{ text: String(msg.content || '') }] };
  });
}

function peticionHTTPS(urlCompleta, headers, payloadObj) {
  return new Promise((resolve, reject) => {
    const bodyStr = JSON.stringify(payloadObj);
    const urlObj = new URL(urlCompleta);

    const req = https.request(
      {
        hostname: urlObj.hostname,
        path: urlObj.pathname + urlObj.search,
        method: 'POST',
        headers: {
          ...headers,
          'Content-Length': Buffer.byteLength(bodyStr, 'utf8'),
        },
      },
      res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          resolve({ status: res.statusCode || 500, raw });
        });
      }
    );

    req.setTimeout(TIMEOUT_MS, () => {
      req.destroy(new Error(`Timeout esperando respuesta de Gemini API (${TIMEOUT_MS / 1000}s)`));
    });
    req.on('error', reject);
    req.write(bodyStr, 'utf8');
    req.end();
  });
}

function esperar(ms) {
  return new Promise(r => setTimeout(r, ms));
}

class ClienteGeminiCompatible {
  constructor() {
    this.messages = {
      create: params => this._crearMensaje(params),
    };
  }

  async _crearMensaje({ model, max_tokens = 8192, system, messages, output_config }) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new Error('Falta configurar la variable de entorno GEMINI_API_KEY en Railway.');
    }

    const modeloGemini = (model && model.startsWith('gemini-'))
      ? model
      : MODELO_POR_DEFECTO;

    const esTareaCorta = max_tokens <= 2500;
    const thinkingBudget = esTareaCorta ? 2048 : 8192;
    const maxOutputTokens = esTareaCorta ? 16384 : 65536;

    const generationConfig = {
      maxOutputTokens,
      thinkingConfig: { thinkingBudget },
    };

    if (output_config?.format?.type === 'json_schema' && output_config.format.schema) {
      generationConfig.responseMimeType = 'application/json';
      generationConfig.responseSchema = limpiarSchemaParaGemini(output_config.format.schema);
    }

    const payload = {
      contents: convertirMensajesAGemini(messages),
      generationConfig,
      safetySettings: SAFETY_SETTINGS_LEGALES,
    };

    if (system && String(system).trim()) {
      payload.systemInstruction = {
        parts: [{ text: String(system) }],
      };
    }

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${modeloGemini}:generateContent`;
    const headers = {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    };

    let ultimoError = null;
    for (let intento = 1; intento <= REINTENTOS_RED; intento++) {
      try {
        const { status, raw } = await peticionHTTPS(endpoint, headers, payload);

        if ([429, 500, 502, 503, 504].includes(status)) {
          throw new Error(`Gemini API respondió HTTP ${status}: ${raw.slice(0, 300)}`);
        }
        if (status < 200 || status >= 300) {
          const errFatal = new Error(`Gemini API error HTTP ${status}: ${raw.slice(0, 500)}`);
          errFatal.noReintentar = true;
          throw errFatal;
        }

        const data = JSON.parse(raw);

        if (data.promptFeedback?.blockReason) {
          console.warn(`   [Gemini] Solicitud bloqueada por promptFeedback: ${data.promptFeedback.blockReason}`);
          return { stop_reason: 'refusal', content: [], usage: { input_tokens: 0, output_tokens: 0 } };
        }

        const candidato = data.candidates?.[0];
        const finishReason = candidato?.finishReason || 'STOP';

        const partesTexto = (candidato?.content?.parts || [])
          .filter(p => !p.thought && typeof p.text === 'string');
        const textoFinal = partesTexto.map(p => p.text).join('');

        let stopReason = 'end_turn';
        if (finishReason === 'MAX_TOKENS') {
          stopReason = 'max_tokens';
        } else if (['SAFETY', 'RECITATION', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII'].includes(finishReason)) {
          stopReason = 'refusal';
        }

        const inputTokens = data.usageMetadata?.promptTokenCount || 0;
        const outputTokens = (data.usageMetadata?.candidatesTokenCount || 0) + (data.usageMetadata?.thoughtsTokenCount || 0);

        return {
          stop_reason: stopReason,
          content: textoFinal ? [{ type: 'text', text: textoFinal }] : [],
          usage: { input_tokens: inputTokens, output_tokens: outputTokens },
        };
      } catch (err) {
        ultimoError = err;
        if (err.noReintentar || intento === REINTENTOS_RED) break;
        const esperaMs = intento * 4000;
        console.warn(`   [Gemini] Intento ${intento}/${REINTENTOS_RED} falló (${err.message}) — reintentando en ${esperaMs / 1000}s...`);
        await esperar(esperaMs);
      }
    }

    throw ultimoError;
  }
}

module.exports = ClienteGeminiCompatible;