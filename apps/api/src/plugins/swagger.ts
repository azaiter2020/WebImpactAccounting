import type { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';
import fastifySwagger from '@fastify/swagger';
import fastifySwaggerUi from '@fastify/swagger-ui';
import { jsonSchemaTransform } from 'fastify-type-provider-zod';
import { getEnv } from '../config/index.js';

async function swaggerPlugin(fastify: FastifyInstance) {
  const env = getEnv();

  if (!env.SWAGGER_ENABLED) {
    return;
  }

  await fastify.register(fastifySwagger, {
    // Routes declare zod schemas: turn them into JSON Schema, or the description lists zod's own objects.
    transform: jsonSchemaTransform,
    openapi: {
      info: {
        title: 'Impact ERP API',
        description: 'Enterprise Resource Planning API',
        version: '1.0.0',
        contact: {
          name: 'Impact ERP',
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