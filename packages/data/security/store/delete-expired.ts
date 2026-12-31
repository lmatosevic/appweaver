/** The delegate of a model whose records expire at their `expiresAt`. */
type ExpiringModel = {
  findMany(args: {
    where: { expiresAt: { lt: Date } };
    select: { id: true };
    take: number;
  }): Promise<{ id: number }[]>;
  deleteMany(args: {
    where: { id: { in: number[] } };
  }): Promise<{ count: number }>;
};

/**
 * Deletes the expired records of a model in batches, each selected by ID first, since no database limits a delete
 * the same way.
 *
 * @param {ExpiringModel} model - The delegate of the model.
 * @param {Date} now - The time the records expired before.
 * @param {number} batchSize - The most records deleted at once.
 * @return {Promise<number>} The number of records deleted.
 */
export async function deleteExpired(
  model: ExpiringModel,
  now: Date,
  batchSize: number
): Promise<number> {
  let count = 0;
  for (;;) {
    const expired = await model.findMany({
      where: { expiresAt: { lt: now } },
      select: { id: true },
      take: batchSize
    });
    if (expired.length === 0) {
      break;
    }
    const deleted = await model.deleteMany({
      where: { id: { in: expired.map(({ id }) => id) } }
    });
    count += deleted.count;
    if (expired.length < batchSize) {
      break;
    }
  }
  return count;
}
