import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { loadOpenApiSpec } from '../src/api-docs';
import { app } from './api-helpers';

type Operation = { responses?: Record<string, unknown> };
const spec = loadOpenApiSpec() as {
  openapi: string;
  paths: Record<string, Record<string, Operation>>;
  components: Record<string, Record<string, unknown>>;
};

// Every route the API serves must be in the contract.
const ROUTES: Array<[string, string]> = [
  ['post', '/auth/register'], ['post', '/auth/login'], ['post', '/auth/mfa/verify'], ['post', '/auth/refresh'],
  ['post', '/auth/logout'], ['post', '/auth/reauth'], ['get', '/auth/me'],
  ['get', '/customers/{customerId}'], ['get', '/customers/{customerId}/wallets'], ['post', '/customers/{customerId}/wallets'],
  ['get', '/wallets/{walletId}'], ['get', '/wallets/{walletId}/transactions'], ['get', '/wallets/{walletId}/statement'],
  ['get', '/customers/{customerId}/beneficiaries'], ['post', '/customers/{customerId}/beneficiaries'],
  ['delete', '/customers/{customerId}/beneficiaries/{beneficiaryId}'],
  ['post', '/transfers'], ['get', '/transfers/{transferId}'], ['post', '/transfers/{transferId}/reverse'],
  ['post', '/payment-intents'], ['get', '/payment-intents/{paymentIntentId}'], ['post', '/payment-intents/{paymentIntentId}/refund'],
  ['get', '/disputes'], ['post', '/disputes'], ['get', '/disputes/{disputeId}'], ['post', '/disputes/{disputeId}/resolve'],
  ['post', '/webhooks/razorpay'], ['get', '/audit-events'],
];

describe('OpenAPI contract', () => {
  it('is OpenAPI 3.1 and documents every route the API serves', () => {
    expect(spec.openapi).toBe('3.1.0');
    for (const [method, path] of ROUTES) {
      expect(spec.paths[path]?.[method], `${method.toUpperCase()} ${path}`).toBeDefined();
    }
  });

  it('every operation documents at least one error response', () => {
    for (const [path, operations] of Object.entries(spec.paths)) {
      for (const [method, op] of Object.entries(operations)) {
        const codes = Object.keys(op.responses ?? {});
        expect(codes.some((c) => c.startsWith('4') || c.startsWith('5')), `${method} ${path}`).toBe(true);
      }
    }
  });

  it('every $ref points to a component that exists', () => {
    const refs = [...JSON.stringify(spec).matchAll(/"\$ref":"#\/components\/(\w+)\/(\w+)"/g)];
    expect(refs.length).toBeGreaterThan(20);
    for (const [, kind, name] of refs) {
      expect(spec.components[kind]?.[name], `${kind}/${name}`).toBeDefined();
    }
  });

  it('serves Swagger UI and the machine-readable contract', async () => {
    expect((await request(app).get('/api/openapi.json')).body.openapi).toBe('3.1.0');
    expect((await request(app).get('/api/docs/')).status).toBe(200);
  });
});