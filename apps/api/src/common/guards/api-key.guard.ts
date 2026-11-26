import {
  Injectable,
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { Request } from 'express';

@Injectable()
export class ApiKeyGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const apiKey = request.headers['x-api-key'];

    if (!apiKey || typeof apiKey !== 'string') {
      throw new UnauthorizedException('Missing or invalid API key');
    }

    const expectedHash = process.env.API_KEY_HASH;
    if (!expectedHash) {
      throw new UnauthorizedException('API key authentication not configured');
    }

    const clientHash = crypto.createHash('sha256').update(apiKey, 'utf8').digest('hex');

    // Constant-time comparison
    const clientBuffer = Buffer.from(clientHash, 'utf8');
    const expectedBuffer = Buffer.from(expectedHash, 'utf8');

    if (
      clientBuffer.length !== expectedBuffer.length ||
      !crypto.timingSafeEqual(clientBuffer, expectedBuffer)
    ) {
      throw new UnauthorizedException('Missing or invalid API key');
    }

    return true;
  }
}
