import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Router } from 'express';
import swaggerUi from 'swagger-ui-express';
import YAML from 'yaml';

/** The contract lives in backend/openapi.yaml (inside the Docker image too). */
export function loadOpenApiSpec(): Record<string, unknown> {
  return YAML.parse(readFileSync(resolve(process.cwd(), 'openapi.yaml'), 'utf8'));
}

/** GET /api/docs (Swagger UI) and GET /api/openapi.json (machine-readable contract). */
export function apiDocsRouter(): Router {
  const spec = loadOpenApiSpec();
  const router = Router();
  router.get('/api/openapi.json', (_req, res) => {
    res.json(spec);
  });
  router.use('/api/docs', swaggerUi.serve, swaggerUi.setup(spec));
  return router;
}