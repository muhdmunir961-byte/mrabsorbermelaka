import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseJsonObject, parseStockItems, toStockFields, toSen } from './service.js';

describe('AI stock scan parsing', () => {
  it('parses a JSON array of items from the reply', () => {
    const items = parseStockItems(
      '```json\n[{"name":"Absorber","batchNo":"B123"},{"name":"Coilover","batchNo":"C456"}]\n```',
    );
    assert.equal(items.length, 2);
    assert.equal(items[0]?.name, 'Absorber');
  });

  it('falls back to a single JSON object', () => {
    const items = parseStockItems('{"name":"Absorber","sku":"A-1"}');
    assert.equal(items.length, 1);
    assert.equal(items[0]?.sku, 'A-1');
  });

  it('returns an empty list for unusable text', () => {
    assert.deepEqual(parseStockItems('sorry, I could not read it'), []);
  });

  it('parses a fenced single object', () => {
    const obj = parseJsonObject('```json\n{"name":"Brake pad"}\n```');
    assert.equal(obj?.name, 'Brake pad');
  });

  it('normalises fields: date, min level, nulls, plate alias', () => {
    const f = toStockFields({
      name: '  Absorber   depan ',
      sku: 'AB-1',
      batch: 'LOT 77',
      stockDate: '2026-12-31T10:00:00Z',
      plate: 'MCF 8812',
      minLevel: '4.7',
      unit: '',
    });
    assert.equal(f.name, 'Absorber depan');
    assert.equal(f.batchNo, 'LOT 77');
    assert.equal(f.stockDate, '2026-12-31');
    assert.equal(f.vehiclePlate, 'MCF 8812');
    assert.equal(f.minLevel, 5);
    assert.equal(f.unit, null);
    assert.equal(f.seriesNo, null);
  });

  it('rejects a negative min level and a bad date', () => {
    const f = toStockFields({ name: 'Part', minLevel: -2, stockDate: 'tomorrow' });
    assert.equal(f.minLevel, null);
    assert.equal(f.stockDate, null);
  });

  it('treats "null"/"tiada" text as missing', () => {
    const f = toStockFields({ name: 'Part', batchNo: 'tiada', supplierName: 'N/A' });
    assert.equal(f.batchNo, null);
    assert.equal(f.supplierName, null);
  });

  it('reads cost, location and details from the label', () => {
    const f = toStockFields({
      name: 'Absorber',
      costPrice: 'RM 12.50',
      location: 'Rack B2',
      details: 'OEM 54303-S04, front left',
    });
    assert.equal(f.costSen, 1250);
    assert.equal(f.location, 'Rack B2');
    assert.equal(f.details, 'OEM 54303-S04, front left');
  });

  it('converts money to sen: RM decimals and integer sen', () => {
    assert.equal(toSen('12.50'), 1250);
    assert.equal(toSen('12,50'), 1250);
    assert.equal(toSen(12.5), 1250);
    assert.equal(toSen(1250), 1250);
    assert.equal(toSen('free'), null);
  });
});
