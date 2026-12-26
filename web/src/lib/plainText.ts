/** Small letters without accents, so that "zoe" finds "Zoë". */
export const plainText = (text: string): string =>
  text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
