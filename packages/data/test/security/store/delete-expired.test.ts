import { deleteExpired } from '../../../security/store/delete-expired';

describe('delete-expired', () => {
  describe('deleteExpired', () => {
    const now = new Date('2030-01-01T00:00:00Z');

    test('deletes the expired records batch by batch, until a batch is not full', async () => {
      const batches = [[{ id: 1 }, { id: 2 }], [{ id: 3 }]];
      const model = {
        findMany: jest.fn(async () => batches.shift() ?? []),
        deleteMany: jest.fn(async ({ where }) => ({
          count: where.id.in.length
        }))
      };

      await expect(deleteExpired(model, now, 2)).resolves.toBe(3);

      expect(model.findMany).toHaveBeenCalledWith({
        where: { expiresAt: { lt: now } },
        select: { id: true },
        take: 2
      });
      expect(model.deleteMany.mock.calls).toEqual([
        [{ where: { id: { in: [1, 2] } } }],
        [{ where: { id: { in: [3] } } }]
      ]);
    });

    test('deletes nothing without an expired record', async () => {
      const model = {
        findMany: jest.fn(async () => []),
        deleteMany: jest.fn()
      };

      await expect(deleteExpired(model, now, 2)).resolves.toBe(0);

      expect(model.deleteMany).not.toHaveBeenCalled();
    });
  });
});
