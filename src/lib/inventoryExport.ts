import * as XLSX from 'xlsx';
import { localDate } from './dailyRecords';
import { type InventoryItem } from './inventory';

function compareItems(left: InventoryItem, right: InventoryItem) {
  return left.warehouse.localeCompare(right.warehouse)
    || left.location.localeCompare(right.location, 'zh-CN', { numeric: true })
    || (left.kind === 'finished' ? left.type : left.material).localeCompare(right.kind === 'finished' ? right.type : right.material, 'zh-CN')
    || left.color.localeCompare(right.color, 'zh-CN')
    || left.size.localeCompare(right.size, 'zh-CN', { numeric: true });
}

export function inventoryWorkbook(items: InventoryItem[]) {
  const workbook = XLSX.utils.book_new();
  const finished: (string | number)[][] = [['仓库', '产品类型', '颜色', '尺寸', '库位', '数量（件）']];
  const rolls: (string | number)[][] = [['仓库', '材质', '颜色', '卷材规格', '库位', '数量（卷）']];
  for (const item of [...items].sort(compareItems)) {
    if (item.kind === 'finished') finished.push([item.warehouse, item.type, item.color, item.size, item.location, item.quantity]);
    else rolls.push([item.warehouse, item.material, item.color, item.size, item.location, item.quantity]);
  }
  for (const [name, rows] of [['成品', finished], ['原料卷', rolls]] as const) {
    const sheet = XLSX.utils.aoa_to_sheet(rows);
    sheet['!cols'] = [10, 18, 14, 25, 20, 14].map(wch => ({ wch }));
    XLSX.utils.book_append_sheet(workbook, sheet, name);
  }
  return workbook;
}

export function downloadInventory(items: InventoryItem[]) {
  XLSX.writeFile(inventoryWorkbook(items), `库存_${localDate()}.xlsx`, { compression: true });
}
