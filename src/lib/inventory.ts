import { orderColorKey, sizeKey } from './orderSpec';

export const inventoryWarehouses = ['A', 'C'] as const;
export const inventoryProductTypes = ['弯边', '直边', '直边加环', '隐私围栏'] as const;
export const inventoryColors = ['灰色', '米色', '棕色', '黑色', '绿色', '黄色', '蓝色', '白色', '双色'] as const;
export const inventoryRollColors = inventoryColors.filter(color => color !== '白色');
export type InventoryWarehouse = typeof inventoryWarehouses[number];
export type InventoryProductType = typeof inventoryProductTypes[number];

type InventoryLocation = { warehouse: InventoryWarehouse; location: string; color: string; size: string };
export type InventorySpec = InventoryLocation & (
  | { kind: 'finished'; type: InventoryProductType }
  | { kind: 'roll'; material: string }
);
export type InventoryItem = InventorySpec & { id: string; quantity: number; revision: number; updatedAt: string };
export type InventorySnapshot = { revision: number; items: InventoryItem[] };
export type InventoryOperation = {
  id: string;
  action: 'add' | 'subtract' | 'count';
  item: InventorySpec;
  quantity: number;
  expectedRevision?: number;
};
export type WorksheetStockResult = {
  deducted: number;
  shortages: { order: string; type: string; color: string; size: string; requested: number; available: number; deducted: number; shortage: number }[];
};

function clean(input: string) {
  return input.normalize('NFC').trim().replace(/\s+/gu, ' ');
}

function text(value: unknown, label: string, max: number, required = true) {
  if (typeof value !== 'string') throw new Error(`请填写${label}。`);
  const result = clean(value);
  if (required && !result) throw new Error(`请填写${label}。`);
  if (result.length > max || /[\p{Cc}\p{Cf}]/u.test(result)) throw new Error(`${label}格式不正确。`);
  return result;
}

function keyText(value: string) {
  return clean(value).normalize('NFKC').toUpperCase();
}

function normalizedSize(value: string) {
  const dimension = sizeKey(value);
  if (dimension.split('x').some(side => !Number.isFinite(Number(side)) || Number(side) <= 0)) {
    throw new Error('尺寸必须大于零。');
  }
  return dimension;
}

export function finishedSpecKey(type: string, color: string, size: string): string | null {
  const product = type.normalize('NFKC').trim();
  const shade = orderColorKey(color);
  if (!inventoryProductTypes.some(candidate => candidate === product) || !shade) return null;
  try { return JSON.stringify([product, shade, normalizedSize(size)]); }
  catch { return null; }
}

export function normalizeInventorySpec(input: unknown): InventorySpec {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('请填写库存规格。');
  const record = input as Record<string, unknown>;
  const warehouse = keyText(text(record.warehouse, '仓库', 4));
  if (warehouse !== 'A' && warehouse !== 'C') throw new Error('请选择 A 仓或 C 仓。');
  const location = text(record.location ?? '', '库位', 60, false);
  const kind = record.kind;
  if (kind !== 'finished' && kind !== 'roll') throw new Error('请选择成品或原料卷。');
  const color = orderColorKey(text(record.color ?? '', '颜色', 40, kind === 'finished'));
  if (kind === 'roll') {
    const size = text(record.size ?? '', '卷材规格', 100, false);
    const material = text(record.material ?? '', '材料名称', 80, false);
    return { kind, warehouse, location, color, size, material };
  }

  const size = text(record.size, '尺寸', 100);
  const type = text(record.type, '成品类型', 12);
  const matchedType = inventoryProductTypes.find(candidate => candidate === type);
  if (!matchedType) throw new Error('请选择成品类型。');
  normalizedSize(size);
  return { kind, warehouse, location, color, size, type: matchedType };
}

export function inventoryItemId(spec: InventorySpec): string {
  const variant = spec.kind === 'finished'
    ? finishedSpecKey(spec.type, spec.color, spec.size)
    : [keyText(spec.material), orderColorKey(spec.color), keyText(spec.size)
      .replace(/\s*×\s*/g, '×').replace(/(\d(?:\s*(?:MM|CM|M|FT|IN|['"]))?)\s*X\s*(?=\d)/g, '$1×')];
  if (!variant) throw new Error('库存规格无法识别。');
  return JSON.stringify([spec.kind, spec.warehouse, keyText(spec.location), variant]);
}

export function compareInventorySources(a: InventorySpec, b: InventorySpec): number {
  return a.warehouse.localeCompare(b.warehouse) || Number(!a.location) - Number(!b.location)
    || a.location.localeCompare(b.location, 'zh-CN', { numeric: true, sensitivity: 'base' })
    || inventoryItemId(a).localeCompare(inventoryItemId(b));
}
