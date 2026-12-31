/* eslint-disable @typescript-eslint/require-await */
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import {
  InventoryItemInput,
  InventoryItemUpdateInput,
  PurchaseOrderInput,
  StockMovementInput,
} from '@mr/shared';
import { currentUser, requireRole, OPERATIONS_ROLES } from '../../auth/guard.js';
import { parseInput } from '../../validate.js';
import {
  approvePurchaseOrder,
  checkoutItemByQr,
  createInventoryItem,
  createPurchaseOrder,
  jobStockUsage,
  listInventory,
  listPurchaseOrders,
  receivePurchaseOrder,
  recordStockMovement,
  reverseStockMovement,
  scanContext,
  scanStockOut,
  updateInventoryItem,
  deleteInventoryItem,
  importInventoryItems,
} from './service.js';

const ItemIdParams = z.object({ itemId: z.uuid() }).strict();
const OrderIdParams = z.object({ orderId: z.uuid() }).strict();

export const inventoryRoutes: FastifyPluginAsync = async (app) => {
  const ImportRow = z
    .object({
      sku: z.string().max(40).optional(),
      name: z.string().max(120).optional(),
      unit: z.string().max(20).optional(),
      minLevel: z.coerce.number().optional(),
      costSen: z.coerce.number().optional(),
      location: z.string().max(60).optional(),
      details: z.string().max(600).optional(),
      batchNo: z.string().max(60).optional(),
      seriesNo: z.string().max(60).optional(),
      stockDate: z.string().max(20).optional(),
      supplierName: z.string().max(120).optional(),
      serviceName: z.string().max(120).optional(),
      vehiclePlate: z.string().max(20).optional(),
      partPosition: z.string().max(20).optional(),
      opening: z.record(z.string(), z.number()).optional(),
      imageData: z.string().max(1_500_000).nullable().optional(),
    })
    .strict();
  const ImportInput = z.object({ rows: z.array(ImportRow).min(1).max(500) }).strict();

  app.post('/import', { bodyLimit: 12 * 1024 * 1024 }, async (request, reply) => {
    const user = await requireRole(request, OPERATIONS_ROLES);
    const input = parseInput(ImportInput, request.body);
    const result = await importInventoryItems(user, input.rows);
    return reply.code(200).send(result);
  });

  app.get('/', async (request) => {
    await currentUser(request);
    return listInventory();
  });

  app.post('/items', async (request, reply) => {
    const user = await requireRole(request, OPERATIONS_ROLES);
    const input = parseInput(InventoryItemInput, request.body);
    return reply.code(201).send(await createInventoryItem(user, input));
  });

  app.patch('/items/:itemId', async (request) => {
    const user = await requireRole(request, OPERATIONS_ROLES);
    const { itemId } = parseInput(ItemIdParams, request.params);
    const input = parseInput(InventoryItemUpdateInput, request.body);
    return updateInventoryItem(user, itemId, input);
  });

  app.delete('/items/:itemId', async (request) => {
    const user = await requireRole(request, OPERATIONS_ROLES);
    const { itemId } = parseInput(ItemIdParams, request.params);
    return deleteInventoryItem(user, itemId);
  });

  app.post('/items/:itemId/movements', async (request, reply) => {
    const user = await requireRole(request, OPERATIONS_ROLES);
    const { itemId } = parseInput(ItemIdParams, request.params);
    const input = parseInput(StockMovementInput, request.body);
    return reply.code(201).send(await recordStockMovement(user, itemId, input));
  });

  // QR checkout: scanning an item's QR books one unit onto the car being worked on.
  app.post('/checkout', async (request, reply) => {
    const user = await requireRole(request, OPERATIONS_ROLES);
    const input = parseInput(
      z
        .object({
          qrToken: z.string().trim().min(3).max(120),
          jobId: z.uuid(),
          quantity: z.int().min(1).max(100).optional(),
        })
        .strict(),
      request.body,
    );
    return reply.code(201).send(await checkoutItemByQr(user, input));
  });

  // Scan page: current job in the bay at the scanner's branch.
  // Undo a mistaken stock-out scan/checkout (manager+).
  app.post('/movements/:movementId/reverse', async (request) => {
    const user = await currentUser(request);
    const { movementId } = parseInput(z.object({ movementId: z.uuid() }).strict(), request.params);
    return reverseStockMovement(user, movementId);
  });

  app.get('/scan/context', async (request) => {
    const user = await currentUser(request);
    const query = parseInput(
      z.object({ branchCode: z.enum(['MELAKA_UTAMA', 'SUNGAI_UDANG']).optional() }).strict(),
      request.query,
    );
    return scanContext(user, query.branchCode);
  });

  // Scan page: one scan = one unit out of branch stock onto the current job.
  app.post('/scan', async (request, reply) => {
    const user = await currentUser(request);
    const input = parseInput(
      z
        .object({
          qrToken: z.string().trim().min(3).max(200),
          branchCode: z.enum(['MELAKA_UTAMA', 'SUNGAI_UDANG']).optional(),
          jobId: z.uuid().optional(),
        })
        .strict(),
      request.body,
    );
    return reply.code(201).send(await scanStockOut(user, input));
  });

  app.get('/jobs/:jobId/usage', async (request) => {
    await currentUser(request);
    const { jobId } = parseInput(z.object({ jobId: z.uuid() }).strict(), request.params);
    return { items: await jobStockUsage(jobId) };
  });

  app.get('/purchase-orders', async (request) => {
    await requireRole(request, OPERATIONS_ROLES);
    return { items: await listPurchaseOrders() };
  });

  app.post('/purchase-orders', async (request, reply) => {
    const user = await requireRole(request, OPERATIONS_ROLES);
    const input = parseInput(PurchaseOrderInput, request.body);
    return reply.code(201).send(await createPurchaseOrder(user, input));
  });

  app.post('/purchase-orders/:orderId/approve', async (request) => {
    const user = await requireRole(request, OPERATIONS_ROLES);
    const { orderId } = parseInput(OrderIdParams, request.params);
    return approvePurchaseOrder(user, orderId);
  });

  app.post('/purchase-orders/:orderId/receive', async (request) => {
    const user = await requireRole(request, OPERATIONS_ROLES);
    const { orderId } = parseInput(OrderIdParams, request.params);
    return receivePurchaseOrder(user, orderId);
  });
};
