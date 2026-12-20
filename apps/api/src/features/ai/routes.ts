/* eslint-disable @typescript-eslint/require-await */
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { currentUser } from '../../auth/guard.js';
import { parseInput } from '../../validate.js';
import { aiChat, getAiConfig, saveAiConfig } from './service.js';

const SaveConfigInput = z
  .object({
    provider: z.string().trim().min(1).max(60).optional(),
    baseUrl: z.string().url().max(300).optional(),
    model: z.string().trim().min(1).max(120).optional(),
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
