/* eslint-disable @typescript-eslint/require-await */
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { SettingInput } from '@mr/shared';
import { currentUser } from '../../auth/guard.js';
import { parseInput } from '../../validate.js';
import { deleteSetting, listSettings, setSetting } from './service.js';

const KeyParams = z
  .object({
    key: z
      .string()
      .min(1)
      .max(80)
      .regex(/^[a-zA-Z0-9._-]+$/),
  })
  .strict();

export const settingRoutes: FastifyPluginAsync = async (app) => {
  app.get('/', async (request) => {
    const user = await currentUser(request);
    return { settings: await listSettings(user) };
  });

  app.put('/:key', async (request) => {
    const user = await currentUser(request);
    const { key } = parseInput(KeyParams, request.params);
    const { value } = parseInput(SettingInput, request.body);
    return setSetting(user, key, value);
  });

  app.delete('/:key', async (request) => {
    const user = await currentUser(request);
    const { key } = parseInput(KeyParams, request.params);
    return deleteSetting(user, key);
  });
};
