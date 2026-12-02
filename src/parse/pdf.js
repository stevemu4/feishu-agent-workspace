import pdfParse from 'pdf-parse/lib/pdf-parse.js';
import { isProbablyEmptyText, normalizeText } from '../util/text.js';

export async function parsePdf(buffer) {
  const result = await pdfParse(buffer);
  const text = normalizeText(result.text || '');
  return {
    text,
    isScanned: isProbablyEmptyText(text)
  };
}
