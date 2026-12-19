// Adapted from ScallopBot 107818e, src/memory/embeddings.ts. See data-licenses/ScallopBot.txt.
export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) {
    return 0; // Dimension mismatch - incompatible embeddings, not comparable
  }

  let dotProduct = 0;
  let magnitudeA = 0;
  let magnitudeB = 0;

  for (let i = 0; i < a.length; i++) {
    dotProduct += a[i]! * b[i]!;
    magnitudeA += a[i]! * a[i]!;
    magnitudeB += b[i]! * b[i]!;
  }

  magnitudeA = Math.sqrt(magnitudeA);
  magnitudeB = Math.sqrt(magnitudeB);

  if (magnitudeA === 0 || magnitudeB === 0) {
    return 0;
  }

  return dotProduct / (magnitudeA * magnitudeB);
}
