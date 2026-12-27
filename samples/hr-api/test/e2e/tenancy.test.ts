import { Application, createApp, injectService } from '@appweaver/core';
import { createCompany } from '@/features/companies/create-company';
import { resetTestData } from './support/reset';
import {
  createRoles,
  fridayOf,
  futureMonday,
  hire,
  openCompany,
  PASSWORD,
  signIn
} from './support/fixtures';

/**
 * Two companies in one database (`tenancy.enabled`), over HTTP: each sees and
 * changes its own records only, through the resource routes and through the
 * custom routes reading with the Prisma client.
 */
describe('Companies', () => {
  let app: Application;
  let acme: any;
  let globex: any;
  // The HR of each company, holding every leave and employee permission
  let acmeHr: any;
  let globexHr: any;
  let globexEmployee: any;
  let acmeAuth: Record<string, string>;
  let globexAuth: Record<string, string>;

  const request = (
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    headers: Record<string, string>,
    payload?: object
  ) => app.server.inject({ method, url, headers, payload });

  const query = async (path: string, headers: Record<string, string>) =>
    (await request('POST', `/api/${path}/query`, headers, {})).json().items;

  beforeAll(async () => {
    app = await createApp();
    await createRoles();

    acme = await openCompany('Acme');
    globex = await openCompany('Globex');
    acmeHr = await hire('Megan', { company: acme, roles: ['HR'] });
    await hire('Emily', { company: acme });
    globexHr = await hire('Olivia', { company: globex, roles: ['HR'] });
    globexEmployee = await hire('Hannah', { company: globex });

    for (const company of [acme, globex]) {
      await injectService('Department').create({
        name: 'Engineering',
        code: 'ENG',
        tenantId: company.id
      });
    }

    acmeAuth = await signIn(app, acmeHr);
    globexAuth = await signIn(app, globexHr);
  }, 30_000);

  afterAll(async () => {
    await app.stop();
  });

  afterAll(resetTestData, 10_000);

  test('an employee reads the company they belong to, and no other', async () => {
    const companies = await query('companies', acmeAuth);

    expect(companies.map((company: any) => company.slug)).toEqual(['acme']);
    expect(
      (await request('GET', `/api/companies/${globex.id}`, acmeAuth)).statusCode
    ).toBe(404);
  });

  test('the directory lists the employees of the company only', async () => {
    const names = async (headers: Record<string, string>) =>
      (await query('employees', headers))
        .map((employee: any) => employee.firstName)
        .sort();

    expect(await names(acmeAuth)).toEqual(['Emily', 'Megan']);
    expect(await names(globexAuth)).toEqual(['Hannah', 'Olivia']);
  });

  test('an employee of another company is not found, nor changed or removed', async () => {
    const url = `/api/employees/${globexEmployee.id}`;

    expect((await request('GET', url, acmeAuth)).statusCode).toBe(404);
    expect(
      (await request('PATCH', url, acmeAuth, { lastName: 'Taken' })).statusCode
    ).toBe(404);
    expect((await request('DELETE', url, acmeAuth)).statusCode).toBe(404);
    expect((await request('GET', url, globexAuth)).json().lastName).toBe(
      'Tester'
    );
  });

  test('each company numbers its employees and names its departments on its own', async () => {
    expect(acmeHr.employeeNumber).toBe('EMP-0001');
    expect(globexHr.employeeNumber).toBe('EMP-0001');

    for (const headers of [acmeAuth, globexAuth]) {
      const departments = await query('departments', headers);
      expect(departments.map((department: any) => department.code)).toEqual([
        'ENG'
      ]);
    }
  });

  test('a hire joins the company of the HR hiring them, whatever the request names', async () => {
    const employee = {
      firstName: 'Jacob',
      lastName: 'Tester',
      email: 'jacob@test.example.com',
      password: PASSWORD,
      hireDate: '2025-02-03T00:00:00.000Z',
      roles: []
    };

    // The tenant is no part of the request body
    const refused = await request('POST', '/api/employees', acmeAuth, {
      ...employee,
      tenantId: globex.id
    });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().detail).toContain('additional properties');

    const hired = await request('POST', '/api/employees', acmeAuth, employee);
    expect(hired.statusCode).toBe(201);
    expect(hired.json()).toMatchObject({
      tenantId: acme.id,
      employeeNumber: 'EMP-0003'
    });
  });

  test('a record of another company cannot be connected', async () => {
    const response = await request('POST', '/api/leave-requests', acmeAuth, {
      employee: globexEmployee.id,
      type: 'Annual',
      startDate: futureMonday(4),
      endDate: fridayOf(futureMonday(4))
    });

    expect(response.statusCode).toBe(400);
    expect(await query('leave-requests', globexAuth)).toEqual([]);
  });

  test('a leave request is decided in its own company only', async () => {
    const monday = futureMonday(6);
    const filed = await request(
      'POST',
      '/api/leave-requests',
      await signIn(app, globexEmployee),
      { type: 'Sick', startDate: monday, endDate: fridayOf(monday) }
    );
    expect(filed.statusCode).toBe(201);
    const url = `/api/leave-requests/${filed.json().id}/approve`;

    // The route finds the request with the Prisma client, filtered by tenantWhere
    expect((await request('POST', url, acmeAuth, {})).statusCode).toBe(404);

    const approved = await request('POST', url, globexAuth, {});
    expect(approved.json()).toMatchObject({
      status: 'Approved',
      tenantId: globex.id
    });
  });

  test('a change of the leave of another company is not found', async () => {
    const monday = futureMonday(12);
    const leave = await injectService('LeaveRequest').create({
      type: 'Unpaid',
      employee: { id: globexEmployee.id },
      startDate: monday,
      endDate: fridayOf(monday),
      tenantId: globex.id
    });

    const { statusCode } = await request(
      'PATCH',
      `/api/leave-requests/${leave.id}`,
      acmeAuth,
      { startDate: monday.toISOString() }
    );
    expect(statusCode).toBe(404);
  });

  test('the headcount report counts the company, cached per company', async () => {
    const total = async (headers: Record<string, string>) =>
      (await request('GET', '/api/reports/headcount', headers)).json().total;

    expect(await total(acmeAuth)).toBe(3);
    expect(await total(globexAuth)).toBe(2);
    expect(await total(acmeAuth)).toBe(3);
  });

  test('a new company starts with its administrator alone', async () => {
    const { tenant, admin } = await createCompany({
      name: 'Initech',
      slug: 'initech',
      admin: {
        firstName: 'Peter',
        lastName: 'Gibbons',
        email: 'peter@initech.example.com',
        password: PASSWORD
      }
    });
    const auth = await signIn(app, admin);

    expect(admin).toMatchObject({
      tenantId: tenant.id,
      employeeNumber: 'EMP-0001'
    });
    expect(
      (await query('employees', auth)).map((employee: any) => employee.email)
    ).toEqual(['peter@initech.example.com']);
    expect(await query('leave-requests', auth)).toEqual([]);
  });
});
