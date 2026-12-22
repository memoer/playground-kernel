import { Logger, StandardSchemaValidationPipe } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_PIPE } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { Kysely } from 'kysely';
import request from 'supertest';
import { GetMeController } from '@/adapter/inbound-service/me/get-me.controller.js';
import { UpdateMyPermissionController } from '@/adapter/inbound-service/me/update-my-permission.controller.js';
import { AccessKeyGuard } from '@/adapter/inbound-service/shared/access-key.guard.js';
import { HttpErrorFilter } from '@/adapter/inbound-service/shared/http-error.filter.js';
import { DATABASE } from '@/adapter/outbound/kysely/database.module.js';
import type { Database } from '@/adapter/outbound/kysely/schema.js';
import { UserAdapter } from '@/adapter/outbound/repository/user.adapter.js';
import { GetMeHandler } from '@/application/handler/get-me.handler.js';
import { UpdateMyPermissionHandler } from '@/application/handler/update-my-permission.handler.js';
import { GET_ME } from '@/application/port/inbound/get-me.port.js';
import { UPDATE_MY_PERMISSION } from '@/application/port/inbound/update-my-permission.port.js';
import { USER_PORT } from '@/application/port/outbound/user.port.js';
import { AccessKey } from '@/lib/access-key.js';
import { CreateUser } from '../../../../resources/script/create-user.js';
import { startTestDatabase } from '../../../__support__/test-database.js';

