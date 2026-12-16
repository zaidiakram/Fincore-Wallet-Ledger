import request from 'supertest';
import { expect, it } from 'vitest';
import { app } from './api-helpers';

it('malformed JSON returns 400 INVALID_JSON', async () => {
  const res = await request(app).post('/api/v1/auth/login').set('Content-Type', 'application/json').send('{"email": ');
  expect(res.status).toBe(400);
  expect(res.body.error.code).toBe('INVALID_JSON');
});

it('a body over the 100 KB limit returns 413, not 500', async () => {
  const res = await request(app)
    .post('/api/v1/auth/login')
    .set('Content-Type', 'application/json')
    .send(JSON.stringify({ email: 'a@b.c', password: 'x'.repeat(200_000) }));
  expect(res.status).toBe(413);
  expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
});