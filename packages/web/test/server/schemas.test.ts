import Fastify from 'fastify';
import { createModel } from '@appweaver/data';
import { linkModels, resetContext } from '@appweaver/testing';
import schemas from '../../server/schemas';

describe('schemas', () => {
  beforeEach(() => resetContext());
  afterAll(() => resetContext());

  test('registers the definitions derived for a model relating to itself', async () => {
    createModel({
      name: 'Employee',
      scalars: { name: { type: 'string' }, salary: { type: 'string' } },
      relations: {
        manager: {
          model: 'employee',
          type: 'many-to-one',
          required: false,
          output: { omit: ['salary'] }
        }
      }
    } as never);
    linkModels();
    const dates = { createdAt: new Date(0), updatedAt: new Date(0) };
    const server = Fastify();
    await server.register(schemas);
    server.get(
      '/',
      { schema: { response: { 200: { $ref: 'EmployeeSingle#' } } } },
      async () => ({
        ...dates,
        id: 1,
        name: 'Ana',
        salary: 'a',
        manager: { ...dates, id: 2, name: 'Ivo', salary: 'b' }
      })
    );

    const response = await server.inject({ method: 'GET', url: '/' });

    expect(server.getSchema('EmployeeSingleOmitSalary')).toBeDefined();
    expect(response.json()).toMatchObject({
      salary: 'a',
      manager: { name: 'Ivo' }
    });
    expect(response.json().manager.salary).toBeUndefined();
    await server.close();
  });
});
