"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const fastify_1 = __importDefault(require("fastify"));
const cors_1 = __importDefault(require("@fastify/cors"));
const websocket_1 = __importDefault(require("@fastify/websocket"));
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const config_js_1 = require("./config.js");
const geminiLiveSession_js_1 = require("./services/geminiLiveSession.js");
const tutorPersona_js_1 = require("./prompts/tutorPersona.js");
const fastify = (0, fastify_1.default)({
    logger: true,
});
// Healthcheck endpoint
fastify.get('/health', async () => {
    const keysCount = (0, config_js_1.getAllApiKeys)().length;
    return {
        status: 'ok',
        service: 'AppIngles Live Audio Gateway (Cláudia)',
        model: config_js_1.CONFIG.geminiLiveModel,
        audioConfig: config_js_1.CONFIG.audio,
        apiKeyConfigured: keysCount > 0,
        apiKeysCount: keysCount,
    };
});
// Rota para baixar o APK compilado diretamente pelo navegador do celular (local ou na nuvem 24h)
fastify.get('/download-apk', async (_req, reply) => {
    const apkPath = path_1.default.resolve(process.cwd(), '../mobile/android/app/build/outputs/apk/release/app-release.apk');
    if (!fs_1.default.existsSync(apkPath)) {
        // Na nuvem (Render), redireciona diretamente para o instalador oficial hospedado no GitHub Releases (24h online)
        return reply.redirect(302, 'https://github.com/m4rcus-vinicius/appingles-claudia/releases/latest/download/Claudia-Ingles-Sem-Filtro.apk');
    }
    reply.header('Content-Type', 'application/vnd.android.package-archive');
    reply.header('Content-Disposition', 'attachment; filename="Claudia-Ingles-Sem-Filtro.apk"');
    return reply.send(fs_1.default.createReadStream(apkPath));
});
// Cache para checagem automática de atualizações do aplicativo móvel
let cachedReleaseInfo = null;
let lastReleaseFetchTime = 0;
fastify.get('/api/app-version', async () => {
    const now = Date.now();
    if (cachedReleaseInfo && now - lastReleaseFetchTime < 5 * 60 * 1000) {
        return cachedReleaseInfo;
    }
    try {
        const res = await fetch('https://api.github.com/repos/m4rcus-vinicius/appingles-claudia/releases/latest', {
            headers: {
                Accept: 'application/vnd.github+json',
                'User-Agent': 'AppIngles-Version-Checker',
            },
        });
        if (res.ok) {
            const data = (await res.json());
            const tag = String(data.tag_name || '').replace(/^v/i, '');
            const asset = (data.assets || []).find((a) => String(a.name).endsWith('.apk'));
            const downloadUrl = asset?.browser_download_url ||
                'https://github.com/m4rcus-vinicius/appingles-claudia/releases/latest/download/Claudia-Ingles-Sem-Filtro.apk';
            cachedReleaseInfo = {
                version: tag || '1.3.0',
                name: data.name || `Versão ${tag}`,
                notes: data.body ||
                    'Novidades e melhorias de desempenho no Cláudia - Inglês Sem Filtro.',
                downloadUrl,
                publishedAt: data.published_at || new Date().toISOString(),
            };
            lastReleaseFetchTime = now;
            return cachedReleaseInfo;
        }
    }
    catch (err) {
        fastify.log.warn(`Erro ao consultar GitHub Releases: ${err}`);
    }
    return {
        version: '1.5.0',
        name: 'Cláudia v1.5.0 (Legenda + Tradução na Tela)',
        notes: 'Mostra a última pergunta/fala da Cláudia na tela com botão de tradução em português.',
        downloadUrl: 'https://github.com/m4rcus-vinicius/appingles-claudia/releases/latest/download/Claudia-Ingles-Sem-Filtro.apk',
        publishedAt: new Date().toISOString(),
    };
});
// Endpoint sob demanda para traduzir a última fala/pergunta da Cláudia para português brasileiro
fastify.post('/api/translate', async (req, reply) => {
    const body = (req.body || {});
    const sourceText = typeof body.text === 'string' ? body.text.trim() : '';
    if (!sourceText) {
        return reply.status(400).send({ error: 'Texto vazio para tradução.' });
    }
    const allKeys = (0, config_js_1.getAllApiKeys)();
    const keysToTry = allKeys.length > 0 ? allKeys : [config_js_1.CONFIG.geminiApiKey].filter(Boolean);
    if (keysToTry.length === 0) {
        return reply.status(503).send({ error: 'Nenhuma chave de API configurada.' });
    }
    const fallbackModels = [
        { name: 'gemini-3.5-flash-lite', disableThinking: false },
        { name: 'gemini-flash-lite-latest', disableThinking: false },
        { name: 'gemini-3.1-flash-lite-preview', disableThinking: false },
        { name: 'gemini-3.5-flash', disableThinking: true },
        { name: 'gemini-3.6-flash', disableThinking: true },
        { name: 'gemini-3.7-flash', disableThinking: true },
        { name: 'gemini-3-flash-preview', disableThinking: false },
        { name: 'gemini-3.8-flash', disableThinking: true },
    ];
    const prompt = `Traduza a fala abaixo da tutora de inglês Cláudia para português brasileiro natural e claro (se alguma parte já estiver em português, apenas mantenha natural).
Retorne APENAS a tradução final, sem comentários extras nem aspas.

Texto:
${sourceText.slice(0, 1200)}`;
    for (const apiKey of keysToTry) {
        for (const modelCfg of fallbackModels) {
            try {
                const generationConfig = {
                    temperature: 0.1,
                    maxOutputTokens: 350,
                };
                if (modelCfg.disableThinking) {
                    generationConfig.thinkingConfig = { thinkingBudget: 0 };
                }
                const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${modelCfg.name}:generateContent?key=${encodeURIComponent(apiKey)}`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        safetySettings: tutorPersona_js_1.UNFILTERED_SAFETY_SETTINGS,
                        contents: [{ role: 'user', parts: [{ text: prompt }] }],
                        generationConfig,
                    }),
                });
                if (!res.ok)
                    continue;
                const data = (await res.json());
                const parts = data?.candidates?.[0]?.content?.parts || [];
                const textPart = parts.find((p) => p.text && !p.thought) || parts[0];
                const translation = String(textPart?.text || '').trim();
                if (translation.length > 0) {
                    return { translation };
                }
            }
            catch {
                continue;
            }
        }
    }
    return reply.status(502).send({
        error: 'Não foi possível traduzir agora. Tente novamente em alguns segundos.',
    });
});
/**
 * Endpoint WebSocket principal (/ws/tutor)
 * Conecta o App Mobile (React Native) ao Gemini Multimodal Live API sem expor a API Key no cliente.
 *
 * Protocolo Mobile -> Backend:
 * - Binário (Buffer): frame bruto PCM 16kHz 16-bit mono
 * - JSON:
 *   - { type: "audio_chunk", data: "<base64_pcm_16k>" }
 *   - { type: "set_intensity", intensity: "moderado" | "roast" }
 *   - { type: "client_barge_in" }
 *   - { type: "ping" }
 *
 * Protocolo Backend -> Mobile:
 * - JSON:
 *   - { type: "session_ready", sampleRateIn: 16000, sampleRateOut: 24000 }
 *   - { type: "status", status: "listening" | "thinking" | "speaking" }
 *   - { type: "audio_output", data: "<base64_pcm_24k>", sampleRate: 24000 }
 *   - { type: "barge_in" }
 *   - { type: "grammar_correction", correction: { id, timestamp, userSaid, correction, explanationPt, category } }
 *   - { type: "transcript", role: "user" | "tutor", text: "..." }
 *   - { type: "error", message: "..." }
 */
const registerRoutes = async () => {
    await fastify.register(cors_1.default, {
        origin: '*',
    });
    await fastify.register(websocket_1.default, {
        options: {
            maxPayload: 10 * 1024 * 1024, // 10MB max payload para buffers de áudio
        },
    });
    await fastify.register(async function (app) {
        app.get('/ws/tutor', { websocket: true }, (socket, req) => {
            const query = req.query;
            let currentIntensity = query?.intensity === 'iniciante'
                ? 'iniciante'
                : query?.intensity === 'moderado'
                    ? 'moderado'
                    : 'roast';
            const shouldWaitForInit = query?.waitInit === '1';
            app.log.info(`[Gateway] Novo cliente mobile conectado (intensity=${currentIntensity}, waitInit=${shouldWaitForInit})`);
            const sendToClient = (payload) => {
                if (socket.readyState === socket.OPEN) {
                    socket.send(JSON.stringify(payload));
                }
            };
            let geminiSession = null;
            let initTimeout = null;
            let isSocketClosed = false;
            const startGeminiSession = (memory) => {
                if (geminiSession || isSocketClosed)
                    return;
                if (initTimeout) {
                    clearTimeout(initTimeout);
                    initTimeout = null;
                }
                const hasMemory = Boolean(memory &&
                    ((memory.summary && memory.summary.trim().length > 0) ||
                        (memory.recentTurns && memory.recentTurns.length > 0) ||
                        (memory.sessionCount && memory.sessionCount > 0)));
                app.log.info(`[Gateway] Iniciando GeminiLiveSession (intensity=${currentIntensity}, hasMemory=${hasMemory})`);
                geminiSession = new geminiLiveSession_js_1.GeminiLiveSession(currentIntensity, {
                    onReady: () => {
                        sendToClient({
                            type: 'session_ready',
                            sampleRateIn: config_js_1.CONFIG.audio.inputSampleRate,
                            sampleRateOut: config_js_1.CONFIG.audio.outputSampleRate,
                            intensity: currentIntensity,
                        });
                    },
                    onAudioChunk: (pcm24kBase64) => {
                        sendToClient({
                            type: 'audio_output',
                            data: pcm24kBase64,
                            sampleRate: config_js_1.CONFIG.audio.outputSampleRate,
                        });
                    },
                    onTurnComplete: () => {
                        sendToClient({
                            type: 'turn_complete',
                        });
                    },
                    onStatusChange: (status) => {
                        sendToClient({
                            type: 'status',
                            status,
                        });
                    },
                    onInterrupted: () => {
                        // Notifica o app mobile imediatamente para limpar o buffer de reprodução (Barge-in)
                        sendToClient({
                            type: 'barge_in',
                        });
                    },
                    onTranscript: (role, text) => {
                        sendToClient({
                            type: 'transcript',
                            role,
                            text,
                        });
                    },
                    onMemorySummaryUpdate: (summary) => {
                        sendToClient({
                            type: 'memory_summary',
                            summary,
                        });
                    },
                    onGrammarCorrection: (correction) => {
                        sendToClient({
                            type: 'grammar_correction',
                            correction,
                        });
                    },
                    onError: (message) => {
                        sendToClient({
                            type: 'error',
                            message,
                        });
                    },
                    onClose: () => {
                        if (socket.readyState === socket.OPEN) {
                            socket.close(1000, 'Gemini Live session ended');
                        }
                    },
                }, memory);
                geminiSession.connect();
            };
            if (shouldWaitForInit) {
                // Aguarda até 1.5s pela mensagem 'session_init' com a memória salva no celular
                initTimeout = setTimeout(() => {
                    startGeminiSession(undefined);
                }, 1500);
            }
            else {
                // Retrocompatibilidade total com versões antigas do app (<= v1.3.0)
                startGeminiSession(undefined);
            }
            socket.on('message', (rawMessage, isBinary) => {
                // Suporte a envio de frames PCM binários puros (menor overhead de rede)
                if (isBinary) {
                    const pcmBase64 = Buffer.from(rawMessage).toString('base64');
                    geminiSession?.sendAudioChunk(pcmBase64);
                    return;
                }
                // Mensagens de controle ou chunks PCM codificados em JSON
                try {
                    const msg = JSON.parse(rawMessage.toString('utf-8'));
                    switch (msg.type) {
                        case 'session_init':
                            if (!geminiSession) {
                                startGeminiSession(msg.memory);
                            }
                            break;
                        case 'audio_chunk':
                            if (typeof msg.data === 'string' && msg.data.length > 0) {
                                geminiSession?.sendAudioChunk(msg.data);
                            }
                            break;
                        case 'set_intensity':
                            if (msg.intensity === 'iniciante' ||
                                msg.intensity === 'moderado' ||
                                msg.intensity === 'roast') {
                                currentIntensity = msg.intensity;
                                geminiSession?.updateIntensity(msg.intensity);
                            }
                            break;
                        case 'client_barge_in':
                            // O próprio cliente cortou a fala localmente
                            geminiSession?.handleClientBargeIn();
                            sendToClient({ type: 'status', status: 'listening' });
                            break;
                        case 'ping':
                            sendToClient({ type: 'pong', timestamp: Date.now() });
                            break;
                        default:
                            break;
                    }
                }
                catch {
                    app.log.warn('[Gateway] Mensagem JSON inválida recebida do cliente mobile');
                }
            });
            socket.on('close', () => {
                isSocketClosed = true;
                if (initTimeout) {
                    clearTimeout(initTimeout);
                    initTimeout = null;
                }
                app.log.info('[Gateway] Cliente mobile desconectado. Encerrando sessão Gemini Live.');
                geminiSession?.close();
            });
            socket.on('error', (err) => {
                isSocketClosed = true;
                if (initTimeout) {
                    clearTimeout(initTimeout);
                    initTimeout = null;
                }
                app.log.error(`[Gateway] Erro no socket mobile: ${err.message}`);
                geminiSession?.close();
            });
        });
    });
};
const startServer = async () => {
    try {
        await registerRoutes();
        await fastify.listen({ port: config_js_1.CONFIG.port, host: config_js_1.CONFIG.host });
        console.log(`\n🚀 Servidor Gateway AppIngles rodando em http://${config_js_1.CONFIG.host}:${config_js_1.CONFIG.port}`);
        console.log(`🎙️  WebSocket Live Audio Endpoint: ws://localhost:${config_js_1.CONFIG.port}/ws/tutor\n`);
        // Keep-alive automático na nuvem (Render Free Tier) a cada 10 minutos para evitar hibernação
        const externalUrl = process.env.RENDER_EXTERNAL_URL || 'https://claudia-ingles-backend.onrender.com';
        setInterval(() => {
            fetch(`${externalUrl}/health`).catch(() => {
                // ignore ping errors
            });
        }, 10 * 60 * 1000);
    }
    catch (err) {
        fastify.log.error(err);
        process.exit(1);
    }
};
void startServer();
