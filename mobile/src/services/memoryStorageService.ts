import * as FileSystem from 'expo-file-system/legacy';
import { ConversationMemory, GrammarCorrection } from '../types/tutor';

const STORAGE_FILE_URI = `${FileSystem.documentDirectory ?? ''}claudia_storage_v1.json`;

export const INITIAL_DEMO_CORRECTION: GrammarCorrection = {
  id: 'demo-1',
  timestamp: new Date().toISOString(),
  userSaid: 'I have 20 years',
  correction: 'I am 20 years old',
  explanationPt:
    'Caralho, de onde você tirou essa frase? "I have 20 years" não existe, porra! Em inglês você "é", não "tem" idade: fala "I am 20 years old".',
  category: 'grammar',
};

export interface PersistedAppData {
  corrections: GrammarCorrection[];
  memory: ConversationMemory;
  hasInitialized: boolean;
}

export function createEmptyMemory(): ConversationMemory {
  return {
    summary: '',
    recentTurns: [],
    sessionCount: 0,
    lastSessionAt: null,
  };
}

/**
 * Carrega as correções e a memória de conversas salvas localmente no celular.
 * Se for o primeiro uso do app, inicializa com o card de exemplo.
 */
export async function loadPersistedData(): Promise<PersistedAppData> {
  try {
    if (!FileSystem.documentDirectory) {
      return {
        corrections: [INITIAL_DEMO_CORRECTION],
        memory: createEmptyMemory(),
        hasInitialized: true,
      };
    }

    const info = await FileSystem.getInfoAsync(STORAGE_FILE_URI);
    if (!info.exists) {
      return {
        corrections: [INITIAL_DEMO_CORRECTION],
        memory: createEmptyMemory(),
        hasInitialized: true,
      };
    }

    const raw = await FileSystem.readAsStringAsync(STORAGE_FILE_URI, {
      encoding: FileSystem.EncodingType.UTF8,
    });
    const parsed = JSON.parse(raw) as Partial<PersistedAppData>;

    const corrections = Array.isArray(parsed.corrections)
      ? parsed.corrections.slice(0, 100)
      : [];

    const memory: ConversationMemory = {
      summary: typeof parsed.memory?.summary === 'string' ? parsed.memory.summary : '',
      recentTurns: Array.isArray(parsed.memory?.recentTurns)
        ? parsed.memory.recentTurns.slice(-20)
        : [],
      sessionCount:
        typeof parsed.memory?.sessionCount === 'number' ? parsed.memory.sessionCount : 0,
      lastSessionAt:
        typeof parsed.memory?.lastSessionAt === 'string'
          ? parsed.memory.lastSessionAt
          : null,
    };

    return {
      corrections,
      memory,
      hasInitialized: true,
    };
  } catch (err) {
    console.warn('[MemoryStorage] Falha ao ler armazenamento local:', err);
    return {
      corrections: [INITIAL_DEMO_CORRECTION],
      memory: createEmptyMemory(),
      hasInitialized: true,
    };
  }
}

/**
 * Salva correções e memória no armazenamento local do aparelho (~poucos KB em texto).
 */
export async function savePersistedData(data: PersistedAppData): Promise<void> {
  try {
    if (!FileSystem.documentDirectory) return;

    const payload: PersistedAppData = {
      hasInitialized: true,
      corrections: data.corrections.slice(0, 100),
      memory: {
        summary: (data.memory.summary || '').slice(0, 800),
        recentTurns: (data.memory.recentTurns || []).slice(-20),
        sessionCount: data.memory.sessionCount || 0,
        lastSessionAt: data.memory.lastSessionAt || null,
      },
    };

    await FileSystem.writeAsStringAsync(
      STORAGE_FILE_URI,
      JSON.stringify(payload),
      { encoding: FileSystem.EncodingType.UTF8 }
    );
  } catch (err) {
    console.warn('[MemoryStorage] Falha ao salvar armazenamento local:', err);
  }
}
