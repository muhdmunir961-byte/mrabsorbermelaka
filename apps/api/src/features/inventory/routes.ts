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
  createInventoryItem,
  createPurchaseOrder,
  listInventory,
  listPurchaseOrders,
  receivePurchaseOrder,
  recordStockMovement,
  updateInventoryItem,
} from './service.js';

const ItemIdParams = z.object({ itemId: z.uuid() }).strict();
const OrderIdParams = z.object({ orderId: z.uuid() }).strict();

export const inventoryRoutes: FastifyPluginAsync = async (app) => {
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

  app.post('/items/:itemId/movements', async (request, reply) => {
    const user = await requireRole(request, OPERATIONS_ROLES);
    const { itemId } = parseInput(ItemIdParams, request.params);
    const input = parseInput(StockMovementInput, request.body);
    return reply.code(201).send(await recordStockMovement(user, itemId, input));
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
