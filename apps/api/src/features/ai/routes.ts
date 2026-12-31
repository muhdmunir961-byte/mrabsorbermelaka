/* eslint-disable @typescript-eslint/require-await */
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { currentUser } from '../../auth/guard.js';
import { parseInput } from '../../validate.js';
import { actionsForRole, runAiAction } from './actions.js';
import {
  aiChat,
  extractStockFields,
  extractStockFieldsBatch,
  getAiConfig,
  listAiModels,
  liveContext,
  resetAiConfig,
  saveAiConfig,
} from './service.js';

const SaveConfigInput = z
  .object({
    provider: z.string().trim().min(1).max(60).optional(),
    baseUrl: z.string().url().max(300).optional(),
    model: z.string().trim().min(1).max(120).optional(),
    apiKey: z.string().trim().min(1).max(400).optional(),
  })
  .strict();

const ModelsInput = z
  .object({
    baseUrl: z.string().trim().min(1).max(300).optional(),
    apiKey: z.string().trim().min(1).max(400).optional(),
  })
  .strict();

const ChatInput = z
  .object({
    message: z.string().trim().min(1).max(4000),
    history: z
      .array(
        z
          .object({
            role: z.enum(['user', 'assistant']),
            content: z.string().max(4000),
          })
          .strict(),
      )
      .max(20)
      .optional(),
  })
  .strict();

export const aiRoutes: FastifyPluginAsync = async (app) => {
  app.get('/config', async (request) => {
    const user = await currentUser(request);
    return getAiConfig(user);
  });

  app.put('/config', async (request) => {
    const user = await currentUser(request);
    const input = parseInput(SaveConfigInput, request.body);
    return saveAiConfig(user, input);
  });

  // Reset AI back to the default OpenAI-compatible model and drop the stored key,
  // so the configuration can be entered fresh without leaving old values behind.
  app.post('/config/reset', async (request) => {
    const user = await currentUser(request);
    return resetAiConfig(user);
  });

  // Live role-scoped grounding data for the ABSO panel.
  app.get('/context', async (request) => {
    const user = await currentUser(request);
    return { summary: await liveContext(user) };
  });

  app.post(
    '/models',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request) => {
      const user = await currentUser(request);
      const input = parseInput(ModelsInput, request.body);
      return listAiModels(user, input);
    },
  );

  // Add-stock form: photo of the part/label -> AI fills the fields (batch no. included).
  app.post(
    '/stock-scan',
    { bodyLimit: 4_500_000, config: { rateLimit: { max: 12, timeWindow: '1 minute' } } },
    async (request) => {
      const user = await currentUser(request);
      const input = parseInput(
        z
          .object({
            image: z.string().max(4_000_000),
            hint: z.string().trim().max(200).optional(),
          })
          .strict(),
        request.body,
      );
      return extractStockFields(user, input);
    },
  );

  // Batch scan: several photos -> array of stock fields (multi-item add form).
  app.post(
    '/stock-scan-batch',
    { bodyLimit: 18_000_000, config: { rateLimit: { max: 8, timeWindow: '1 minute' } } },
    async (request) => {
      const user = await currentUser(request);
      const input = parseInput(
        z
          .object({
            images: z.array(z.string().max(4_000_000)).min(1).max(8),
            hint: z.string().trim().max(200).optional(),
          })
          .strict(),
        request.body,
      );
      return extractStockFieldsBatch(user, input);
    },
  );

  // Editable actions ABSO can run for the signed-in role.
  app.get('/actions', async (request) => {
    const user = await currentUser(request);
    return { items: actionsForRole(user.role) };
  });

  app.post(
    '/act',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (request) => {
      const user = await currentUser(request);
      const input = parseInput(
        z
          .object({
            action: z.string().trim().min(1).max(60),
            args: z.record(z.string(), z.unknown()).optional(),
            confirm: z.string().trim().max(40).optional(),
          })
          .strict(),
        request.body,
      );
      return runAiAction(user, input);
    },
  );

  app.post(
    '/chat',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (request) => {
      const user = await currentUser(request);
      const input = parseInput(ChatInput, request.body);
      return aiChat(user, input);
    },
  );
};
