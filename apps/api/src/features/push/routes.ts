/* eslint-disable @typescript-eslint/require-await */
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { currentUser } from '../../auth/guard.js';
import { parseInput } from '../../validate.js';
import {
  getPublicKey,
  listMySubscriptions,
  removeSubscription,
  rotateVapid,
  saveSubscription,
  sendPushTest,
} from './service.js';

const SubscribeInput = z
  .object({
    endpoint: z.string().url().max(1200),
    keys: z.object({ p256dh: z.string().min(10).max(400), auth: z.string().min(4).max(200) }).strict(),
  })
  .strict();

const UnsubscribeInput = z.object({ endpoint: z.string().url().max(1200) }).strict();

export const pushRoutes: FastifyPluginAsync = async (app) => {
  app.get('/key', async (request) => {
    await currentUser(request);
    return getPublicKey();
  });

  app.get('/subscriptions', async (request) => {
    const user = await currentUser(request);
    return listMySubscriptions(user);
  });

  app.post('/subscribe', async (request, reply) => {
    const user = await currentUser(request);
    const input = parseInput(SubscribeInput, request.body);
    return reply.code(201).send(await saveSubscription(user, input));
  });

  app.post('/unsubscribe', async (request) => {
    const user = await currentUser(request);
    const input = parseInput(UnsubscribeInput, request.body);
    return removeSubscription(user, input.endpoint);
  });

  app.post('/test', async (request) => {
    const user = await currentUser(request);
    return sendPushTest(user);
  });

  app.post('/rotate', async (request) => {
    const user = await currentUser(request);
    return rotateVapid(user);
  });
};
