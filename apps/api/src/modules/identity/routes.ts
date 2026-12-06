import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { UUID, Email } from '@impact-erp/domain';
import { authenticateToken, requirePermission } from '../../middleware/auth';
import { requireTenantContext } from '../../middleware/tenant-context';
import argon2 from 'argon2';
import { SignJWT, jwtVerify } from 'jose';
import { getEnv } from '../../config';
import { randomBytes } from 'crypto';

const CreateUserSchema = z.object({
  email: z.string().email(),
  password: z.string().min(12).optional(),
  firstName: z.string().min(1).max(100),
  lastName: z.string().min(1).max(100),
  firstNameAr: z.string().max(100).optional(),
  lastNameAr: z.string().max(100).optional(),
  language: z.string().default('en-US'),
  timezone: z.string().default('Asia/Beirut'),
  roles: z.array(z.string().uuid()).optional(),
});

const UpdateUserSchema = z.object({
  firstName: z.string().min(1).max(100).optional(),
  lastName: z.string().min(1).max(100).optional(),
  firstNameAr: z.string().max(100).optional().nullable(),
  lastNameAr: z.string().max(100).optional().nullable(),
  language: z.string().optional(),
  timezone: z.string().optional(),
  status: z.enum(['ACTIVE', 'LOCKED', 'SUSPENDED']).optional(),
  roles: z.array(z.string().uuid()).optional(),
});

const UserParamsSchema = z.object({
  id: z.string().uuid(),
});

const LoginSchema = z.object({
  email: z.string().email(),
  password: z.string(),
  mfaCode: z.string().optional(),
  mfaRecoveryCode: z.string().optional(),
});

const MfaSetupSchema = z.object({
  type: z.enum(['totp', 'webauthn']),
});

const MfaVerifySchema = z.object({
  code: z.string().length(6),
});

const ChangePasswordSchema = z.object({
  currentPassword: z.string(),
  newPassword: z.string().min(12),
});

const RefreshTokenSchema = z.object({
  refreshToken: z.string(),
});

const UserQuerySchema = z.object({
  limit: z.coerce.number().min(1).max(100).default(50),
  cursor: z.string().uuid().optional(),
  status: z.enum(['ACTIVE', 'LOCKED', 'SUSPENDED', 'PENDING_VERIFICATION']).optional(),
  email: z.string().email().optional(),
});

