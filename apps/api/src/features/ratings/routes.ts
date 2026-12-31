/* eslint-disable @typescript-eslint/require-await */
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { RatingFollowUpInput, RatingSubmitInput, RatingTokenInput } from '@mr/shared';
import { ADMIN_ROLES, OPERATIONS_ROLES, currentUser, requireRole } from '../../auth/guard.js';
import { parseInput } from '../../validate.js';
import {
  analyseBranchReview,
  analysePendingReviews,
  getPublicToken,
  issueRatingToken,
  listBranchReviews,
  listRatings,
  listRatingTokens,
  markRatingFollowUp,
  revokeRatingToken,
  submitRating,
} from './service.js';

const JobIdParams = z.object({ jobId: z.uuid() }).strict();
const TokenIdParams = z.object({ tokenId: z.uuid() }).strict();
const RatingIdParams = z.object({ ratingId: z.uuid() }).strict();
const RawTokenParams = z.object({ token: z.string().min(8).max(80) }).strict();

export const ratingRoutes: FastifyPluginAsync = async (app) => {
  // Public customer routes: token is the capability, no session needed.
  app.get(
    '/public/:token',
    { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (request) => {
      const { token } = parseInput(RawTokenParams, request.params);
      return getPublicToken(token);
    },
  );

  app.post(
    '/public/:token',
    { config: { rateLimit: { max: 20, timeWindow: '5 minutes' } } },
    async (request, reply) => {
      const { token } = parseInput(RawTokenParams, request.params);
      const input = parseInput(RatingSubmitInput, request.body);
      return reply.code(201).send(await submitRating(token, input));
    },
  );

  app.get('/tokens', async (request) => {
    await requireRole(request, OPERATIONS_ROLES);
    return { items: await listRatingTokens() };
  });

  app.post('/jobs/:jobId/token', async (request, reply) => {
    const user = await requireRole(request, OPERATIONS_ROLES);
    const { jobId } = parseInput(JobIdParams, request.params);
    const input = parseInput(RatingTokenInput, request.body);
    return reply.code(201).send(await issueRatingToken(user, jobId, input));
  });

  app.delete('/tokens/:tokenId', async (request) => {
    const user = await requireRole(request, OPERATIONS_ROLES);
    const { tokenId } = parseInput(TokenIdParams, request.params);
    return revokeRatingToken(user, tokenId);
  });

  app.get('/', async (request) => {
    await requireRole(request, OPERATIONS_ROLES);
    return { items: await listRatings() };
  });

  // Reviews submitted through the single per-branch customer QR page.
  app.get('/branch-reviews', async (request) => {
    await requireRole(request, OPERATIONS_ROLES);
    return { items: await listBranchReviews() };
  });

  // AI reads a review: sentiment, tags, one-line summary and a reply draft.
  app.post('/branch-reviews/:ratingId/analyse', async (request) => {
    await requireRole(request, OPERATIONS_ROLES);
    const { ratingId } = parseInput(RatingIdParams, request.params);
    return analyseBranchReview(ratingId);
  });

  // Backfill: analyse every review that the AI has not read yet.
  app.post('/branch-reviews/analyse-pending', async (request) => {
    await requireRole(request, OPERATIONS_ROLES);
    return analysePendingReviews();
  });

  app.patch('/:ratingId/follow-up', async (request) => {
    await requireRole(request, ADMIN_ROLES);
    const user = await currentUser(request);
    const { ratingId } = parseInput(RatingIdParams, request.params);
    const input = parseInput(RatingFollowUpInput, request.body);
    return markRatingFollowUp(user, ratingId, input);
  });
};