describe('me routes', () => {
  let db: Kysely<Database>;
  let stop: () => Promise<void>;
  beforeAll(async () => {
    ({ db, stop } = await startTestDatabase());
  }, 90_000);

  afterAll(async () => {
    await stop();
  });

  let app: INestApplication;

  beforeEach(async () => {
    await db.deleteFrom('users').execute();
    const moduleRef = await Test.createTestingModule({
      controllers: [GetMeController, UpdateMyPermissionController],
      providers: [
        { provide: DATABASE, useValue: db },
        { provide: USER_PORT, useClass: UserAdapter },
        { provide: GET_ME, useClass: GetMeHandler },
        { provide: UPDATE_MY_PERMISSION, useClass: UpdateMyPermissionHandler },
        { provide: APP_GUARD, useClass: AccessKeyGuard },
        { provide: APP_FILTER, useClass: HttpErrorFilter },
        { provide: APP_PIPE, useClass: StandardSchemaValidationPipe },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app.close();
    vi.restoreAllMocks();
  });

  async function seedUser(displayName = 'Minsu', revoked = false): Promise<string> {
    const key = CreateUser.generateAccessKey('staging');
    await db
      .insertInto('users')
      .values({
        display_name: displayName,
        access_key_hash: AccessKey.hash(key),
        revoked_at: revoked ? new Date() : null,
      })
      .execute();
    return key;
  }

  function get(path: string) {
    return request(app.getHttpServer()).get(path);
  }

  async function sendInTurn(authorization: string, headerSets: Record<string, string>[]): Promise<number[]> {
    const statuses: number[] = [];
    for (const headers of headerSets) {
      const response = await get('/me').set('Authorization', authorization).set(headers);
      statuses.push(response.status);
    }
    return statuses;
  }

  describe('GET /me', () => {
    it('[when]:the key is valid, [then]:200 with display name and the default permission level', async () => {
      const key = await seedUser('Minsu');

      const response = await get('/me').set('Authorization', `Bearer ${key}`);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ displayName: 'Minsu', permissionLevel: 'ask_before_changes' });
    });

    it('[when]:two users exist, [then]:each key shows its own user', async () => {
      await seedUser('First');
      const key = await seedUser('Second');

      const response = await get('/me').set('Authorization', `Bearer ${key}`);

      expect(response.body.displayName).toBe('Second');
    });

    it('[when]:the Authorization header is missing, [then]:401 INVALID_ACCESS_KEY', async () => {
      const response = await get('/me');

      expect(response.status).toBe(401);
      expect(response.body).toEqual({ code: 'INVALID_ACCESS_KEY', message: expect.any(String) });
    });

    it('[when]:the scheme is not Bearer, [then]:401 INVALID_ACCESS_KEY', async () => {
      const key = await seedUser();

      const response = await get('/me').set('Authorization', `Basic ${key}`);

      expect(response.status).toBe(401);
      expect(response.body.code).toBe('INVALID_ACCESS_KEY');
    });

    it('[when]:the key is wrong, [then]:401 INVALID_ACCESS_KEY', async () => {
      await seedUser();

      const response = await get('/me').set('Authorization', `Bearer ${CreateUser.generateAccessKey('staging')}`);

      expect(response.status).toBe(401);
      expect(response.body.code).toBe('INVALID_ACCESS_KEY');
    });

    it('[when]:the key is revoked, [then]:401 INVALID_ACCESS_KEY', async () => {
      const key = await seedUser('Gone', true);

      const response = await get('/me').set('Authorization', `Bearer ${key}`);

      expect(response.status).toBe(401);
      expect(response.body.code).toBe('INVALID_ACCESS_KEY');
    });
  });

  describe('failed keys per IP', () => {
    function fail(times: number): Promise<number[]> {
      return sendInTurn(
        'Bearer wrong',
        Array.from({ length: times }, () => ({})),
      );
    }

    it('[when]:the 11th failure comes within a minute, [then]:the first ten are 401 and the 11th is 429', async () => {
      const statuses = await fail(11);

      expect(statuses).toEqual([...Array(10).fill(401), 429]);
    });

    it('[when]:the 11th failure is answered, [then]:the body is the error shape', async () => {
      await fail(10);

      const response = await get('/me').set('Authorization', 'Bearer wrong');

      expect(response.body).toEqual({ code: 'TOO_MANY_FAILED_ATTEMPTS', message: expect.any(String) });
    });

    it('[when]:the IP is blocked, [then]:a valid key still gets through and a wrong key stays refused with 429', async () => {
      await fail(10);
      const key = await seedUser();

      const valid = await get('/me').set('Authorization', `Bearer ${key}`);
      const wrong = await get('/me').set('Authorization', 'Bearer wrong');

      expect(valid.status).toBe(200);
      expect(wrong.status).toBe(429);
    });

    it('[when]:valid requests are sent, [then]:they are not counted as failures', async () => {
      const key = await seedUser();
      const accepted = await sendInTurn(
        `Bearer ${key}`,
        Array.from({ length: 15 }, () => ({})),
      );

      const statuses = await fail(10);

      expect(accepted).toEqual(Array(15).fill(200));
      expect(statuses).toEqual(Array(10).fill(401));
    });

    it('[when]:X-Forwarded-For changes on each request, [then]:the failures still count against one IP', async () => {
      const forwarded = Array.from({ length: 11 }, (_, i) => ({ 'X-Forwarded-For': `10.0.0.${i}` }));

      const statuses = await sendInTurn('Bearer wrong', forwarded);

      expect(statuses.at(-1)).toBe(429);
    });
  });

  describe('PUT /me/permission', () => {
    it.each(['ask_every_time', 'ask_before_changes', 'allow_all'])(
      '[when]:level is %s, [then]:200 with that level and GET /me shows it',
      async (level) => {
        const key = await seedUser();

        const response = await request(app.getHttpServer())
          .put('/me/permission')
          .set('Authorization', `Bearer ${key}`)
          .send({ level });

        const me = await get('/me').set('Authorization', `Bearer ${key}`);

        expect(response.status).toBe(200);
        expect(response.body).toEqual({ permissionLevel: level });
        expect(me.body.permissionLevel).toBe(level);
      },
    );

    it('[when]:another user sets a level, [then]:this user keeps theirs', async () => {
      const other = await seedUser('Other');
      const key = await seedUser('Mine');
      await request(app.getHttpServer())
        .put('/me/permission')
        .set('Authorization', `Bearer ${other}`)
        .send({ level: 'allow_all' });

      const me = await get('/me').set('Authorization', `Bearer ${key}`);

      expect(me.body.permissionLevel).toBe('ask_before_changes');
    });

    it.each([{ level: 'root' }, {}, { level: null }, { level: 1 }])(
      '[when]:body is %j, [then]:400 INVALID_REQUEST and the level is unchanged',
      async (body) => {
        const key = await seedUser();

        const response = await request(app.getHttpServer())
          .put('/me/permission')
          .set('Authorization', `Bearer ${key}`)
          .send(body);

        const me = await get('/me').set('Authorization', `Bearer ${key}`);

        expect(response.status).toBe(400);
        expect(response.body).toEqual({ code: 'INVALID_REQUEST', message: expect.any(String) });
        expect(me.body.permissionLevel).toBe('ask_before_changes');
      },
    );

    it('[when]:the key is missing, [then]:401 INVALID_ACCESS_KEY', async () => {
      const response = await request(app.getHttpServer()).put('/me/permission').send({ level: 'allow_all' });

      expect(response.status).toBe(401);
      expect(response.body.code).toBe('INVALID_ACCESS_KEY');
    });
  });

  describe('logging', () => {
    it('[when]:requests succeed and fail, [then]:no log line holds a key', async () => {
      const calls: unknown[][] = [];
      const record = (...args: unknown[]) => {
        calls.push(args);
      };
      vi.spyOn(Logger.prototype, 'log').mockImplementation(record);
      vi.spyOn(Logger.prototype, 'warn').mockImplementation(record);
      vi.spyOn(Logger.prototype, 'error').mockImplementation(record);
      vi.spyOn(Logger.prototype, 'debug').mockImplementation(record);
      vi.spyOn(Logger.prototype, 'verbose').mockImplementation(record);
      vi.spyOn(Logger.prototype, 'fatal').mockImplementation(record);
      const badKey = CreateUser.generateAccessKey('staging');
      await sendInTurn(
        `Bearer ${badKey}`,
        Array.from({ length: 11 }, () => ({})),
      );
      const goodKey = await seedUser();
      await get('/me').set('Authorization', `Bearer ${goodKey}`);

      const text = JSON.stringify(calls);
      expect(text).not.toContain(goodKey);
      expect(text).not.toContain(badKey);
      expect(text).not.toContain(AccessKey.hash(goodKey));
    });
  });
});
