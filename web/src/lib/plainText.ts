/** Small letters without accents and with plain apostrophes, so that "zoe's" finds "Zoë’s". */
export const plainText = (text: string): string =>
  text.normalize('NFD').replace(/\p{M}/gu, '').replace(/[‘’ʼ`´]/g, "'").toLowerCase().trim();
