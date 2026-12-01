import React from 'react';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';

interface TutorCaptionBoxProps {
  text: string;
  translation: string | null;
  showTranslation: boolean;
  isTranslating: boolean;
  isCollapsed: boolean;
  onToggleCollapse: () => void;
  onPressTranslate: () => void;
}

export const TutorCaptionBox: React.FC<TutorCaptionBoxProps> = ({
  text,
  translation,
  showTranslation,
  isTranslating,
  isCollapsed,
  onToggleCollapse,
  onPressTranslate,
}) => {
  if (!text.trim()) return null;

  return (
    <View style={styles.container}>
      <View style={styles.headerRow}>
        <Text style={styles.headerLabel}>💬 CLÁUDIA DISSE:</Text>

        <View style={styles.actionsRow}>
          {!isCollapsed && (
            <TouchableOpacity
              activeOpacity={0.75}
              style={[
                styles.translateButton,
                showTranslation && translation && styles.translateButtonActive,
              ]}
              onPress={onPressTranslate}
              disabled={isTranslating}
            >
              {isTranslating ? (
                <View style={styles.loadingRow}>
                  <ActivityIndicator size="small" color="#38BDF8" />
                  <Text style={styles.translateButtonText}> Traduzindo...</Text>
                </View>
              ) : (
                <Text
                  style={[
                    styles.translateButtonText,
                    showTranslation &&
                      translation &&
                      styles.translateButtonTextActive,
                  ]}
                >
                  {showTranslation && translation
                    ? '🇧🇷 Ocultar trad.'
                    : '🇧🇷 Traduzir'}
                </Text>
              )}
            </TouchableOpacity>
          )}

          <TouchableOpacity
            activeOpacity={0.75}
            style={styles.eyeButton}
            onPress={onToggleCollapse}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <Text style={styles.eyeButtonText}>
              {isCollapsed ? '👁️ Mostrar' : '🙈'}
            </Text>
          </TouchableOpacity>
        </View>
      </View>

      {!isCollapsed && (
        <>
          <ScrollView
            style={styles.textScroll}
            nestedScrollEnabled
            showsVerticalScrollIndicator
          >
            <Text style={styles.captionText}>{text}</Text>
          </ScrollView>

          {showTranslation && translation && (
            <View style={styles.translationBox}>
              <ScrollView
                style={styles.translationScroll}
                nestedScrollEnabled
                showsVerticalScrollIndicator
              >
                <Text style={styles.translationText}>🇧🇷 {translation}</Text>
              </ScrollView>
            </View>
          )}
        </>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    marginTop: 8,
    backgroundColor: '#111827',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderWidth: 1,
    borderColor: '#1E293B',
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  headerLabel: {
    fontSize: 10,
    fontWeight: '800',
    color: '#94A3B8',
    letterSpacing: 0.7,
  },
  actionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  translateButton: {
    backgroundColor: 'rgba(56, 189, 248, 0.12)',
    borderWidth: 1,
    borderColor: 'rgba(56, 189, 248, 0.45)',
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 3,
  },
  translateButtonActive: {
    backgroundColor: 'rgba(16, 185, 129, 0.16)',
    borderColor: 'rgba(16, 185, 129, 0.5)',
  },
  loadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  translateButtonText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#38BDF8',
  },
  translateButtonTextActive: {
    color: '#34D399',
  },
  eyeButton: {
    backgroundColor: '#1E293B',
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderWidth: 1,
    borderColor: '#334155',
  },
  eyeButtonText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#CBD5E1',
  },
  textScroll: {
    maxHeight: 62,
    marginTop: 6,
  },
  captionText: {
    fontSize: 13,
    color: '#F1F5F9',
    lineHeight: 18,
    fontWeight: '500',
  },
  translationBox: {
    marginTop: 6,
    paddingTop: 6,
    paddingHorizontal: 8,
    paddingBottom: 4,
    backgroundColor: 'rgba(16, 185, 129, 0.08)',
    borderRadius: 8,
    borderLeftWidth: 2.5,
    borderLeftColor: '#10B981',
  },
  translationScroll: {
    maxHeight: 54,
  },
  translationText: {
    fontSize: 12,
    color: '#A7F3D0',
    lineHeight: 17,
  },
});
