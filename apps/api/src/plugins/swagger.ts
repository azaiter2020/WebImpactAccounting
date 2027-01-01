import type { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';
import fastifySwagger from '@fastify/swagger';
import fastifySwaggerUi from '@fastify/swagger-ui';
import { jsonSchemaTransform } from 'fastify-type-provider-zod';
import { PUBLIC_ROUTES } from '../middleware/public-routes.js';
import { getEnv } from '../config/index.js';

async function swaggerPlugin(fastify: FastifyInstance) {
  const env = getEnv();

  if (!env.SWAGGER_ENABLED) {
    return;
  }

  await fastify.register(fastifySwagger, {
    // Routes declare zod schemas: turn them into JSON Schema, or the description lists zod's own objects.
    // Public routes need no token: they say so, instead of inheriting the bearer token below.
    transform: (input) => {
      const out = jsonSchemaTransform(input);
      const methods = [input.route.method].flat();
      const isPublic = methods.some((m) => PUBLIC_ROUTES.includes(`${m} ${input.url}`));
      return isPublic ? { ...out, schema: { ...out.schema, security: [] } } : out;
    },
    openapi: {
      info: {
        title: 'Impact Accounting System API',
        description: 'Enterprise Resource Planning API',
        version: '1.0.0',
        contact: {
          name: 'Impact Accounting System',
          email: 'api@impact-erp.com',
        },
      },
      servers: [
        { url: `http://${env.HOST}:${env.PORT}`, description: 'Development server' },
      ],
      components: {
        securitySchemes: {
          bearerAuth: {
            type: 'http',
            scheme: 'bearer',
            bearerFormat: 'JWT',
          },
          idempotencyKey: {
            type: 'apiKey',
            in: 'header',
            name: 'Idempotency-Key',
          },
        },
      },
      security: [
        { bearerAuth: [] },
      ],
      tags: [
        { name: 'Auth', description: 'Authentication endpoints' },
        { name: 'Tenants', description: 'Tenant management' },
        { name: 'Legal Entities', description: 'Legal entity management' },
        { name: 'Users', description: 'User management' },
        { name: 'Roles', description: 'Role and permission management' },
        { name: 'Chart of Accounts', description: 'COA management' },
        { name: 'Journals', description: 'Journal entry management' },
        { name: 'Periods', description: 'Fiscal period management' },
        { name: 'Currencies', description: 'Currency and FX rate management' },
        { name: 'Tax Codes', description: 'Tax code management' },
        { name: 'Reporting', description: 'Financial reports' },
        { name: 'Audit', description: 'Audit log' },
      ],
    },
  });

  await fastify.register(fastifySwaggerUi, {
    routePrefix: '/docs',
    uiConfig: {
      docExpansion: 'list',
      deepLinking: true,
    },
    staticCSP: true,
    transformStaticCSP: (header: string) => header.replace('script-src', "script-src 'unsafe-inline'"),
  });

  fastify.log.info('✅ Swagger documentation available at /docs');
}

export default fp(swaggerPlugin, { name: 'swagger', dependencies: ['database'] });