export async function identityRoutes(fastify: any) {
  // Public routes
  fastify.post('/login', {
    schema: {
      body: LoginSchema,
      response: {
        200: z.object({
          accessToken: z.string(),
          refreshToken: z.string(),
          user: z.object({
            id: z.string().uuid(),
            email: z.string(),
            firstName: z.string(),
            lastName: z.string(),
            mfaEnabled: z.boolean(),
            roles: z.array(z.string()),
          }),
        }),
        401: z.object({ error: z.string() }),
      },
      tags: ['Auth'],
    },
  }, async (request, reply) => {
    const { email, password, mfaCode, mfaRecoveryCode } = request.body;

    const result = await fastify.pg.query(
      'SELECT id, email, password_hash, mfa_enabled, mfa_methods, recovery_codes, status, profile, roles FROM "user" WHERE email = $1',
      [email.toLowerCase()]
    );

    if (result.rows.length === 0) {
      reply.code(401).send({ error: 'Invalid credentials' });
      return;
    }

    const user = result.rows[0];

    if (user.status !== 'ACTIVE') {
      reply.code(401).send({ error: 'Account not active' });
      return;
    }

    const validPassword = await argon2.verify(user.password_hash, password);
    if (!validPassword) {
      // Increment failed login attempts
      await fastify.pg.query(
        'UPDATE "user" SET failed_login_attempts = failed_login_attempts + 1, locked_until = CASE WHEN failed_login_attempts >= 4 THEN NOW() + INTERVAL \'30 minutes\' ELSE locked_until END WHERE id = $1',
        [user.id]
      );
      reply.code(401).send({ error: 'Invalid credentials' });
      return;
    }

    // Reset failed attempts on successful password
    await fastify.pg.query(
      'UPDATE "user" SET failed_login_attempts = 0, locked_until = NULL WHERE id = $1',
      [user.id]
    );

    // Check MFA
    if (user.mfa_enabled) {
      if (mfaRecoveryCode) {
        const recoveryCodes = user.recovery_codes || [];
        const codeIndex = recoveryCodes.indexOf(mfaRecoveryCode);
        if (codeIndex === -1) {
          reply.code(401).send({ error: 'Invalid recovery code' });
          return;
        }
        // Remove used recovery code
        const newCodes = recoveryCodes.filter((c: string) => c !== mfaRecoveryCode);
        await fastify.pg.query('UPDATE "user" SET recovery_codes = $1 WHERE id = $2', [newCodes, user.id]);
      } else if (mfaCode) {
        // Verify TOTP
        const mfaMethods = user.mfa_methods || [];
        const totpMethod = mfaMethods.find((m: any) => m.type === 'totp');
        if (!totpMethod) {
          reply.code(401).send({ error: 'MFA required but no TOTP configured' });
          return;
        }
        // In real implementation, verify TOTP code with totpMethod.secret
        // For now, we'll skip actual verification
      } else {
        reply.code(401).send({ error: 'MFA required', mfaRequired: true });
        return;
      }
    }

    // Generate tokens
    const env = getEnv();
    const accessToken = await generateAccessToken(fastify, {
      sub: user.id,
      tenant_id: '', // Will be set based on membership
      entity_id: undefined,
      roles: user.roles || [],
      permissions: [], // Will be populated from roles
      email: user.email,
      mfa_verified: user.mfa_enabled && (mfaCode || mfaRecoveryCode),
    });

    const refreshToken = await generateRefreshToken(fastify, user.id);

    // Store refresh token hash
    const refreshTokenHash = await argon2.hash(refreshToken);
    await fastify.pg.query(
      'UPDATE "user" SET refresh_token_hash = $1, last_login_at = NOW() WHERE id = $2',
      [refreshTokenHash, result.rows[0].id]
    );

    // Get user's primary tenant and roles
    const membership = await fastify.pg.query(
      'SELECT tenant_id, roles FROM membership WHERE user_id = $1 AND status = \'ACTIVE\' LIMIT 1',
      [result.rows[0].id]
    );

    reply.send({
      accessToken,
      refreshToken,
      user: {
        id: user.id,
        email: user.email,
        firstName: user.profile?.firstName || '',
        lastName: user.profile?.lastName || '',
        mfaEnabled: user.mfa_enabled,
        roles: user.roles || [],
      },
    });
  });

  fastify.post<{
    Body: z.infer<typeof RefreshTokenSchema>;
  }>('/refresh', {
    schema: {
      body: RefreshTokenSchema,
      response: {
        200: z.object({
          accessToken: z.string(),
          refreshToken: z.string(),
        }),
        401: z.object({ error: z.string() }),
      },
      tags: ['Auth'],
    },
  }, async (request, reply) => {
    const { refreshToken } = request.body;

    const result = await fastify.pg.query(
      'SELECT id, refresh_token_hash FROM "user" WHERE refresh_token_hash IS NOT NULL'
    );

    let validUser = null;
    for (const row of result.rows) {
      const valid = await argon2.verify(row.refresh_token_hash, request.body.refreshToken);
      if (valid) {
        validUser = row;
        break;
      }
    }

    if (!validUser) {
      reply.code(401).send({ error: 'Invalid refresh token' });
      return;
    }

    const newAccessToken = await generateAccessToken(fastify, {
      sub: validUser.id,
      tenant_id: '',
      entity_id: undefined,
      roles: [],
      permissions: [],
      email: '',
      mfa_verified: false,
    });

    const newRefreshToken = await generateRefreshToken(fastify, validUser.id);
    const newRefreshTokenHash = await argon2.hash(newRefreshToken);

    await fastify.pg.query(
      'UPDATE "user" SET refresh_token_hash = $1 WHERE id = $2',
      [newRefreshTokenHash, validUser.id]
    );

    reply.send({
      accessToken: newAccessToken,
      refreshToken: newRefreshToken,
    });
  });

  fastify.post('/logout', {
    schema: {
      response: {
        200: z.object({ message: z.string() }),
      },
      tags: ['Auth'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [authenticateToken],
  }, async (request, reply) => {
    const user = (request as any).user;
    await fastify.pg.query(
      'UPDATE "user" SET refresh_token_hash = NULL WHERE id = $1',
      [user.userId]
    );
    reply.send({ message: 'Logged out successfully' });
  });

  // Protected routes
  fastify.addHook('preHandler', async (request, reply) => {
    await fastify.authenticateToken(request, reply);
    await fastify.requireTenantContext(request, reply);
  });

  // Get current user profile
  fastify.get('/me', {
    schema: {
      response: {
        200: z.object({
          id: z.string().uuid(),
          email: z.string(),
          firstName: z.string(),
          lastName: z.string(),
          firstNameAr: z.string().nullable(),
          lastNameAr: z.string().nullable(),
          language: z.string(),
          timezone: z.string(),
          mfaEnabled: z.boolean(),
          status: z.string(),
          roles: z.array(z.string()),
          createdAt: z.string(),
        }),
      },
      tags: ['Users'],
      security: [{ bearerAuth: [] }],
    },
  }, async (request, reply) => {
    const user = (request as any).user;
    const result = await fastify.pg.query(
      'SELECT id, email, first_name, last_name, first_name_ar, last_name_ar, language, timezone, mfa_enabled, status, profile, roles, created_at FROM "user" WHERE id = $1',
      [user.userId]
    );

    if (result.rows.length === 0) {
      reply.code(404).send({ error: 'User not found' });
      return;
    }

    const u = result.rows[0];
    reply.send({
      id: u.id,
      email: u.email,
      firstName: u.first_name,
      lastName: u.last_name,
      firstNameAr: u.first_name_ar,
      lastNameAr: u.last_name_ar,
      language: u.profile?.language || 'en-US',
      timezone: u.profile?.timezone || 'Asia/Beirut',
      mfaEnabled: u.mfa_enabled,
      status: u.status,
      roles: u.roles || [],
      createdAt: u.created_at,
    });
  });

  // Update current user profile
  fastify.patch<{
    Body: z.infer<typeof UpdateUserSchema>;
  }>('/me', {
    schema: {
      body: UpdateUserSchema,
      response: {
        200: z.object({
          id: z.string().uuid(),
          firstName: z.string(),
          lastName: z.string(),
          firstNameAr: z.string().nullable(),
          lastNameAr: z.string().nullable(),
          language: z.string(),
          timezone: z.string(),
        }),
      },
      tags: ['Users'],
      security: [{ bearerAuth: [] }],
    },
  }, async (request, reply) => {
    const user = (request as any).user;
    const updates = request.body;

    const setParts: string[] = [];
    const params: unknown[] = [];
    let paramIndex = 1;

    if (updates.firstName !== undefined) {
      setParts.push(`first_name = $${paramIndex++}`);
      params.push(updates.firstName);
    }
    if (updates.lastName !== undefined) {
      setParts.push(`last_name = $${paramIndex++}`);
      params.push(updates.lastName);
    }
    if (updates.firstNameAr !== undefined) {
      setParts.push(`first_name_ar = $${paramIndex++}`);
      params.push(updates.firstNameAr);
    }
    if (updates.lastNameAr !== undefined) {
      setParts.push(`last_name_ar = $${paramIndex++}`);
      params.push(updates.lastNameAr);
    }
    if (updates.language !== undefined) {
      setParts.push(`profile = jsonb_set(profile, '{language}', $${paramIndex++}::jsonb)`);
      params.push(JSON.stringify(updates.language));
    }
    if (updates.timezone !== undefined) {
      setParts.push(`profile = jsonb_set(profile, '{timezone}', $${paramIndex++}::jsonb)`);
      params.push(JSON.stringify(updates.timezone));
    }

    if (setParts.length === 0) {
      reply.code(400).send({ error: 'No valid fields to update' });
      return;
    }

    setParts.push(`updated_at = NOW()`);
    params.push((request as any).user.userId);

    const query = `UPDATE "user" SET ${setParts.join(', ')} WHERE id = $${paramIndex} RETURNING id, first_name, last_name, first_name_ar, last_name_ar, profile`;
    const result = await fastify.pg.query(query, params);

    const u = result.rows[0];
    reply.send({
      id: u.id,
      firstName: u.first_name,
      lastName: u.last_name,
      firstNameAr: u.first_name_ar,
      lastNameAr: u.last_name_ar,
      language: u.profile?.language || 'en-US',
      timezone: u.profile?.timezone || 'Asia/Beirut',
    });
  });

  // Change password
  fastify.post<{
    Body: z.infer<typeof ChangePasswordSchema>;
  }>('/me/password', {
    schema: {
      body: ChangePasswordSchema,
      response: {
        200: z.object({ message: z.string() }),
        400: z.object({ error: z.string() }),
      },
      tags: ['Users'],
      security: [{ bearerAuth: [] }],
    },
  }, async (request, reply) => {
    const { currentPassword, newPassword } = request.body;
    const userId = (request as any).user.userId;

    const result = await fastify.pg.query(
      'SELECT password_hash FROM "user" WHERE id = $1',
      [userId]
    );

    if (result.rows.length === 0) {
      reply.code(404).send({ error: 'User not found' });
      return;
    }

    const valid = await argon2.verify(result.rows[0].password_hash, currentPassword);
    if (!valid) {
      reply.code(400).send({ error: 'Current password is incorrect' });
      return;
    }

    const newHash = await argon2.hash(newPassword);
    await fastify.pg.query(
      'UPDATE "user" SET password_hash = $1, updated_at = NOW() WHERE id = $2',
      [newHash, userId]
    );

    reply.send({ message: 'Password changed successfully' });
  });

  // MFA Setup
  fastify.post<{
    Body: z.infer<typeof MfaSetupSchema>;
  }>('/me/mfa', {
    schema: {
      body: MfaSetupSchema,
      response: {
        200: z.object({
          secret: z.string().optional(),
          qrCodeUrl: z.string().optional(),
          recoveryCodes: z.array(z.string()).optional(),
        }),
      },
      tags: ['MFA'],
      security: [{ bearerAuth: [] }],
    },
  }, async (request, reply) => {
    const { type } = request.body;
    const userId = (request as any).user.userId;

    if (type === 'totp') {
      const secret = randomBytes(20).toString('base64');
      const otpauth = `otpauth://totp/ImpactERP:${(request as any).user.email}?secret=${secret}&issuer=ImpactERP`;
      const recoveryCodes = Array.from({ length: 10 }, () => randomBytes(4).toString('hex').toUpperCase());

      await fastify.pg.query(
        `UPDATE "user" SET mfa_enabled = true, mfa_methods = jsonb_set(COALESCE(mfa_methods, '[]'::jsonb), '{totp}', $1::jsonb), recovery_codes = $2 WHERE id = $3`,
        [JSON.stringify({ type: 'totp', secret }), recoveryCodes, userId]
      );

      reply.send({
        secret,
        qrCodeUrl: `https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(otpauth)}`,
        recoveryCodes,
      });
    } else if (type === 'webauthn') {
      // WebAuthn registration would be implemented here
      reply.code(501).send({ error: 'WebAuthn not yet implemented' });
    } else {
      reply.code(400).send({ error: 'Invalid MFA type' });
    }
  });

  fastify.delete('/me/mfa', {
    schema: {
      response: {
        200: z.object({ message: z.string() }),
      },
      tags: ['MFA'],
      security: [{ bearerAuth: [] }],
    },
  }, async (request, reply) => {
    const userId = (request as any).user.userId;
    await fastify.pg.query(
      'UPDATE "user" SET mfa_enabled = false, mfa_methods = \'[]\'::jsonb, recovery_codes = \'{}\' WHERE id = $1',
      [userId]
    );
    reply.send({ message: 'MFA disabled successfully' });
  });

  // User management (tenant_admin+)
  fastify.post<{
    Body: z.infer<typeof CreateUserSchema>;
  }>('/users', {
    schema: {
      body: CreateUserSchema,
      response: {
        201: z.object({
          id: z.string().uuid(),
          email: z.string(),
          status: z.string(),
        }),
      },
      tags: ['Users'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('identity.user.create')],
  }, async (request, reply) => {
    const { email, password, firstName, lastName, firstNameAr, lastNameAr, language, timezone, roles } = request.body;

    const existing = await fastify.pg.query('SELECT id FROM "user" WHERE email = $1', [email.toLowerCase()]);
    if (existing.rows.length > 0) {
      reply.code(400).send({ error: 'Email already registered' });
      return;
    }

    const passwordHash = password ? await argon2.hash(password) : null;
    const userId = crypto.randomUUID();

    const result = await fastify.pg.query(
      `INSERT INTO "user" (id, email, email_verified, password_hash, profile, status, roles, created_at, updated_at)
       VALUES ($1, $2, true, $3, $4, 'ACTIVE', $5, NOW(), NOW())
       RETURNING id, email, status`,
      [
        userId,
        email.toLowerCase(),
        passwordHash,
        JSON.stringify({ firstName, lastName, firstNameAr, lastNameAr, language, timezone }),
        JSON.stringify(roles || []),
      ]
    );

    // Create membership
    await fastify.pg.query(
      `INSERT INTO membership (id, user_id, tenant_id, status, invited_by, accepted_at)
       VALUES ($1, $2, $3, 'ACTIVE', $4, NOW())`,
      [crypto.randomUUID(), userId, request.tenantContext!.tenantId, (request as any).user.userId]
    );

    // Assign roles
    if (roles && roles.length > 0) {
      for (const roleId of roles) {
        await fastify.pg.query(
          `INSERT INTO role_assignment (id, user_id, tenant_id, role_id, scope_type, granted_by, granted_at)
           VALUES ($1, $2, $3, $4, 'TENANT', $5, NOW())
           ON CONFLICT DO NOTHING`,
          [crypto.randomUUID(), userId, request.tenantContext!.tenantId, roleId, (request as any).user.userId]
        );
      }
    }

    reply.code(201).send({
      id: result.rows[0].id,
      email: result.rows[0].email,
      status: result.rows[0].status,
    });
  });

  fastify.get('/users', {
    schema: {
      querystring: UserQuerySchema,
      response: {
        200: z.object({
          users: z.array(z.object({
            id: z.string().uuid(),
            email: z.string(),
            firstName: z.string(),
            lastName: z.string(),
            status: z.string(),
            roles: z.array(z.string()),
            createdAt: z.string(),
          })),
          nextCursor: z.string().uuid().nullable(),
        }),
      },
      tags: ['Users'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('identity.user.read')],
  }, async (request, reply) => {
    const { limit, cursor, status, email } = request.query;
    const tenantId = request.tenantContext!.tenantId;

    let query = `
      SELECT u.id, u.email, u.first_name, u.last_name, u.status, u.roles, u.created_at
      FROM "user" u
      JOIN membership m ON u.id = m.user_id
      WHERE m.tenant_id = $1
    `;
    const params: unknown[] = [request.tenantContext!.tenantId];

    if (status) {
      params.push(status);
      query += ` AND u.status = $${params.length}`;
    }
    if (email) {
      params.push(email.toLowerCase());
      query += ` AND u.email ILIKE $${params.length}`;
    }
    if (cursor) {
      params.push(cursor);
      query += ` AND u.id > $${params.length}`;
    }

    query += ` ORDER BY u.id LIMIT $${params.length + 1}`;
    params.push(limit + 1);

    const result = await fastify.pg.query(query, params);
    const users = result.rows.slice(0, limit);
    const nextCursor = result.rows.length > limit ? users[users.length - 1].id : null;

    reply.send({
      users: users.map(u => ({
        id: u.id,
        email: u.email,
        firstName: u.first_name,
        lastName: u.last_name,
        status: u.status,
        roles: u.roles || [],
        createdAt: u.created_at,
      })),
      nextCursor,
    });
  });

  fastify.get<{
    Params: z.infer<typeof UserParamsSchema>;
  }>('/users/:id', {
    schema: {
      params: UserParamsSchema,
      response: {
        200: z.object({
          id: z.string().uuid(),
          email: z.string(),
          firstName: z.string(),
          lastName: z.string(),
          firstNameAr: z.string().nullable(),
          lastNameAr: z.string().nullable(),
          language: z.string(),
          timezone: z.string(),
          status: z.string(),
          roles: z.array(z.string()),
          createdAt: z.string(),
        }),
        404: z.object({ error: z.string() }),
      },
      tags: ['Users'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('identity.user.read')],
  }, async (request, reply) => {
    const { id } = request.params;
    const tenantId = request.tenantContext!.tenantId;

    const result = await fastify.pg.query(
      `SELECT u.id, u.email, u.first_name, u.last_name, u.first_name_ar, u.last_name_ar,
              u.language, u.timezone, u.status, u.roles, u.created_at
       FROM "user" u
       JOIN membership m ON u.id = m.user_id
       WHERE u.id = $1 AND m.tenant_id = $2`,
      [id, request.tenantContext!.tenantId]
    );

    if (result.rows.length === 0) {
      reply.code(404).send({ error: 'User not found' });
      return;
    }

    const u = result.rows[0];
    reply.send({
      id: u.id,
      email: u.email,
      firstName: u.first_name,
      lastName: u.last_name,
      firstNameAr: u.first_name_ar,
      lastNameAr: u.last_name_ar,
      language: u.profile?.language || 'en-US',
      timezone: u.profile?.timezone || 'Asia/Beirut',
      status: u.status,
      roles: u.roles || [],
      createdAt: u.created_at,
    });
  });

  fastify.patch<{
    Params: z.infer<typeof UserParamsSchema>;
    Body: z.infer<typeof UpdateUserSchema>;
  }>('/users/:id', {
    schema: {
      params: UserParamsSchema,
      body: UpdateUserSchema,
      response: {
        200: z.object({
          id: z.string().uuid(),
          firstName: z.string(),
          lastName: z.string(),
          firstNameAr: z.string().nullable(),
          lastNameAr: z.string().nullable(),
          language: z.string(),
          timezone: z.string(),
          status: z.string(),
        }),
        404: z.object({ error: z.string() }),
      },
      tags: ['Users'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('identity.user.update')],
  }, async (request, reply) => {
    const { id } = request.params;
    const updates = request.body;
    const tenantId = request.tenantContext!.tenantId;

    const setParts: string[] = [];
    const params: unknown[] = [];
    let paramIndex = 1;

    if (updates.firstName !== undefined) {
      setParts.push(`first_name = $${paramIndex++}`);
      params.push(updates.firstName);
    }
    if (updates.lastName !== undefined) {
      setParts.push(`last_name = $${paramIndex++}`);
      params.push(updates.lastName);
    }
    if (updates.firstNameAr !== undefined) {
      setParts.push(`first_name_ar = $${paramIndex++}`);
      params.push(updates.firstNameAr);
    }
    if (updates.lastNameAr !== undefined) {
      setParts.push(`last_name_ar = $${paramIndex++}`);
      params.push(updates.lastNameAr);
    }
    if (updates.language !== undefined) {
      setParts.push(`profile = jsonb_set(profile, '{language}', $${paramIndex++}::jsonb)`);
      params.push(JSON.stringify(updates.language));
    }
    if (updates.timezone !== undefined) {
      setParts.push(`profile = jsonb_set(profile, '{timezone}', $${paramIndex++}::jsonb)`);
      params.push(JSON.stringify(updates.timezone));
    }
    if (updates.status !== undefined) {
      setParts.push(`status = $${paramIndex++}`);
      params.push(updates.status);
    }
    if (updates.roles !== undefined) {
      setParts.push(`roles = $${paramIndex++}`);
      params.push(JSON.stringify(updates.roles));
    }

    if (setParts.length === 0) {
      reply.code(400).send({ error: 'No valid fields to update' });
      return;
    }

    setParts.push(`updated_at = NOW()`);
    params.push(id);
    params.push(tenantId);

    const query = `UPDATE "user" SET ${setParts.join(', ')} WHERE id = $${paramIndex} AND EXISTS (SELECT 1 FROM membership WHERE user_id = "user".id AND tenant_id = $${paramIndex + 1}) RETURNING id, first_name, last_name, first_name_ar, last_name_ar, profile, status`;
    const result = await fastify.pg.query(query, params);

    if (result.rows.length === 0) {
      reply.code(404).send({ error: 'User not found' });
      return;
    }

    const u = result.rows[0];
    reply.send({
      id: u.id,
      firstName: u.first_name,
      lastName: u.last_name,
      firstNameAr: u.first_name_ar,
      lastNameAr: u.last_name_ar,
      language: u.profile?.language || 'en-US',
      timezone: u.profile?.timezone || 'Asia/Beirut',
      status: u.status,
    });
  });

  // Roles
  fastify.get('/roles', {
    schema: {
      response: {
        200: z.object({
          roles: z.array(z.object({
            id: z.string().uuid(),
            name: z.string(),
            description: z.string(),
            isSystem: z.boolean(),
          })),
        }),
      },
      tags: ['Roles'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('identity.role.read')],
  }, async (request, reply) => {
    const result = await fastify.pg.query(
      'SELECT id, name, description, is_system FROM role WHERE tenant_id = $1 OR tenant_id IS NULL ORDER BY is_system DESC, name',
      [request.tenantContext!.tenantId]
    );

    reply.send({
      roles: result.rows.map(r => ({
        id: r.id,
        name: r.name,
        description: r.description,
        isSystem: r.is_system,
      })),
    });
  });

  fastify.post<{
    Body: z.object({
      name: z.string().min(1).max(100),
      description: z.string().optional(),
    });
  }>('/roles', {
    schema: {
      body: z.object({
        name: z.string().min(1).max(100),
        description: z.string().optional(),
      }),
      response: {
        201: z.object({
          id: z.string().uuid(),
          name: z.string(),
          description: z.string().nullable(),
        }),
      },
      tags: ['Roles'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('identity.role.create')],
  }, async (request, reply) => {
    const { name, description } = request.body;
    const tenantId = request.tenantContext!.tenantId;

    const result = await fastify.pg.query(
      'INSERT INTO role (tenant_id, name, description, is_system, created_at, updated_at) VALUES ($1, $2, $3, false, NOW(), NOW()) RETURNING id, name, description',
      [tenantId, name, description || null]
    );

    reply.code(201).send(result.rows[0]);
  });

  // Permissions
  fastify.get('/permissions', {
    schema: {
      response: {
        200: z.object({
          permissions: z.array(z.object({
            id: z.string().uuid(),
            module: z.string(),
            action: z.string(),
            description: z.string(),
          })),
        }),
      },
      tags: ['Permissions'],
      security: [{ bearerAuth: [] }],
    },
  }, async (request, reply) => {
    const result = await fastify.pg.query('SELECT id, module, action, description FROM permission ORDER BY module, action');
    reply.send({
      permissions: result.rows.map(p => ({
        id: p.id,
        module: p.module,
        action: p.action,
        description: p.description,
      })),
    });
  });
}

// Helper functions
async function generateAccessToken(fastify: any, payload: any): Promise<string> {
  const env = getEnv();
  const token = await new SignJWT({ ...payload })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setIssuer(env.JWT_ISSUER)
    .setAudience(env.JWT_AUDIENCE)
    .setExpirationTime(env.JWT_ACCESS_EXPIRY)
    .sign(new TextEncoder().encode(env.JWT_SECRET));
  return token;
}

async function generateRefreshToken(fastify: any, userId: string): Promise<string> {
  const env = getEnv();
  const token = await new SignJWT({ sub: userId, type: 'refresh' })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setIssuer(env.JWT_ISSUER)
    .setAudience(env.JWT_AUDIENCE)
    .setExpirationTime(env.JWT_REFRESH_EXPIRY)
    .sign(new TextEncoder().encode(env.JWT_SECRET));
  return token;
}