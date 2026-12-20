import type {
  InventoryItemInput,
  InventoryItemUpdateInput,
  PurchaseOrderInput,
  StockMovementInput,
} from '@mr/shared';
import type { SessionUser } from '../../auth/session.js';
import { prisma } from '../../db.js';
import { conflict, forbidden, notFound, validationFailed } from '../../errors.js';
import { recordAudit } from '../audit/service.js';

const MANAGER_ROLES: readonly string[] = ['FOREMAN', 'ADMIN_HR', 'OWNER', 'PRODUCER'];
const ADMIN_APPROVE_ROLES: readonly string[] = ['ADMIN_HR', 'OWNER', 'PRODUCER'];

function assertManager(user: SessionUser) {
  if (!MANAGER_ROLES.includes(user.role)) throw forbidden('Akses inventori untuk pengurus ke atas');
}

async function branchByCode(code: string) {
  const branch = await prisma.branch.findUnique({ where: { code } });
  if (!branch) throw notFound('Cawangan tidak dijumpai');
  return branch;
}

export async function listInventory() {
  const [items, branches, levels] = await Promise.all([
    prisma.inventoryItem.findMany({ orderBy: { name: 'asc' } }),
    prisma.branch.findMany({
      orderBy: { code: 'asc' },
      select: { id: true, code: true, name: true },
    }),
    prisma.stockLevel.findMany(),
  ]);
  const levelMap = new Map(levels.map((row) => [`${row.itemId}:${row.branchId}`, row.quantity]));
  return {
    branches: branches.map((b) => ({ id: b.id, code: b.code, name: b.name })),
    items: items.map((item) => {
      const byBranch = branches.map((b) => ({
        branchCode: b.code,
        quantity: levelMap.get(`${item.id}:${b.id}`) ?? 0,
      }));
      const total = byBranch.reduce((sum, row) => sum + row.quantity, 0);
      return {
        id: item.id,
        sku: item.sku,
        name: item.name,
        unit: item.unit,
        minLevel: item.minLevel,
        totalQuantity: total,
        low: total <= item.minLevel,
        levels: byBranch,
      };
    }),
  };
}

export async function createInventoryItem(user: SessionUser, input: InventoryItemInput) {
  assertManager(user);
  const existing = await prisma.inventoryItem.findUnique({ where: { sku: input.sku } });
  if (existing) throw conflict('SKU ini sudah wujud');

  const branches = await prisma.branch.findMany({ select: { id: true, code: true } });
  const codeToId = new Map(branches.map((b) => [b.code, b.id]));
  const item = await prisma.inventoryItem.create({
    data: {
      sku: input.sku,
      name: input.name,
      unit: input.unit,
      minLevel: input.minLevel,
      levels: {
        create: branches.map((b) => ({
          branchId: b.id,
          quantity: input.opening?.[b.code] ?? 0,
        })),
      },
    },
  });
  await recordAudit({
    actor: user,
    action: 'INVENTORY_ITEM_CREATED',
    entityType: 'InventoryItem',
    entityId: item.id,
    metadata: { sku: item.sku, opening: input.opening ?? {} },
  });
  return { ...item, branches: codeToId.size };
}

export async function recordStockMovement(
  user: SessionUser,
  itemId: string,
  input: StockMovementInput,
) {
  assertManager(user);
  const [item, branch] = await Promise.all([
    prisma.inventoryItem.findUnique({ where: { id: itemId } }),
    branchByCode(input.branchCode),
  ]);
  if (!item) throw notFound('Item inventori tidak dijumpai');

  const created = await prisma.$transaction(async (tx) => {
    const level = await tx.stockLevel.findUnique({
      where: { itemId_branchId: { itemId, branchId: branch.id } },
    });
    const current = level?.quantity ?? 0;
    const next = current + input.delta;
    if (next < 0) {
      throw validationFailed(
        [{ path: 'delta', message: `Stok tidak cukup. Baki semasa ${current} ${item.unit}.` }],
        'Insufficient stock',
      );
    }
    await tx.stockLevel.upsert({
      where: { itemId_branchId: { itemId, branchId: branch.id } },
      update: { quantity: next },
      create: { itemId, branchId: branch.id, quantity: next },
    });
    return tx.stockMovement.create({
      data: {
        itemId,
        branchId: branch.id,
        delta: input.delta,
        reason: input.reason,
        note: input.note ?? null,
        actorId: user.employeeId,
      },
    });
  });

  await recordAudit({
    actor: user,
    action: 'STOCK_MOVEMENT',
    entityType: 'InventoryItem',
    entityId: itemId,
    metadata: { branch: input.branchCode, delta: input.delta, reason: input.reason },
  });
  return {
    id: created.id,
    itemId: created.itemId,
    branchCode: input.branchCode,
    delta: created.delta,
    reason: created.reason,
    createdAt: created.createdAt.toISOString(),
  };
}

export async function listPurchaseOrders() {
  const rows = await prisma.purchaseOrder.findMany({
    include: {
      branch: { select: { code: true, name: true } },
      lines: { include: { item: { select: { sku: true, name: true, unit: true } } } },
    },
    orderBy: { createdAt: 'desc' },
    take: 100,
  });
  return rows.map((row) => ({
    id: row.id,
    code: row.code,
    status: row.status,
    supplierName: row.supplierName,
    branchCode: row.branch.code,
    totalSen: row.totalSen,
    notes: row.notes,
    approvedAt: row.approvedAt ? row.approvedAt.toISOString() : null,
    receivedAt: row.receivedAt ? row.receivedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    lines: row.lines.map((l) => ({
      id: l.id,
      itemId: l.itemId,
      sku: l.item.sku,
      name: l.item.name,
      unit: l.item.unit,
      quantity: l.quantity,
      unitCostSen: l.unitCostSen,
    })),
  }));
}

