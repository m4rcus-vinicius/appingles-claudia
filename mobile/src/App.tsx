import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  FlatList,
  Modal,
  Platform,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { CorrectionCard } from './components/CorrectionCard';
import { IntensitySelector } from './components/IntensitySelector';
import { TutorCaptionBox } from './components/TutorCaptionBox';
import { UpdateModal } from './components/UpdateModal';
import { VoiceOrb } from './components/VoiceOrb';
import { AudioStreamService } from './services/audioStreamService';
import {
  createEmptyMemory,
  INITIAL_DEMO_CORRECTION,
  loadPersistedData,
  savePersistedData,
} from './services/memoryStorageService';
import { translateTutorMessage } from './services/translateService';
import { TutorSocketClient } from './services/tutorSocketClient';
import {
  ConversationMemory,
  GrammarCorrection,
  HumorIntensity,
  SessionStatus,
} from './types/tutor';
import {
  AppReleaseInfo,
  checkAppUpdate,
  CURRENT_APP_VERSION,
  isNewerVersion,
} from './config/version';

export default function App() {
  const [status, setStatus] = useState<SessionStatus>('disconnected');
  const [intensity, setIntensity] = useState<HumorIntensity>('roast');
  const [micLevel, setMicLevel] = useState<number>(0);
  const [corrections, setCorrections] = useState<GrammarCorrection[]>([
    INITIAL_DEMO_CORRECTION,
  ]);
  const [memory, setMemory] = useState<ConversationMemory>(createEmptyMemory());
  const [storageLoaded, setStorageLoaded] = useState<boolean>(false);

  const [settingsVisible, setSettingsVisible] = useState<boolean>(false);
  // Configurado por padrão com o servidor na nuvem (Render) para funcionar 24h com o PC desligado
  const [backendWsUrl, setBackendWsUrl] = useState<string>(
    'wss://claudia-ingles-backend.onrender.com/ws/tutor'
  );
  const [lastBargeInTime, setLastBargeInTime] = useState<string | null>(null);

  // Estados de Atualização Automática do Aplicativo
  const [updateInfo, setUpdateInfo] = useState<AppReleaseInfo | null>(null);
  const [updateModalVisible, setUpdateModalVisible] = useState<boolean>(false);
  const [checkingUpdateManually, setCheckingUpdateManually] =
    useState<boolean>(false);

  // Estados da Legenda da Última Fala da Cláudia + Tradução Sob Demanda
  const [lastTutorMessage, setLastTutorMessage] = useState<string>('');
  const [captionTranslation, setCaptionTranslation] = useState<string | null>(null);
  const [showTranslation, setShowTranslation] = useState<boolean>(false);
  const [isTranslating, setIsTranslating] = useState<boolean>(false);
  const [isCaptionCollapsed, setIsCaptionCollapsed] = useState<boolean>(false);

  const socketRef = useRef<TutorSocketClient | null>(null);
  const audioRef = useRef<AudioStreamService | null>(null);
  const memoryRef = useRef<ConversationMemory>(memory);
  const correctionsRef = useRef<GrammarCorrection[]>(corrections);
  const lastTutorMessageRef = useRef<string>('');
  const hasCountedCurrentSessionRef = useRef<boolean>(false);

  useEffect(() => {
    memoryRef.current = memory;
  }, [memory]);

  useEffect(() => {
    correctionsRef.current = corrections;
  }, [corrections]);

  // Carrega histórico de correções e memória de conversas do celular ao abrir o app
  useEffect(() => {
    let mounted = true;
    loadPersistedData().then((persisted) => {
      if (!mounted) return;
      setCorrections(persisted.corrections);
      setMemory(persisted.memory);
      setStorageLoaded(true);
    });
    return () => {
      mounted = false;
    };
  }, []);

  // Persiste automaticamente no aparelho sempre que correções ou memória mudarem
  useEffect(() => {
    if (!storageLoaded) return;
    void savePersistedData({
      hasInitialized: true,
      corrections,
      memory,
    });
  }, [corrections, memory, storageLoaded]);

  useEffect(() => {
    // Checa silenciosamente por atualizações na inicialização do aplicativo
    const timer = setTimeout(() => {
      checkAppUpdate(backendWsUrl).then((info) => {
        if (info && isNewerVersion(info.version, CURRENT_APP_VERSION)) {
          setUpdateInfo(info);
          setUpdateModalVisible(true);
        }
      });
    }, 1500);

    return () => clearTimeout(timer);
  }, [backendWsUrl]);

  useEffect(() => {
    const audioService = new AudioStreamService({
      onMicPcmChunk: (pcm16kBase64, rmsLevel) => {
        setMicLevel(rmsLevel);
        socketRef.current?.sendAudioChunk(pcm16kBase64);
      },
      onLocalBargeInDetected: () => {
        // Usuário interrompeu a fala da tutora localmente
        setLastBargeInTime(new Date().toLocaleTimeString('pt-BR'));
        setStatus('listening');
        socketRef.current?.notifyClientBargeIn();
      },
      onPlaybackStateChange: (isPlaying) => {
        setStatus((prev) => {
          if (prev === 'disconnected') return 'disconnected';
          return isPlaying ? 'speaking' : 'listening';
        });
      },
    });

    const socketClient = new TutorSocketClient({
      onStatusChange: (newStatus) => {
        setStatus((prev) => {
          // Mantém o status 'speaking' enquanto o buffer local ainda estiver tocando
          if (prev === 'speaking' && newStatus === 'listening') {
            return prev;
          }
          return newStatus;
        });
        if (newStatus === 'listening') {
          audioService.startMicrophoneCapture();
          if (!hasCountedCurrentSessionRef.current) {
            hasCountedCurrentSessionRef.current = true;
            setMemory((prev) => ({
              ...prev,
              sessionCount: prev.sessionCount + 1,
              lastSessionAt: new Date().toISOString(),
            }));
          }
        } else if (newStatus === 'disconnected') {
          hasCountedCurrentSessionRef.current = false;
          audioService.stopAll();
          setMicLevel(0);
        }
      },
      onAudioChunk: (pcm24kBase64) => {
        audioService.enqueueAiAudioChunk(pcm24kBase64);
      },
      onTurnComplete: () => {
        audioService.markTurnComplete();
      },
      onBargeIn: () => {
        // Sinal de Barge-in vindo do VAD nativo do Gemini Live
        audioService.stopPlaybackImmediately();
        setLastBargeInTime(new Date().toLocaleTimeString('pt-BR'));
        setStatus('listening');
      },
      onGrammarCorrection: (newCorrection) => {
        setCorrections((prev) => {
          // Remove o card de exemplo assim que chegar uma correção real
          const withoutDemo = prev.filter((item) => item.id !== 'demo-1');
          return [newCorrection, ...withoutDemo].slice(0, 100);
        });
      },
      onTranscript: (role, text) => {
        const cleanText = text.trim();
        if (!cleanText) return;
        if (role === 'tutor') {
          lastTutorMessageRef.current = cleanText;
          setLastTutorMessage(cleanText);
          setCaptionTranslation(null);
          setShowTranslation(false);
          setIsTranslating(false);
        }
        setMemory((prev) => ({
          ...prev,
          recentTurns: [
            ...prev.recentTurns,
            { role, text: cleanText, timestamp: new Date().toISOString() },
          ].slice(-20),
          lastSessionAt: new Date().toISOString(),
        }));
      },
      onMemorySummary: (summary) => {
        const cleanSummary = summary.trim();
        if (!cleanSummary) return;
        setMemory((prev) => ({
          ...prev,
          summary: cleanSummary,
          lastSessionAt: new Date().toISOString(),
        }));
      },
      onError: (msg) => {
        Alert.alert('Aviso de Conexão', msg);
      },
    });

    audioRef.current = audioService;
    socketRef.current = socketClient;

    return () => {
      audioService.stopAll();
      socketRef.current?.disconnect();
    };
  }, []);

  const handleToggleSession = useCallback(async () => {
    if (status !== 'disconnected') {
      hasCountedCurrentSessionRef.current = false;
      audioRef.current?.stopAll();
      socketRef.current?.disconnect();
      setStatus('disconnected');
      setMicLevel(0);
      return;
    }

    const granted = await audioRef.current?.initializeAudioSession();
    if (!granted) {
      Alert.alert(
        'Permissão de Microfone',
        'É necessário liberar o microfone para conversar em tempo real com a Cláudia.'
      );
      return;
    }

    hasCountedCurrentSessionRef.current = false;

    const realCorrections = correctionsRef.current
      .filter((c) => c.id !== 'demo-1')
      .slice(0, 8)
      .map((c) => ({
        userSaid: c.userSaid,
        correction: c.correction,
        category: c.category,
      }));

    const memoryPayload: ConversationMemory = {
      ...memoryRef.current,
      recentCorrections: realCorrections,
    };

    socketRef.current?.connect(backendWsUrl.trim(), intensity, memoryPayload);
  }, [status, backendWsUrl, intensity]);

  const handleChangeIntensity = useCallback((newIntensity: HumorIntensity) => {
    setIntensity(newIntensity);
    socketRef.current?.setIntensity(newIntensity);
  }, []);

  // Traduz sob demanda a última fala/pergunta da Cláudia (ou alterna visibilidade se já traduziu)
  const handlePressTranslate = useCallback(async () => {
    const currentText = lastTutorMessageRef.current.trim();
    if (!currentText) return;

    if (captionTranslation) {
      setShowTranslation((prev) => !prev);
      return;
    }

    setIsTranslating(true);
    const translated = await translateTutorMessage(backendWsUrl.trim(), currentText);
    // Garante que a Cláudia não falou uma frase nova enquanto traduzíamos a anterior
    if (lastTutorMessageRef.current.trim() !== currentText) return;
    setIsTranslating(false);

    if (translated) {
      setCaptionTranslation(translated);
      setShowTranslation(true);
    } else {
      Alert.alert(
        'Tradução indisponível',
        'Não foi possível traduzir agora. Tente tocar novamente em alguns segundos.'
      );
    }
  }, [backendWsUrl, captionTranslation]);

  // Apaga somente uma correção específica do painel (e atualiza o armazenamento local)
  const handleDeleteCorrection = useCallback((id: string) => {
    setCorrections((prev) => prev.filter((item) => item.id !== id));
  }, []);

  // Limpa todas as correções com confirmação para evitar toque acidental
  const handleClearAllCorrections = useCallback(() => {
    Alert.alert(
      'Limpar todas as correções?',
      'Isso vai apagar todos os cartões do painel. Se quiser apagar apenas um, toque no "✕" no canto do cartão.',
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Apagar Todas',
          style: 'destructive',
          onPress: () => setCorrections([]),
        },
      ]
    );
  }, []);

  // Apaga memória de conversas (com opção de manter ou também apagar as correções)
  const handleResetMemory = useCallback(() => {
    Alert.alert(
      'Apagar Memória da Cláudia',
      'Escolha o que você deseja recomeçar do zero:',
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Só Memória de Conversas',
          onPress: () => {
            setMemory(createEmptyMemory());
            Alert.alert(
              'Memória apagada! 🧠',
              'Na próxima sessão a Cláudia vai se apresentar novamente como se fosse a primeira vez. Suas correções do painel foram mantidas.'
            );
          },
        },
        {
          text: 'Tudo (Memória + Correções)',
          style: 'destructive',
          onPress: () => {
            setMemory(createEmptyMemory());
            setCorrections([]);
            Alert.alert(
              'Tudo zerado! ✨',
              'Memória de conversas e painel de correções apagados com sucesso.'
            );
          },
        },
      ]
    );
  }, []);

  const isSessionActive = status !== 'disconnected';
  const hasSavedMemory =
    memory.sessionCount > 0 ||
    memory.recentTurns.length > 0 ||
    memory.summary.trim().length > 0;

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar
        barStyle="light-content"
        backgroundColor="#000000"
        translucent={false}
      />

      {/* Barrinha preta dedicada no topo para as notificações, relógio e bateria do celular */}
      <View style={styles.topStatusBarSpacer} />

      {/* Header */}
      <View style={styles.header}>
        <View style={styles.headerTextContainer}>
          <Text style={styles.appTitle}>CLÁUDIA • INGLÊS SEM FILTRO</Text>
          <Text style={styles.appSubtitle}>
            {intensity === 'iniciante'
              ? 'Aprenda do Zero • Paciente e Acolhedor 🌱'
              : 'Conversa em Inglês 🇺🇸 • Broncas em Português 🇧🇷'}
          </Text>
        </View>
        <TouchableOpacity
          style={styles.settingsButton}
          onPress={() => setSettingsVisible(true)}
        >
          <Text style={styles.settingsIcon}>⚙️</Text>
        </TouchableOpacity>
      </View>

      {/* Seletor Rápido de Intensidade (Iniciante vs Moderado vs Sem Filtro/Roast) */}
      <View style={styles.topSection}>
        <IntensitySelector
          intensity={intensity}
          onChange={handleChangeIntensity}
        />

        {/* Indicador Visual de Áudio + Botão Central Ligar/Desligar */}
        <VoiceOrb status={status} micLevel={micLevel} intensity={intensity} />

        <View style={styles.controlsRow}>
          <TouchableOpacity
            activeOpacity={0.85}
            style={[
              styles.mainSessionButton,
              isSessionActive ? styles.stopButton : styles.startButton,
            ]}
            onPress={handleToggleSession}
          >
            <Text style={styles.mainSessionButtonText}>
              {isSessionActive ? '⏹ ENCERRAR CONVERSA' : '🎙️ INICIAR SESSÃO AO VIVO'}
            </Text>
          </TouchableOpacity>

          {status === 'speaking' && (
            <TouchableOpacity
              style={styles.bargeInButton}
              onPress={() => {
                audioRef.current?.stopPlaybackImmediately();
                socketRef.current?.notifyClientBargeIn();
                setStatus('listening');
              }}
            >
              <Text style={styles.bargeInButtonText}>✋ Cortar Fala</Text>
            </TouchableOpacity>
          )}
        </View>

        {lastBargeInTime && (
          <Text style={styles.bargeInHint}>
            ⚡ Última interrupção (Barge-in) às {lastBargeInTime}
          </Text>
        )}

        {/* Legenda da última pergunta/fala da Cláudia + botão sob demanda para traduzir */}
        <TutorCaptionBox
          text={lastTutorMessage}
          translation={captionTranslation}
          showTranslation={showTranslation}
          isTranslating={isTranslating}
          isCollapsed={isCaptionCollapsed}
          onToggleCollapse={() => setIsCaptionCollapsed((prev) => !prev)}
          onPressTranslate={handlePressTranslate}
        />
      </View>

      {/* Painel de Feedback de Correções Gramaticais (Persistente no Celular) */}
      <View style={styles.feedbackSection}>
        <View style={styles.feedbackHeader}>
          <Text style={styles.feedbackTitle}>
            📋 PAINEL DE CORREÇÕES & BRONCAS ({corrections.length})
          </Text>
          {corrections.length > 0 && (
            <TouchableOpacity onPress={handleClearAllCorrections}>
              <Text style={styles.clearButtonText}>Limpar tudo</Text>
            </TouchableOpacity>
          )}
        </View>

        <FlatList
          data={corrections}
          keyExtractor={(item) => item.id}
          renderItem={({ item }) => (
            <CorrectionCard item={item} onDelete={handleDeleteCorrection} />
          )}
          contentContainerStyle={styles.listContent}
          ListEmptyComponent={
            <View style={styles.emptyBox}>
              <Text style={styles.emptyText}>
                {intensity === 'iniciante'
                  ? 'Nenhuma anotação ainda. Pode começar falando com a Cláudia em português ou inglês que ela te ajuda!'
                  : 'Nenhuma canelada registrada ainda. Comece a falar em inglês que a Cláudia já encontra motivo pra te zoar!'}
              </Text>
            </View>
          }
        />
      </View>

      {/* Modal de Configurações (Servidor Gateway + Intensidade + Memória + Versão) */}
      <Modal
        visible={settingsVisible}
        animationType="slide"
        transparent
        onRequestClose={() => setSettingsVisible(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <ScrollView
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
            >
              <Text style={styles.modalTitle}>Configurações da Sessão</Text>

              <Text style={styles.inputLabel}>
                URL do Gateway WebSocket (Backend):
              </Text>
              <TextInput
                style={styles.textInput}
                value={backendWsUrl}
                onChangeText={setBackendWsUrl}
                autoCapitalize="none"
                autoCorrect={false}
                placeholder="wss://claudia-ingles-backend.onrender.com/ws/tutor"
                placeholderTextColor="#64748B"
              />
              <Text style={styles.inputHelper}>
                • Nuvem 24h (Padrão): wss://claudia-ingles-backend.onrender.com/ws/tutor{'\n'}
                • Wi-Fi Local (PC): ws://192.168.100.19:3001/ws/tutor
              </Text>

              <IntensitySelector
                intensity={intensity}
                onChange={handleChangeIntensity}
              />

              {/* Seção de Memória das Conversas Anteriores */}
              <View style={styles.memorySection}>
                <Text style={styles.inputLabel}>🧠 Memória da Cláudia (no celular):</Text>
                <Text style={styles.memoryStatusText}>
                  {hasSavedMemory
                    ? `Ativa • ${Math.max(1, memory.sessionCount)} sessão(ões) lembrada(s) • ${memory.recentTurns.length} fala(s) recentes`
                    : 'Sem memória salva (próxima conversa será como a 1ª vez)'}
                </Text>
                <TouchableOpacity
                  activeOpacity={0.75}
                  style={styles.resetMemoryButton}
                  onPress={handleResetMemory}
                >
                  <Text style={styles.resetMemoryButtonText}>
                    🧹 Apagar Memória / Recomeçar do Zero
                  </Text>
                </TouchableOpacity>
              </View>

              {/* Seção de Atualização de Versão */}
              <View style={styles.appVersionSection}>
                <Text style={styles.inputLabel}>Versão Instalada:</Text>
                <View style={styles.versionRow}>
                  <Text style={styles.versionValueText}>v{CURRENT_APP_VERSION}</Text>
                  <TouchableOpacity
                    activeOpacity={0.75}
                    style={styles.checkUpdateButton}
                    onPress={async () => {
                      setCheckingUpdateManually(true);
                      const info = await checkAppUpdate(backendWsUrl);
                      setCheckingUpdateManually(false);
                      if (info && isNewerVersion(info.version, CURRENT_APP_VERSION)) {
                        setUpdateInfo(info);
                        setUpdateModalVisible(true);
                      } else {
                        Alert.alert(
                          'Tudo atualizado! ✨',
                          `Você já está utilizando a versão mais recente da Cláudia (v${CURRENT_APP_VERSION}).`
                        );
                      }
                    }}
                  >
                    <Text style={styles.checkUpdateButtonText}>
                      {checkingUpdateManually ? 'Verificando...' : '🔄 Checar Atualização'}
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>

              <TouchableOpacity
                style={styles.closeModalButton}
                onPress={() => setSettingsVisible(false)}
              >
                <Text style={styles.closeModalButtonText}>Salvar e Fechar</Text>
              </TouchableOpacity>
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Modal Automático de Atualização com 1 Toque */}
      <UpdateModal
        visible={updateModalVisible}
        releaseInfo={updateInfo}
        onDismiss={() => setUpdateModalVisible(false)}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: '#0B0F19',
  },
  topStatusBarSpacer: {
    height: Platform.OS === 'android' ? (StatusBar.currentHeight || 28) + 6 : 0,
    backgroundColor: '#000000',
    width: '100%',
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 18,
    paddingTop: 10,
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#1E293B',
    backgroundColor: '#0B0F19',
  },
  headerTextContainer: {
    flex: 1,
    paddingRight: 10,
  },
  appTitle: {
    fontSize: 16,
    fontWeight: '900',
    color: '#F8FAFC',
    letterSpacing: 0.6,
  },
  appSubtitle: {
    fontSize: 12,
    color: '#94A3B8',
    marginTop: 2,
  },
  settingsButton: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: '#1E293B',
    alignItems: 'center',
    justifyContent: 'center',
  },
  settingsIcon: {
    fontSize: 18,
  },
  topSection: {
    paddingHorizontal: 18,
    paddingTop: 4,
    paddingBottom: 8,
  },
  controlsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    marginTop: 4,
  },
  mainSessionButton: {
    paddingVertical: 12,
    paddingHorizontal: 24,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  startButton: {
    backgroundColor: '#10B981',
  },
  stopButton: {
    backgroundColor: '#EF4444',
  },
  mainSessionButtonText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '800',
    letterSpacing: 0.6,
  },
  bargeInButton: {
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: 999,
    backgroundColor: '#334155',
    borderWidth: 1,
    borderColor: '#64748B',
  },
  bargeInButtonText: {
    color: '#F8FAFC',
    fontSize: 13,
    fontWeight: '700',
  },
  bargeInHint: {
    fontSize: 11,
    color: '#38BDF8',
    textAlign: 'center',
    marginTop: 4,
  },
  feedbackSection: {
    flex: 1,
    backgroundColor: '#0F172A',
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    paddingHorizontal: 18,
    paddingTop: 12,
    paddingBottom: Platform.OS === 'android' ? 28 : 0,
    borderTopWidth: 1,
    borderColor: '#1E293B',
  },
  feedbackHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  feedbackTitle: {
    fontSize: 12,
    fontWeight: '800',
    color: '#CBD5E1',
    letterSpacing: 0.8,
  },
  clearButtonText: {
    fontSize: 12,
    color: '#38BDF8',
    fontWeight: '600',
  },
  listContent: {
    paddingBottom: 44,
  },
  emptyBox: {
    paddingVertical: 28,
    alignItems: 'center',
  },
  emptyText: {
    color: '#64748B',
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 19,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.72)',
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: {
    backgroundColor: '#0F172A',
    borderRadius: 18,
    padding: 20,
    maxHeight: '88%',
    borderWidth: 1,
    borderColor: '#334155',
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '800',
    color: '#F8FAFC',
    marginBottom: 14,
  },
  inputLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: '#CBD5E1',
    marginBottom: 6,
  },
  textInput: {
    backgroundColor: '#1E293B',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: '#F8FAFC',
    fontSize: 14,
    borderWidth: 1,
    borderColor: '#475569',
  },
  inputHelper: {
    fontSize: 11,
    color: '#94A3B8',
    marginTop: 6,
    marginBottom: 14,
    lineHeight: 16,
  },
  memorySection: {
    marginTop: 10,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: '#1E293B',
  },
  memoryStatusText: {
    fontSize: 11,
    color: '#94A3B8',
    marginBottom: 8,
    lineHeight: 16,
  },
  resetMemoryButton: {
    backgroundColor: 'rgba(239, 68, 68, 0.14)',
    paddingVertical: 9,
    paddingHorizontal: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(239, 68, 68, 0.45)',
    alignItems: 'center',
  },
  resetMemoryButtonText: {
    color: '#FCA5A5',
    fontSize: 12,
    fontWeight: '700',
  },
  closeModalButton: {
    marginTop: 14,
    backgroundColor: '#38BDF8',
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: 'center',
  },
  closeModalButtonText: {
    color: '#0F172A',
    fontWeight: '800',
    fontSize: 14,
  },
  appVersionSection: {
    marginTop: 12,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: '#1E293B',
  },
  versionRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  versionValueText: {
    color: '#34D399',
    fontSize: 14,
    fontWeight: '800',
  },
  checkUpdateButton: {
    backgroundColor: '#1E293B',
    paddingVertical: 7,
    paddingHorizontal: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#38BDF8',
  },
  checkUpdateButtonText: {
    color: '#38BDF8',
    fontSize: 12,
    fontWeight: '700',
  },
});
