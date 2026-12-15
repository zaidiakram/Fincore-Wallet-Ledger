import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { pool } from '../src/db';

const app = createApp();
afterAll(() => pool.end());

describe('http foundation', () => {
  it('GET /health returns ok with a request id', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('ok');
    expect(res.headers['x-request-id']).toBe(res.body.requestId);
  });

  it('GET /ready confirms the database is reachable', async () => {
    const res = await request(app).get('/ready');
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('ready');
  });

  it('reuses a valid incoming X-Request-Id', async () => {
    const res = await request(app).get('/health').set('X-Request-Id', 'test-request-123');
    expect(res.body.requestId).toBe('test-request-123');
  });

  it('returns the standard error format for unknown routes', async () => {
    const res = await request(app).get('/api/v1/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
    expect(typeof res.body.requestId).toBe('string');
  });

  it('rejects malformed JSON safely without leaking internals', async () => {
    const res = await request(app)
      .post('/api/v1/anything')
      .set('Content-Type', 'application/json')
      .send('{bad json');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_JSON');
    expect(JSON.stringify(res.body)).not.toMatch(/node_modules|\.ts:/);
  });
});