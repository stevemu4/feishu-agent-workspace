import mammoth from 'mammoth';
import { normalizeText } from '../util/text.js';

export async function parseDocx(buffer) {
  const result = await mammoth.extractRawText({ buffer });
  return {
    text: normalizeText(result.value || ''),
    warnings: result.messages || []
  };
}
