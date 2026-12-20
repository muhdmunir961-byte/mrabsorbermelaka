import type { SessionUser } from '../../auth/session.js';
import { forbidden } from '../../errors.js';
import { readSetting, setSetting } from '../settings/service.js';
import { recordAudit } from '../audit/service.js';

const DEFAULT_BASE_URL = 'https://api.openai.com/v1';
const DEFAULT_MODEL = 'gpt-4o-mini';

export interface AiConfigView {
  configured: boolean;
  provider: string;
  baseUrl: string;
  model: string;
  apiKeyMasked: string | null;
}

export async function getAiConfig(user: SessionUser): Promise<AiConfigView> {
  if (user.role !== 'PRODUCER') {
    throw forbidden('Hanya PRODUCER boleh lihat konfigurasi AI');
  }
  const [provider, baseUrl, model, apiKey] = await Promise.all([
    readSetting('ai.provider'),
    readSetting('ai.baseUrl'),
    readSetting('ai.model'),
    readSetting('ai.apiKey'),
  ]);
  return {
    configured: Boolean(apiKey),
    provider: provider ?? 'openai-compatible',
    baseUrl: baseUrl ?? DEFAULT_BASE_URL,
    model: model ?? DEFAULT_MODEL,
    apiKeyMasked: apiKey ? '••••••••' + apiKey.slice(-4) : null,
  };
}

export async function saveAiConfig(
  user: SessionUser,
  input: { provider?: string; baseUrl?: string; model?: string; apiKey?: string },
) {
  if (user.role !== 'PRODUCER') {
    throw forbidden('Hanya PRODUCER boleh simpan kunci API AI');
  }
  if (input.provider !== undefined) await setSetting(user, 'ai.provider', input.provider);
  if (input.baseUrl !== undefined) await setSetting(user, 'ai.baseUrl', input.baseUrl);
  if (input.model !== undefined) await setSetting(user, 'ai.model', input.model);
  if (input.apiKey !== undefined && input.apiKey !== '') {
    await setSetting(user, 'ai.apiKey', input.apiKey);
  }
  await recordAudit({
    actor: user,
    action: 'AI_CONFIG_UPDATED',
    entityType: 'AppSetting',
    entityId: 'ai',
  });
  return getAiConfig(user);
}

export async function aiChat(
  _user: SessionUser,
  input: { message: string; history?: { role: 'user' | 'assistant'; content: string }[] },
): Promise<{ reply: string; model: string }> {
  const [apiKey, baseUrl, model] = await Promise.all([
    readSetting('ai.apiKey'),
    readSetting('ai.baseUrl'),
    readSetting('ai.model'),
  ]);
  if (!apiKey) {
    throw forbidden(
      'Kunci API AI belum ditetapkan. Hanya PRODUCER boleh menetapkannya dalam Admin.',
    );
  }
  const url = `${(baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '')}/chat/completions`;
  const messages = [
    {
      role: 'system',
      content:
        'Anda ialah ABSO, pembantu dalaman sistem HR dan operasi bengkel MR Absorber Melaka. Jawab ringkas dan tepat dalam Bahasa Melayu.',
    },
    ...(input.history ?? []).slice(-10),
    { role: 'user', content: input.message },
  ];
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: model ?? DEFAULT_MODEL,
      messages,
      temperature: 0.3,
      max_tokens: 700,
    }),
  });
  const data = (await res.json().catch(() => null)) as {
    choices?: { message?: { content?: string } }[];
    error?: { message?: string };
  } | null;
  if (!res.ok) {
    throw new Error(data?.error?.message ?? `AI provider error (${res.status})`);
  }
  const reply = data?.choices?.[0]?.message?.content?.trim();
  if (!reply) throw new Error('AI provider returned an empty reply');
  return { reply, model: model ?? DEFAULT_MODEL };
}