export async function createPurchaseOrder(user: SessionUser, input: PurchaseOrderInput) {
  assertManager(user);
  const branch = await branchByCode(input.branchCode);
  const items = await prisma.inventoryItem.findMany({
    where: { id: { in: input.lines.map((l) => l.itemId) } },
    select: { id: true },
  });
  if (items.length !== new Set(input.lines.map((l) => l.itemId)).size) {
    throw validationFailed([{ path: 'lines', message: 'Ada item inventori tidak dijumpai' }]);
  }
  const totalSen = input.lines.reduce((sum, l) => sum + l.quantity * l.unitCostSen, 0);
  const year = new Date().getFullYear();
  const count = await prisma.purchaseOrder.count({
    where: { createdAt: { gte: new Date(Date.UTC(year, 0, 1)) } },
  });
  const code = `PO-${year}-${String(count + 1).padStart(3, '0')}`;
  const order = await prisma.purchaseOrder.create({
    data: {
      code,
      status: 'DRAFT',
      supplierName: input.supplierName,
      branchId: branch.id,
      totalSen,
      notes: input.notes ?? null,
      createdById: user.employeeId,
      lines: {
        create: input.lines.map((l) => ({
          itemId: l.itemId,
          quantity: l.quantity,
          unitCostSen: l.unitCostSen,
        })),
      },
    },
    include: { branch: { select: { code: true } }, lines: true },
  });
  await recordAudit({
    actor: user,
    action: 'PO_CREATED',
    entityType: 'PurchaseOrder',
    entityId: order.id,
    metadata: { code, totalSen },
  });
  return { id: order.id, code: order.code, status: order.status, totalSen: order.totalSen };
}

export async function approvePurchaseOrder(user: SessionUser, orderId: string) {
  if (!ADMIN_APPROVE_ROLES.includes(user.role)) {
    throw forbidden('Hanya admin, pemilik atau producer boleh luluskan PO');
  }
  const order = await prisma.purchaseOrder.findUnique({ where: { id: orderId } });
  if (!order) throw notFound('PO tidak dijumpai');
  if (order.status !== 'DRAFT') throw conflict('Hanya PO draf boleh diluluskan');
  const updated = await prisma.purchaseOrder.update({
    where: { id: orderId },
    data: { status: 'APPROVED', approvedById: user.employeeId, approvedAt: new Date() },
  });
  await recordAudit({
    actor: user,
    action: 'PO_APPROVED',
    entityType: 'PurchaseOrder',
    entityId: orderId,
    metadata: { code: order.code },
  });
  return { id: updated.id, code: updated.code, status: updated.status };
}

export async function receivePurchaseOrder(user: SessionUser, orderId: string) {
  assertManager(user);
  const order = await prisma.purchaseOrder.findUnique({
    where: { id: orderId },
    include: { lines: true },
  });
  if (!order) throw notFound('PO tidak dijumpai');
  if (order.status !== 'APPROVED') throw conflict('PO mesti diluluskan dahulu sebelum diterima');

  await prisma.$transaction(async (tx) => {
    for (const line of order.lines) {
      const level = await tx.stockLevel.findUnique({
        where: { itemId_branchId: { itemId: line.itemId, branchId: order.branchId } },
      });
      const next = (level?.quantity ?? 0) + line.quantity;
      await tx.stockLevel.upsert({
        where: { itemId_branchId: { itemId: line.itemId, branchId: order.branchId } },
        update: { quantity: next },
        create: { itemId: line.itemId, branchId: order.branchId, quantity: next },
      });
      await tx.stockMovement.create({
        data: {
          itemId: line.itemId,
          branchId: order.branchId,
          delta: line.quantity,
          reason: 'RECEIVE',
          note: `PO ${order.code}`,
          actorId: user.employeeId,
        },
      });
    }
    await tx.purchaseOrder.update({
      where: { id: order.id },
      data: { status: 'RECEIVED', receivedAt: new Date() },
    });
  });

  await recordAudit({
    actor: user,
    action: 'PO_RECEIVED',
    entityType: 'PurchaseOrder',
    entityId: orderId,
    metadata: { code: order.code },
  });
  return { id: order.id, code: order.code, status: 'RECEIVED' };
}

export async function updateInventoryItem(
  user: SessionUser,
  itemId: string,
  input: InventoryItemUpdateInput,
) {
  assertManager(user);
  const existing = await prisma.inventoryItem.findUnique({ where: { id: itemId } });
  if (!existing) throw notFound('Item inventori tidak dijumpai');
  if (input.sku && input.sku !== existing.sku) {
    const clash = await prisma.inventoryItem.findUnique({ where: { sku: input.sku } });
    if (clash) throw conflict('SKU ini sudah wujud');
  }
  const updated = await prisma.inventoryItem.update({ where: { id: itemId }, data: input });
  await recordAudit({
    actor: user,
    action: 'INVENTORY_ITEM_UPDATED',
    entityType: 'InventoryItem',
    entityId: itemId,
  });
  return updated;
}
