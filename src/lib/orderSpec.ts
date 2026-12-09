import { extractColor } from './orderProcessing';

// Keep dimensions in the listed order and normalize each side to inches.
// Unitless dimensions in order imports are in feet.
export function sizeKey(size: string) {
  const normalized = size.replace(/″/g, '"').replace(/′/g, "'").normalize('NFKC').toLowerCase()
    .replace(/[‘’′`]/g, "'").replace(/[“”″]/g, '"').replace(/英尺|feet|foot|ft/g, "'").replace(/英寸|inches|inch|in\b/g, '"');
  const parts = normalized.split(/\s*[x×]\s*/);
  if (parts.length < 2 || parts.length > 3) throw new Error('尺寸请使用 7x9、2\'6" x 140" 等格式。无单位数字按英尺。');

  return parts.map(part => {
    const match = part.trim().match(/^(\d+(?:\.\d+)?)\s*('|")?\s*(?:(\d+(?:\.\d+)?)\s*")?$/);
    if (!match || (match[3] && match[2] !== "'")) throw new Error('无法识别尺寸，请检查单位和数字。');
    const inches = Number(match[1]) * (match[2] === '"' ? 1 : 12) + Number(match[3] || 0);
    if (!(inches > 0) || !Number.isFinite(inches)) throw new Error('尺寸必须大于零');
    return Math.round(inches * 10000) / 10000;
  }).join('x');
}

export function orderColorKey(color: string) {
  const normalized = color.normalize('NFKC').trim().toLowerCase();
  if (/^(dark[ -]*green|深绿(?:色)?)$/.test(normalized)) return '深绿色';
  if (normalized === 'white') return '白色';
  return extractColor(normalized, '') || normalized;
}
