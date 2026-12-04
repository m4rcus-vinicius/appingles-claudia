"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.GeminiLiveSession = void 0;
const ws_1 = __importDefault(require("ws"));
const config_js_1 = require("../config.js");
const tutorPersona_js_1 = require("../prompts/tutorPersona.js");
// Frame de 100ms de silêncio digital puro em 16kHz 16-bit mono (3200 bytes de zeros)
const SILENT_100MS_PCM_16K_BASE64 = Buffer.alloc(3200, 0).toString('base64');
/**
 * Gerencia uma sessão WebSocket bidirecional com a Gemini Multimodal Live API
 * (BidiGenerateContent):
 * - Distribui automaticamente múltiplos usuários simultâneos entre o pool de chaves GEMINI_API_KEY.
 * - Consolida os pacotes de áudio de cada fala da Cláudia em um único bloco contínuo
 *   para garantir que frases longas NUNCA sejam cortadas na metade no celular.
 * - Bloqueia eco acústico no servidor durante a geração e reprodução da fala da Cláudia,
 *   evitando auto-interrupções falsas por ruído ou retorno do alto-falante.
 */
class GeminiLiveSession {
    geminiWs = null;
    isSetupComplete = false;
    isClosedByClient = false;
    hasSentInitialGreeting = false;
    intensity;
    callbacks;
    sessionApiKey = '';
    // Buffer de consolidação de áudio do turno atual da Cláudia
    currentTurnPcmBuffers = [];
    isGeneratingModelTurn = false;
    muteMicUntilTimestamp = 0;
    currentUserTranscript = '';
    lastUserTranscript = '';
    currentTutorTranscript = '';
    // Memória de conversas anteriores enviada pelo celular + histórico desta sessão
    memory;
    currentSummary = '';
    sessionTurns = [];
    completedUserTurnsCount = 0;
    constructor(intensity, callbacks, memory) {
        this.intensity = intensity;
        this.callbacks = callbacks;
        this.memory = memory;
        this.currentSummary = (memory?.summary || '').trim();
    }
    connect(rotateKey = false) {
        if (!this.sessionApiKey) {
            this.sessionApiKey = (0, config_js_1.acquireLeastLoadedApiKey)();
        }
        else if (rotateKey) {
            (0, config_js_1.releaseApiKey)(this.sessionApiKey);
            this.sessionApiKey = (0, config_js_1.getNextFallbackApiKey)(this.sessionApiKey);
        }
        if (!this.sessionApiKey) {
            this.callbacks.onError('GEMINI_API_KEY não configurada no servidor backend (.env). Configure sua chave do Google AI Studio.');
            return;
        }
        this.isClosedByClient = false;
        const url = `${config_js_1.CONFIG.geminiWsEndpoint}?key=${encodeURIComponent(this.sessionApiKey)}`;
        this.geminiWs = new ws_1.default(url);
        this.geminiWs.on('open', () => {
            this.sendSetupMessage();
        });
        this.geminiWs.on('message', (data) => {
            this.handleGeminiMessage(data);
        });
        this.geminiWs.on('error', (err) => {
            console.error('[GeminiLiveSession] Erro no WebSocket Gemini:', err.message);
        });
        this.geminiWs.on('close', (code, reason) => {
            const reasonStr = reason.toString();
            console.log(`[GeminiLiveSession] Conexão encerrada (code=${code}, reason=${reasonStr})`);
            this.isSetupComplete = false;
            this.currentTurnPcmBuffers = [];
            this.isGeneratingModelTurn = false;
            if (!this.isClosedByClient) {
                console.log('[GeminiLiveSession] Reconectando automaticamente ao Gemini Live em 600ms (rotacionando chave se houver pool)...');
                setTimeout(() => {
                    if (!this.isClosedByClient) {
                        this.connect(true);
                    }
                }, 600);
                return;
            }
            this.callbacks.onClose();
        });
    }
    sendSetupMessage() {
        const setupPayload = {
            setup: {
                model: config_js_1.CONFIG.geminiLiveModel,
                generationConfig: {
                    responseModalities: ['AUDIO'],
                    temperature: 0.9,
                    maxOutputTokens: 4096,
                    // Desativa thinking interno no modelo Live para não consumir o limite de tokens da fala
                    // (evitando cortes no meio da frase) e reduzir a latência da resposta em voz
                    thinkingConfig: {
                        thinkingBudget: 0,
                    },
                    speechConfig: {
                        voiceConfig: {
                            prebuiltVoiceConfig: {
                                voiceName: config_js_1.CONFIG.geminiVoiceName,
                            },
                        },
                    },
                },
                safetySettings: tutorPersona_js_1.UNFILTERED_SAFETY_SETTINGS,
                systemInstruction: {
                    parts: [
                        {
                            text: (0, tutorPersona_js_1.buildTutorSystemInstruction)(this.intensity, this.memory),
                        },
                    ],
                },
                inputAudioTranscription: {},
                outputAudioTranscription: {},
                realtimeInputConfig: {
                    automaticActivityDetection: {
                        disabled: false,
                        startOfSpeechSensitivity: 'START_SENSITIVITY_HIGH',
                        endOfSpeechSensitivity: 'END_SENSITIVITY_HIGH',
                        prefixPaddingMs: 250,
                        silenceDurationMs: 750,
                    },
                    // Desativa interrupção automática por ruído no meio da geração do turno da IA;
                    // o usuário pode cortar a fala a qualquer momento pelo botão "Cortar Fala"
                    activityHandling: 'NO_INTERRUPTION',
                },
            },
        };
        this.sendRawJson(setupPayload);
    }
    /**
     * Dispara uma saudação inicial apenas na primeira conexão da sessão
     */
    triggerInitialGreeting() {
        if (!this.isSetupComplete || this.hasSentInitialGreeting)
            return;
        this.hasSentInitialGreeting = true;
        this.isGeneratingModelTurn = true;
        const hasHistory = Boolean(this.memory &&
            ((this.memory.summary && this.memory.summary.trim().length > 0) ||
                (this.memory.recentTurns && this.memory.recentTurns.length > 0) ||
                (this.memory.sessionCount && this.memory.sessionCount > 0)));
        let greetingText;
        if (hasHistory) {
            greetingText =
                this.intensity === 'iniciante'
                    ? '[SYSTEM: O aluno VOLTOU para mais uma aula no MODO INICIANTE! Você JÁ o conhece das conversas anteriores (consulte a seção MEMÓRIA). PROIBIDO se apresentar novamente como se fosse a primeira vez! Cumprimente-o com muito carinho pelo retorno (ex: "Oi, que bom te ver de volta!"), retome naturalmente algum assunto anterior se fizer sentido, e faça uma pergunta bem simples em inglês (com ajudinha rápida em português) para continuar praticando.]'
                    : '[SYSTEM: O aluno VOLTOU para mais uma conversa! Você JÁ o conhece das sessões anteriores (consulte a seção MEMÓRIA). PROIBIDO se apresentar novamente como se fosse a primeira vez! Dê um oi rápido e autêntico no seu estilo (mencionando brevemente algum assunto ou erro da última conversa se fizer sentido) e já emende uma pergunta curta e direta em inglês para puxar papo!]';
        }
        else {
            greetingText =
                this.intensity === 'iniciante'
                    ? '[SYSTEM: O aluno acabou de abrir o microfone pela PRIMEIRA VEZ no MODO INICIANTE. Cumprimente-o com muito carinho, paciência e simpatia. Fale em português acolhedor e um inglês bem básico (ex: "Hi! Welcome! Eu sou a Cláudia e estou aqui para te ajudar a falar inglês do zero! Pode falar com calma, até em português se quiser! How are you today? Como você está hoje?").]'
                    : '[SYSTEM: O aluno acabou de abrir o microfone pela PRIMEIRA VEZ. Comece a conversa em inglês com energia, se apresentando rapidamente como Cláudia e fazendo uma pergunta curta e direta sobre o dia dele para testar o inglês dele.]';
        }
        const greetingPrompt = {
            clientContent: {
                turns: [
                    {
                        role: 'user',
                        parts: [
                            {
                                text: greetingText,
                            },
                        ],
                    },
                ],
                turnComplete: true,
            },
        };
        this.callbacks.onStatusChange('thinking');
        this.sendRawJson(greetingPrompt);
    }
    /**
     * Recebe chunks PCM 16kHz 16-bit mono (em base64) vindos do app mobile e repassa ao Gemini Live.
     * Enquanto a Cláudia está gerando ou reproduzindo sua fala no celular, envia silêncio digital
     * para evitar que o eco do alto-falante interrompa ou corte a frase dela na metade.
     */
    sendAudioChunk(pcm16kBase64) {
        if (!this.isSetupComplete || !this.geminiWs || this.geminiWs.readyState !== ws_1.default.OPEN) {
            return;
        }
        const shouldMuteEcho = this.isGeneratingModelTurn || Date.now() < this.muteMicUntilTimestamp;
        const dataToSend = shouldMuteEcho ? SILENT_100MS_PCM_16K_BASE64 : pcm16kBase64;
        const realtimeAudioMessage = {
            realtimeInput: {
                mediaChunks: [
                    {
                        mimeType: `audio/pcm;rate=${config_js_1.CONFIG.audio.inputSampleRate}`,
                        data: dataToSend,
                    },
                ],
            },
        };
        this.sendRawJson(realtimeAudioMessage);
    }
    /**
     * Libera imediatamente a escuta do microfone quando o usuário toca em "Cortar Fala"
     */
    handleClientBargeIn() {
        this.currentTurnPcmBuffers = [];
        this.isGeneratingModelTurn = false;
        this.muteMicUntilTimestamp = 0;
    }
    /**
     * Atualiza dinamicamente o modo de intensidade do humor (Iniciante vs Moderado vs Roast) durante a sessão
     */
    updateIntensity(newIntensity) {
        this.intensity = newIntensity;
        if (!this.isSetupComplete)
            return;
        let updateText = '';
        if (newIntensity === 'roast') {
            updateText =
                '[SYSTEM UPDATE: O usuário mudou a configuração para MODO SEM FILTRO / ROAST. Aumente o nível de deboche, sarcasmo e palavrões coloquiais em português nas próximas correções!]';
        }
        else if (newIntensity === 'moderado') {
            updateText =
                '[SYSTEM UPDATE: O usuário mudou a configuração para MODO MODERADO. Mantenha o tom irônico e divertido nas correções em português, mas reduza os palavrões pesados.]';
        }
        else {
            updateText =
                '[SYSTEM UPDATE: O usuário mudou a configuração para MODO INICIANTE. A partir de agora, seja extremamente paciente, acolhedora e encorajadora. ZERAR qualquer deboche, palavrão ou bronca. Se o aluno falar em português ou travar, ajude com carinho a passar para o inglês básico e mande ele repetir com carinho!]';
        }
        const modeNotification = {
            clientContent: {
                turns: [
                    {
                        role: 'user',
                        parts: [
                            {
                                text: updateText,
                            },
                        ],
                    },
                ],
                turnComplete: false,
            },
        };
        this.sendRawJson(modeNotification);
    }
    /**
     * Processa as mensagens em tempo real enviadas pela Gemini Multimodal Live API
     */
    handleGeminiMessage(rawData) {
        try {
            const textData = rawData.toString('utf-8');
            const response = JSON.parse(textData);
            // 1. Confirmação de Setup concluído
            if (response.setupComplete !== undefined) {
                this.isSetupComplete = true;
                this.callbacks.onReady();
                this.callbacks.onStatusChange('listening');
                this.triggerInitialGreeting();
                return;
            }
            // 2. Conteúdo do Servidor
            const serverContent = response.serverContent;
            if (serverContent) {
                // Se o servidor sinalizar interrupção explícita, descarta buffers parciais para nunca vazar meia frase
                if (serverContent.interrupted === true) {
                    this.currentTurnPcmBuffers = [];
                    this.currentTutorTranscript = '';
                    this.isGeneratingModelTurn = false;
                    this.callbacks.onInterrupted();
                    return;
                }
                if (serverContent.inputTranscription?.text) {
                    this.currentUserTranscript += serverContent.inputTranscription.text;
                }
                if (serverContent.outputTranscription?.text) {
                    this.currentTutorTranscript += serverContent.outputTranscription.text;
                }
                // Acumula todas as partes de áudio PCM 24kHz da resposta da Cláudia
                const parts = serverContent.modelTurn?.parts;
                if (Array.isArray(parts)) {
                    for (const part of parts) {
                        if (part.inlineData?.data && part.inlineData?.mimeType?.startsWith('audio/pcm')) {
                            if (!this.isGeneratingModelTurn) {
                                this.isGeneratingModelTurn = true;
                                this.callbacks.onStatusChange('thinking');
                            }
                            this.currentTurnPcmBuffers.push(Buffer.from(part.inlineData.data, 'base64'));
                        }
                    }
                }
                // Assim que a frase completa da Cláudia termina de ser gerada, envia o áudio inteiro
                // consolidado em uma única mensagem contínua para o celular tocar do início ao fim sem cortes!
                if (serverContent.turnComplete === true) {
                    this.isGeneratingModelTurn = false;
                    if (this.currentTurnPcmBuffers.length > 0) {
                        const fullTurnPcm = Buffer.concat(this.currentTurnPcmBuffers);
                        this.currentTurnPcmBuffers = [];
                        // Calcula a duração exata do áudio em ms (24000 Hz * 2 bytes = 48 bytes/ms)
                        // + 1200ms de margem para latência de rede 4G/Wi-Fi e início do player no celular
                        const playbackDurationMs = Math.ceil(fullTurnPcm.length / 48) + 1200;
                        this.muteMicUntilTimestamp = Date.now() + playbackDurationMs;
                        this.callbacks.onStatusChange('speaking');
                        this.callbacks.onAudioChunk(fullTurnPcm.toString('base64'));
                    }
                    this.callbacks.onTurnComplete();
                    const rawUserTxt = this.currentUserTranscript.trim();
                    const userTxt = rawUserTxt || this.lastUserTranscript;
                    if (rawUserTxt) {
                        this.lastUserTranscript = rawUserTxt;
                        this.callbacks.onTranscript('user', rawUserTxt);
                        this.sessionTurns.push({
                            role: 'user',
                            text: rawUserTxt,
                            timestamp: new Date().toISOString(),
                        });
                        this.completedUserTurnsCount += 1;
                    }
                    const tutorTxt = this.currentTutorTranscript.trim();
                    this.currentUserTranscript = '';
                    this.currentTutorTranscript = '';
                    if (tutorTxt.length > 5) {
                        this.callbacks.onTranscript('tutor', tutorTxt);
                        this.sessionTurns.push({
                            role: 'tutor',
                            text: tutorTxt,
                            timestamp: new Date().toISOString(),
                        });
                        console.log(`[GeminiLiveSession] Turno finalizado | Aluno: "${userTxt}" | Cláudia: "${tutorTxt}"`);
                        void this.extractCorrectionIfAny(userTxt, tutorTxt);
                        // Atualiza o resumo compacto de memória a cada 2 falas do aluno
                        if (this.completedUserTurnsCount > 0 &&
                            this.completedUserTurnsCount % 2 === 0 &&
                            this.callbacks.onMemorySummaryUpdate) {
                            void this.updateMemorySummaryInBackground();
                        }
                    }
                }
            }
        }
        catch (err) {
            console.error('[GeminiLiveSession] Falha ao processar mensagem JSON do Gemini:', err);
        }
    }
    /**
     * Analisa em background (sem travar o áudio) se a Cláudia deu alguma bronca/correção em português
     * neste turno e envia para o Painel de Feedback do celular.
     *
     * Camada 1: Usa BidiGenerateContent (Live API WebSocket) com Function Calling — não possui o limite
     *           de 20 requisições/dia da API REST gratuita e responde em ~2-3s.
     * Camada 2: Se necessário, faz fallback automático entre múltiplos modelos Flash REST com thinkingBudget: 0.
     */
    async extractCorrectionIfAny(userSaid, tutorSaid) {
        try {
            // Usa primeiro o pool de 8 modelos REST (0 consumo de WebSockets simultâneos e ~0.9s de resposta);
            // se a cota diária REST de todas as chaves acabar, usa o extrator Live WebSocket ilimitado!
            let parsed = await this.extractViaRestPool(userSaid, tutorSaid);
            if (!parsed) {
                parsed = await this.extractViaLiveWs(userSaid, tutorSaid);
            }
            if (parsed?.hasCorrection && (parsed.correction || parsed.explanationPt)) {
                const validCategories = ['grammar', 'vocabulary', 'pronunciation', 'naturalness'];
                const rawCategory = String(parsed.category || 'grammar').toLowerCase();
                const category = (validCategories.includes(rawCategory) ? rawCategory : 'grammar');
                const correctionPayload = {
                    id: `corr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                    timestamp: new Date().toISOString(),
                    userSaid: String(parsed.userSaid || userSaid || 'Expressão incorreta').trim(),
                    correction: String(parsed.correction || 'Veja a explicação abaixo').trim(),
                    explanationPt: String(parsed.explanationPt || 'Correção feita pela Cláudia durante a conversa.').trim(),
                    category,
                };
                console.log('[GeminiLiveSession] Nova correção anotada no painel:', correctionPayload);
                this.callbacks.onGrammarCorrection(correctionPayload);
            }
        }
        catch (err) {
            console.error('[GeminiLiveSession] Erro ao extrair correção:', err);
        }
    }
    /**
     * Extrator via Gemini Multimodal Live WebSocket (sem limite de 20 req/dia no Free Tier)
     */
    extractViaLiveWs(userSaid, tutorSaid) {
        return new Promise((resolve) => {
            const extractorKey = (0, config_js_1.getNextFallbackApiKey)(this.sessionApiKey) || this.sessionApiKey || config_js_1.CONFIG.geminiApiKey;
            const url = `${config_js_1.CONFIG.geminiWsEndpoint}?key=${encodeURIComponent(extractorKey)}`;
            const ws = new ws_1.default(url);
            let resolved = false;
            const finish = (result) => {
                if (resolved)
                    return;
                resolved = true;
                clearTimeout(timeout);
                try {
                    ws.removeAllListeners();
                    if (ws.readyState === ws_1.default.OPEN || ws.readyState === ws_1.default.CONNECTING) {
                        ws.close();
                    }
                }
                catch {
                    // ignore close errors
                }
                resolve(result);
            };
            const timeout = setTimeout(() => finish(null), 7000);
            ws.on('error', () => finish(null));
            ws.on('close', () => finish(null));
            ws.on('open', () => {
                ws.send(JSON.stringify({
                    setup: {
                        model: config_js_1.CONFIG.geminiLiveModel,
                        generationConfig: {
                            responseModalities: ['AUDIO'],
                            temperature: 0.1,
                        },
                        safetySettings: tutorPersona_js_1.UNFILTERED_SAFETY_SETTINGS,
                        tools: [
                            {
                                functionDeclarations: [
                                    {
                                        name: 'report_correction_analysis',
                                        description: 'Obrigatoriamente chamada para reportar se houve ou não correção, bronca, tradução ou dica de inglês na fala da Cláudia.',
                                        parameters: {
                                            type: 'OBJECT',
                                            properties: {
                                                hasCorrection: {
                                                    type: 'BOOLEAN',
                                                    description: 'true se a Cláudia corrigiu um erro, ensinou como dizer algo em inglês, deu dica/bronca ou pediu para o aluno repetir uma frase correta em inglês. false se ela apenas conversou normalmente em inglês ou apenas elogiou/comemorou que o aluno repetiu a frase corretamente.',
                                                },
                                                userSaid: {
                                                    type: 'STRING',
                                                    description: 'A frase ou palavra dita pelo aluno (com erro ou em português). Extraia da fala do aluno ou da citação feita pela Cláudia.',
                                                },
                                                correction: {
                                                    type: 'STRING',
                                                    description: 'A forma correta em inglês ensinada ou sugerida pela Cláudia.',
                                                },
                                                explanationPt: {
                                                    type: 'STRING',
                                                    description: 'A explicação, dica carinhosa ou bronca em português que a Cláudia deu para o aluno.',
                                                },
                                                category: {
                                                    type: 'STRING',
                                                    enum: ['grammar', 'vocabulary', 'pronunciation', 'naturalness'],
                                                },
                                            },
                                            required: [
                                                'hasCorrection',
                                                'userSaid',
                                                'correction',
                                                'explanationPt',
                                                'category',
                                            ],
                                        },
                                    },
                                ],
                            },
                        ],
                        systemInstruction: {
                            parts: [
                                {
                                    text: 'Você é o analisador de correções da tutora Cláudia. Para TODA mensagem recebida, chame imediatamente report_correction_analysis. Marque hasCorrection=true sempre que a Cláudia corrigir um erro ou ensinar a forma correta em inglês. Se ela apenas elogiar que o aluno acertou a repetição ou falar apenas em inglês sem corrigir erro, marque hasCorrection=false.',
                                },
                            ],
                        },
                    },
                }));
            });
            ws.on('message', (raw) => {
                try {
                    const msg = JSON.parse(raw.toString('utf-8'));
                    if (msg.setupComplete !== undefined) {
                        ws.send(JSON.stringify({
                            clientContent: {
                                turns: [
                                    {
                                        role: 'user',
                                        parts: [
                                            {
                                                text: `Analise este turno e chame report_correction_analysis imediatamente:\n${userSaid ? `Transcrição do aluno: "${userSaid}"\n` : ''}Transcrição da resposta da Cláudia: "${tutorSaid}"`,
                                            },
                                        ],
                                    },
                                ],
                                turnComplete: true,
                            },
                        }));
                        return;
                    }
                    if (msg.toolCall?.functionCalls?.length) {
                        finish(msg.toolCall.functionCalls[0].args);
                        return;
                    }
                    if (msg.serverContent?.turnComplete === true) {
                        finish(null);
                    }
                }
                catch {
                    finish(null);
                }
            });
        });
    }
    /**
     * Pool de 8 modelos Flash REST combinado com todas as chaves configuradas no pool
     * (zero conexões WebSocket extras, garantindo máxima capacidade para múltiplos usuários simultâneos)
     */
    async extractViaRestPool(userSaid, tutorSaid) {
        const fallbackModels = [
            { name: 'gemini-3.5-flash-lite', disableThinking: false },
            { name: 'gemini-flash-lite-latest', disableThinking: false },
            { name: 'gemini-3.1-flash-lite-preview', disableThinking: false },
            { name: 'gemini-3.6-flash', disableThinking: true },
            { name: 'gemini-3.5-flash', disableThinking: true },
            { name: 'gemini-3.7-flash', disableThinking: true },
            { name: 'gemini-3-flash-preview', disableThinking: false },
            { name: 'gemini-3.8-flash', disableThinking: true },
        ];
        const promptText = `Analise a fala abaixo da tutora de inglês Cláudia (que conversa em inglês, mas muda para o português quando corrige ou ensina o aluno).
${userSaid ? `Transcrição do aluno: "${userSaid}"\n` : ''}Transcrição da resposta da Cláudia: "${tutorSaid}"

Verifique se nessa fala a Cláudia corrigiu algum erro gramatical, vocabulário, tradução literal, pronúncia ou ensinou em português como dizer algo em inglês pedindo para repetir. (Se ela apenas comemorou que o aluno repetiu certo ou conversou normalmente em inglês, marque hasCorrection: false).
Retorne APENAS um objeto JSON válido com: hasCorrection (boolean), userSaid (string), correction (string), explanationPt (string), category ("grammar" | "vocabulary" | "pronunciation" | "naturalness").`;
        const allKeys = (0, config_js_1.getAllApiKeys)();
        const keysToTry = allKeys.length > 0 ? allKeys : [config_js_1.CONFIG.geminiApiKey];
        for (const apiKey of keysToTry) {
            for (const modelCfg of fallbackModels) {
                try {
                    const generationConfig = {
                        responseMimeType: 'application/json',
                        temperature: 0.1,
                    };
                    if (modelCfg.disableThinking) {
                        generationConfig.thinkingConfig = { thinkingBudget: 0 };
                    }
                    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${modelCfg.name}:generateContent?key=${encodeURIComponent(apiKey)}`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            safetySettings: tutorPersona_js_1.UNFILTERED_SAFETY_SETTINGS,
                            contents: [{ role: 'user', parts: [{ text: promptText }] }],
                            generationConfig,
                        }),
                    });
                    if (!res.ok)
                        continue;
                    const data = (await res.json());
                    const parts = data?.candidates?.[0]?.content?.parts || [];
                    const textPart = parts.find((p) => p.text && !p.thought) || parts[0];
                    if (!textPart?.text)
                        continue;
                    const cleaned = String(textPart.text)
                        .replace(/^```json\s*/i, '')
                        .replace(/```\s*$/i, '')
                        .trim();
                    return JSON.parse(cleaned);
                }
                catch {
                    continue;
                }
            }
        }
        return null;
    }
    /**
     * Condensa em background o resumo anterior + as falas desta sessão em uma ficha curta de memória
     * (máx ~5 linhas) para que a Cláudia lembre do aluno nas próximas sessões sem aumentar latência.
     */
    async updateMemorySummaryInBackground() {
        if (!this.callbacks.onMemorySummaryUpdate || this.sessionTurns.length === 0)
            return;
        const recentText = this.sessionTurns
            .slice(-10)
            .map((t) => `${t.role === 'user' ? 'Aluno' : 'Cláudia'}: "${t.text}"`)
            .join('\n');
        const prompt = `Atualize a ficha de memória compacta de um aluno de inglês da tutora Cláudia.
${this.currentSummary ? `Ficha anterior:\n${this.currentSummary}\n` : ''}
Novas falas da conversa atual:
${recentText}

Escreva APENAS uma ficha atualizada em português, super objetiva (máximo 5 tópicos curtos, menos de 500 caracteres no total), guardando:
- Nome do aluno (se mencionado) e fatos pessoais (trabalho, gostos, rotina, família/amigos citados);
- Principais assuntos conversados recentemente;
- Nível percebido e pontos de atenção no inglês.
Não invente nada que não foi dito.`;
        const fallbackModels = [
            { name: 'gemini-3.5-flash-lite', disableThinking: false },
            { name: 'gemini-flash-lite-latest', disableThinking: false },
            { name: 'gemini-3.1-flash-lite-preview', disableThinking: false },
            { name: 'gemini-3.5-flash', disableThinking: true },
            { name: 'gemini-3.6-flash', disableThinking: true },
        ];
        const allKeys = (0, config_js_1.getAllApiKeys)();
        const keysToTry = allKeys.length > 0 ? allKeys : [config_js_1.CONFIG.geminiApiKey];
        for (const apiKey of keysToTry) {
            for (const modelCfg of fallbackModels) {
                try {
                    const generationConfig = {
                        temperature: 0.2,
                        maxOutputTokens: 220,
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
                    const newSummary = String(textPart?.text || '').trim();
                    if (newSummary.length > 10) {
                        this.currentSummary = newSummary.slice(0, 700);
                        this.callbacks.onMemorySummaryUpdate(this.currentSummary);
                        return;
                    }
                }
                catch {
                    continue;
                }
            }
        }
    }
    sendRawJson(payload) {
        if (this.geminiWs && this.geminiWs.readyState === ws_1.default.OPEN) {
            this.geminiWs.send(JSON.stringify(payload));
        }
    }
    close() {
        this.isClosedByClient = true;
        if (this.sessionApiKey) {
            (0, config_js_1.releaseApiKey)(this.sessionApiKey);
            this.sessionApiKey = '';
        }
        if (this.geminiWs) {
            this.geminiWs.removeAllListeners();
            if (this.geminiWs.readyState === ws_1.default.OPEN) {
                this.geminiWs.close();
            }
            this.geminiWs = null;
        }
        this.isSetupComplete = false;
    }
}
exports.GeminiLiveSession = GeminiLiveSession;
