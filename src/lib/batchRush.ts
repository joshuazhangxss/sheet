import type { OrderLine } from './batchWorkflow';
import { isRushOrder } from './orderProcessing';

type RushFields = Pick<OrderLine, 'id' | 'seller' | 'product' | 'shippingService' | 'note'>;

function enteredNote(line: RushFields): string {
  const note = line.note.trim();
  // Older table imports generated this prefix for extra service names.
  // Preserve a separate, explicitly written rush marker in the rest of the note.
  if (line.id.includes(':row:') && /priority|rush|加急/i.test(line.shippingService ?? '')) {
    return note.replace(/^★ 加急(?=\s|$)\s*/, '');
  }
  return note;
}

function requestedRush(note: string): boolean {
  return note.includes('★') || /^加急(?:\s|$|[：:])/u.test(note);
}

export function isBatchRush(line: RushFields): boolean {
  return isRushOrder(line.product, line.shippingService ?? '', line.seller) || requestedRush(enteredNote(line));
}

export function batchOrderNote(line: RushFields): string {
  const note = enteredNote(line);
  return isBatchRush(line) && !note.includes('★') ? ['★ 加急', note].filter(Boolean).join(' ') : note;
}
