import { ValidationError } from './errors.js';

/** Tira espaços, vazios e repetidos. */
export function normalizeTags(tags) {
  if (!Array.isArray(tags) || tags.some((tag) => typeof tag !== 'string')) {
    throw new ValidationError('tags deve ser uma lista de textos');
  }
  return [...new Set(tags.map((tag) => tag.trim()).filter(Boolean))];
}
