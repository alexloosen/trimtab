import { AuthenticationError, ConflictError, NotFoundError, PermissionError, ValidationError } from '@trimtab/core';
import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';

/**
 * Maps domain errors to HTTP responses in one place. Client errors keep their message;
 * anything unexpected is logged and answered with a generic 500.
 */
export function handleError(error: FastifyError | Error, request: FastifyRequest, reply: FastifyReply) {
  if (error instanceof ValidationError) return reply.code(400).send({ error: error.message });
  if (error instanceof AuthenticationError) return reply.code(401).header('www-authenticate', 'Bearer').send({ error: error.message });
  if (error instanceof PermissionError) return reply.code(403).send({ error: error.message });
  if (error instanceof NotFoundError) return reply.code(404).send({ error: error.message });
  if (error instanceof ConflictError) return reply.code(409).send({ error: error.message });
  const status = (error as Partial<FastifyError>).statusCode;
  if (status !== undefined && status >= 400 && status < 500) {
    return reply.code(status).send({ error: error.message });
  }
  request.log.error(error);
  return reply.code(500).send({ error: 'Internal error' });
}
