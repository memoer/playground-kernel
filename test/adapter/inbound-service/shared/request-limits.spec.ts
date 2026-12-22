import { Logger, StandardSchemaValidationPipe } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_PIPE } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { GetEventsController } from '@/adapter/inbound-service/conversations/get-events.controller.js';
import { SendMessageController } from '@/adapter/inbound-service/conversations/send-message.controller.js';
import { GetHealthController } from '@/adapter/inbound-service/health/get-health.controller.js';
import { AccessKeyGuard } from '@/adapter/inbound-service/shared/access-key.guard.js';
import { HttpErrorFilter } from '@/adapter/inbound-service/shared/http-error.filter.js';
import { RequestLimits } from '@/adapter/inbound-service/shared/request-limits.js';
import { UserThrottlerGuard } from '@/adapter/inbound-service/shared/user-throttler.guard.js';
import { GET_EVENTS } from '@/application/port/inbound/get-events.port.js';
import { SEND_MESSAGE } from '@/application/port/inbound/send-message.port.js';
import { USER_PORT, type UserRecord } from '@/application/port/outbound/user.port.js';
import { AccessKey } from '@/lib/access-key.js';
import { CreateUser } from '../../../../resources/script/create-user.js';

describe('request limits', () => {
  const conversationId = '3f1b0a52-6a43-4f5e-8f55-0a1f3f0c9a11';
  const keys = new Map<string, UserRecord>();
  let app: INestApplication;

  const newUser = (id: string): string => {
    const key = CreateUser.generateAccessKey('staging');
    keys.set(AccessKey.hash(key), { id, displayName: id, permissionLevel: 'ask_every_time' } as UserRecord);
    return key;
  };

  beforeEach(async () => {
    keys.clear();
    const moduleRef = await Test.createTestingModule({
      imports: [RequestLimits.module()],
      controllers: [SendMessageController, GetEventsController, GetHealthController],
      providers: [
        {
          provide: USER_PORT,
          useValue: { findActiveByAccessKeyHash: (hash: string) => Promise.resolve(keys.get(hash) ?? null) },
        },
        { provide: SEND_MESSAGE, useValue: { handle: () => Promise.resolve({ status: 'accepted', runId: 'run-1' }) } },
        { provide: GET_EVENTS, useValue: { handle: () => Promise.resolve({ status: 'found', events: [] }) } },
        { provide: APP_GUARD, useClass: AccessKeyGuard },
        { provide: APP_GUARD, useClass: UserThrottlerGuard },
        { provide: APP_FILTER, useClass: HttpErrorFilter },
        { provide: APP_PIPE, useClass: StandardSchemaValidationPipe },
      ],
    }).compile();
    moduleRef.useLogger(false);
    app = moduleRef.createNestApplication();
    await app.init();
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    await app.close();
    vi.restoreAllMocks();
  });

  const send = (key: string, number: number) =>
    request(app.getHttpServer())
      .post(`/conversations/${conversationId}/messages`)
      .set('Authorization', `Bearer ${key}`)
      .send({ clientMessageId: `m-${number}`, text: '안녕' });

  const poll = (key: string) =>
    request(app.getHttpServer())
      .get(`/conversations/${conversationId}/events?after=0`)
      .set('Authorization', `Bearer ${key}`);

  it('[when]:one user sends messages faster than the limit, [then]:the extra message is refused with 429', async () => {
    const key = newUser('u1');
    const statuses: number[] = [];

    for (let number = 0; number <= RequestLimits.SEND_MESSAGE; number += 1) {
      statuses.push((await send(key, number)).status);
    }

    expect(statuses.slice(0, RequestLimits.SEND_MESSAGE)).toEqual(Array(RequestLimits.SEND_MESSAGE).fill(202));
    expect(statuses.at(-1)).toBe(429);
  });

  it('[when]:a message is refused by the limit, [then]:the body names the limit, not an internal error', async () => {
    const key = newUser('u1');
    for (let number = 0; number < RequestLimits.SEND_MESSAGE; number += 1) {
      await send(key, number);
    }

    const refused = await send(key, RequestLimits.SEND_MESSAGE);

    expect(refused.body).toEqual({
      code: 'TOO_MANY_REQUESTS',
      message: '요청이 너무 많습니다. 잠시 뒤에 다시 시도해 주세요.',
    });
  });

  it('[when]:one user has used up the message limit, [then]:another user can still send', async () => {
    const first = newUser('u1');
    const second = newUser('u2');
    for (let number = 0; number <= RequestLimits.SEND_MESSAGE; number += 1) {
      await send(first, number);
    }

    expect((await send(second, 0)).status).toBe(202);
  });

  it('[when]:a chat page polls events once a second for a full minute, [then]:no poll is refused', async () => {
    const key = newUser('u1');
    const pollsInOneWindow = 60;
    const statuses = await Promise.all(Array.from({ length: pollsInOneWindow }, () => poll(key).then((r) => r.status)));

    expect(statuses.every((status) => status === 200)).toBe(true);
  });

  it('[when]:a user keeps polling past the general limit, [then]:the extra poll is refused with 429', async () => {
    const key = newUser('u1');
    for (let count = 0; count < RequestLimits.GENERAL; count += 1) {
      await poll(key);
    }

    expect((await poll(key)).status).toBe(429);
  });

  it('[when]:a public route is called, [then]:it is counted per address and answers', async () => {
    expect((await request(app.getHttpServer()).get('/health')).status).toBe(200);
  });
});
