import type { SessionUser } from '../../auth/session.js';
import { forbidden } from '../../errors.js';
import { readSetting, setSetting } from '../settings/service.js';
import { recordAudit } from '../audit/service.js';
import { prisma } from '../../db.js';
import { branchScope } from '../../auth/guard.js';
import { workDateFor } from '../../time.js';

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

/** Clears the stored AI provider, base URL, model and API key (PRODUCER only). */
export async function resetAiConfig(user: SessionUser): Promise<AiConfigView> {
  if (user.role !== 'PRODUCER') {
    throw forbidden('Hanya PRODUCER boleh reset konfigurasi AI');
  }
  await prisma.appSetting.deleteMany({
    where: { key: { in: ['ai.provider', 'ai.baseUrl', 'ai.model', 'ai.apiKey', 'ai.configured'] } },
  });
  await recordAudit({
    actor: user,
    action: 'AI_CONFIG_RESET',
    entityType: 'AppSetting',
    entityId: 'ai',
  });
  return getAiConfig(user);
}

export interface AiModelsInput {
  baseUrl?: string;
  apiKey?: string;
}

export async function listAiModels(
  user: SessionUser,
  input: AiModelsInput,
): Promise<{ models: string[]; baseUrl: string }> {
  if (user.role !== 'PRODUCER') {
    throw forbidden('Hanya PRODUCER boleh cari model AI');
  }
  const [storedBaseUrl, storedApiKey] = await Promise.all([
    readSetting('ai.baseUrl'),
    readSetting('ai.apiKey'),
  ]);
  const baseUrl = (input.baseUrl?.trim() || storedBaseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const apiKey = input.apiKey?.trim() || storedApiKey;
  if (!apiKey) {
    throw forbidden('Masukkan API key dahulu sebelum cari model');
  }
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw forbidden('Base URL tidak sah');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw forbidden('Base URL mesti bermula dengan http:// atau https://');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  let res: Response;
  try {
    res = await fetch(`${baseUrl}/models`, {
      method: 'GET',
      headers: { authorization: `Bearer ${apiKey}` },
      signal: controller.signal,
    });
  } catch {
    clearTimeout(timer);
    throw new Error('Tidak dapat hubungi provider AI. Semak Base URL dan rangkaian.');
  }
  clearTimeout(timer);
  const data = (await res.json().catch(() => null)) as {
    data?: { id?: string }[];
    models?: ({ id?: string; name?: string } | string)[];
    error?: { message?: string };
  } | null;
  if (!res.ok) {
    throw new Error(data?.error?.message ?? `Provider AI pulangkan ralat (${res.status})`);
  }
  const rawList: string[] = [];
  if (Array.isArray(data?.data)) {
    for (const m of data.data) if (m?.id) rawList.push(String(m.id));
  } else if (Array.isArray(data?.models)) {
    for (const m of data.models) {
      if (typeof m === 'string') rawList.push(m);
      else if (m?.id) rawList.push(String(m.id));
      else if (m?.name) rawList.push(String(m.name));
    }
  }
  const models = [...new Set(rawList.map((m) => m.trim()).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b),
  );
  if (!models.length) {
    throw new Error('Provider tidak pulangkan sebarang model dari /models');
  }
  return { models, baseUrl };
}

/** Live, role-scoped snapshot of the workshop that ABSO uses as grounding context. */
export async function liveContext(user: SessionUser): Promise<string> {
  const scope = await branchScope(user);
  const branchWhere = scope.all ? {} : { branchId: { in: scope.branchIds } };
  const today = workDateFor();
  const [activeJobs, late, present, lowStock, pendingLeave, appts, blocked] = await Promise.all([
    prisma.job.count({
      where: { ...branchWhere, status: { in: ['ASSIGNED', 'IN_PROGRESS', 'BLOCKED'] } },
    }),
    prisma.attendanceRecord.count({ where: { workDate: today, state: 'LATE' } }),
    prisma.attendanceRecord.count({ where: { workDate: today, clockInAt: { not: null } } }),
    prisma.stockLevel.findMany({
      where: { item: { minLevel: { gt: 0 } } },
      include: { item: { select: { name: true, minLevel: true } } },
      take: 20,
    }),
    prisma.leaveRequest.count({ where: { status: 'PENDING' } }),
    prisma.appointment.count({ where: { ...branchWhere, status: { in: ['BOOKED', 'ARRIVED'] } } }),
    prisma.job.count({ where: { ...branchWhere, status: 'BLOCKED' } }),
  ]);
  const low = lowStock.filter((row) => row.quantity <= row.item.minLevel);
  const lowText =
    low.length > 0
      ? low.map((row) => `${row.item.name} (${row.quantity} <= ${row.item.minLevel})`).join(', ')
      : 'tiada';
  return [
    `Kehadiran hari ini: ${present} pekerja sudah daftar masuk, ${late} lewat.`,
    `Job aktif: ${activeJobs} (${blocked} tersekat).`,
    `Temujanji aktif: ${appts}.`,
    `Permohonan menunggu kelulusan: ${pendingLeave}.`,
    `Stok rendah: ${lowText}.`,
  ].join(' ');
}

export async function aiChat(
  user: SessionUser,
  input: { message: string; history?: { role: 'user' | 'assistant'; content: string }[] },
): Promise<{ reply: string; model?: string }> {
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
  const context = await liveContext(user).catch(() => '');
  const messages = [
    {
      role: 'system',
      content:
        'Anda ialah ABSO, pembantu dalaman sistem HR dan operasi bengkel MR Absorber Melaka. Jawab ringkas dan tepat dalam Bahasa Melayu. Jangan luluskan cuti, gaji, bayaran atau padam data — manusia pegang butang. Data langsung sistem: ' +
        context,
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
  // The model/provider stays private: only PRODUCER sees which model answered.
  if (user.role === 'PRODUCER') return { reply, model: model ?? DEFAULT_MODEL };
  return { reply };
}
