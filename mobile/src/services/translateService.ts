/**
 * Converte a URL WebSocket configurada para o host HTTP/HTTPS correspondente
 */
function resolveHttpBaseUrl(backendWsUrl: string): string {
  try {
    if (backendWsUrl.startsWith('ws://')) {
      return backendWsUrl.replace(/^ws:\/\//, 'http://').split('/ws')[0];
    }
    if (backendWsUrl.startsWith('wss://')) {
      return backendWsUrl.replace(/^wss:\/\//, 'https://').split('/ws')[0];
    }
  } catch {
    // fallback abaixo
  }
  return 'https://claudia-ingles-backend.onrender.com';
}

/**
 * Solicita sob demanda ao backend a tradução em português da última fala/pergunta da Cláudia.
 */
export async function translateTutorMessage(
  backendWsUrl: string,
  text: string
): Promise<string | null> {
  const cleanText = text.trim();
  if (!cleanText) return null;

  const baseUrl = resolveHttpBaseUrl(backendWsUrl);

  try {
    const res = await fetch(`${baseUrl}/api/translate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: cleanText }),
    });

    if (!res.ok) return null;
    const data = (await res.json()) as { translation?: string };
    return typeof data.translation === 'string' && data.translation.trim().length > 0
      ? data.translation.trim()
      : null;
  } catch {
    return null;
  }
}
