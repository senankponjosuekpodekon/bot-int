import { NestFactory } from '@nestjs/core';
import { ValidationPipe, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import * as cors from 'cors';
import { DataSource } from 'typeorm';
import { AppModule } from './app.module';
import { GlobalExceptionFilter } from './common/global-exception.filter';
import { initSentry } from './common/sentry';
import { csrfGuard } from './modules/auth/auth-cookies';

async function bootstrap() {
  initSentry();

  const app = await NestFactory.create(AppModule, { rawBody: true });
  const config = app.get(ConfigService);
  const logger = new Logger('Bootstrap');

  // Trust the first proxy hop (nginx / Render LB) so req.ip is the real client IP —
  // required for per-IP rate limiting to work correctly.
  const trustProxy = config.get<string>('TRUST_PROXY', '1');
  if (trustProxy !== 'false' && trustProxy !== '0') {
    // Express treats a *string* as a list of trusted IPs and a *number* as a hop count: '1' must become 1,
    // otherwise req.ip stays the proxy address and every per-IP rate limit collapses into one bucket.
    const hops = /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy === 'true' ? 1 : trustProxy;
    app.getHttpAdapter().getInstance().set('trust proxy', hops);
  }

  const databaseUrl = config.get<string>('DATABASE_URL');
  const dbHost = config.get<string>('DB_HOST');
  if (!databaseUrl && !dbHost) {
    throw new Error('Missing required database environment variables: DATABASE_URL or DB_HOST');
  }
  const jwtSecret = config.get<string>('JWT_SECRET');
  if (!jwtSecret) {
    throw new Error('Missing required environment variable: JWT_SECRET');
  }

  // Security: Helmet headers with CSP
  app.use(helmet({
    crossOriginEmbedderPolicy: false,
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'https:'],
        connectSrc: ["'self'"],
        fontSrc: ["'self'", 'data:'],
        objectSrc: ["'none'"],
        frameAncestors: ["'self'"],
      },
    },
    crossOriginOpenerPolicy: { policy: 'same-origin' },
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  }));

  // Security: CORS restricted to known origins
  const origins = new Set<string>(
    (config.get<string>('CORS_ORIGINS', 'http://localhost:3000') || 'http://localhost:3000')
      .split(',')
      .map((s) => s.trim().replace(/\/$/, ''))
      .filter(Boolean),
  );
  const siteUrl = config.get<string>('NEXT_PUBLIC_SITE_URL') || config.get<string>('SITE_URL');
  if (siteUrl) origins.add(siteUrl.replace(/\/$/, ''));
  const siteDomain = config.get<string>('NEXT_PUBLIC_SITE_DOMAIN') || config.get<string>('SITE_DOMAIN') || 'agents.stiamond.net';
  if (siteDomain) origins.add(`https://${siteDomain.replace(/\/$/, '')}`);
  const allowedOrigins = Array.from(origins);

  // Per-request CORS: widget endpoints are public, everything else uses allowed origins
  const corsMiddleware = (cors as any).default ?? cors;

  app.use(corsMiddleware((req: any, callback: any) => {
    const isWidget = req.path?.startsWith('/api/widget') || req.path?.startsWith('/widget');
    if (isWidget) {
      callback(null, {
        origin: true,
        credentials: false,
        methods: ['GET', 'POST', 'OPTIONS'],
        allowedHeaders: ['Content-Type'],
      });
    } else {
      callback(null, {
        origin: (origin: string | undefined, cb: any) => {
          if (!origin || allowedOrigins.includes(origin)) return cb(null, true);
          cb(new Error(`Origin ${origin} not allowed by CORS`));
        },
        credentials: true,
        methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      });
    }
  }));

  // Cookie-authenticated mutations must carry the X-Auth-Mode header (CSRF defence).
  app.use(csrfGuard);

  // Security: Global validation pipe
  app.useGlobalPipes(new ValidationPipe({
    whitelist: true,
    transform: true,
    forbidNonWhitelisted: true,
    transformOptions: { enableImplicitConversion: true },
  }));

  // Global exception filter
  app.useGlobalFilters(new GlobalExceptionFilter());

  // Request logging middleware
  app.use((req: any, res: any, next: any) => {
    const start = Date.now();
    const userAgent = req.headers?.['user-agent'] ?? '-';
    res.on('finish', () => {
      const duration = Date.now() - start;
      const status = res.statusCode;
      logger.log(`${req.method} ${req.originalUrl} ${status} ${userAgent} +${duration}ms`);
    });
    next();
  });

  app.setGlobalPrefix('api');

  // Swagger/OpenAPI — disabled in production
  const port = process.env.PORT || 3001;
  if (process.env.NODE_ENV !== 'production') {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('Stiamond API')
      .setDescription('Agent conversationnel IA — API documentation')
      .setVersion('1.0.0')
      .addBearerAuth()
      .build();
    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('api/docs', app, document);
    logger.log(`Swagger docs at http://localhost:${port}/api/docs`);
  }

  // Health check endpoint
  const healthHandler = async (req: any, res: any) => {
    let database: 'ok' | 'down' = 'ok';
    try {
      const dataSource = app.get(DataSource) as DataSource;
      await dataSource.query('SELECT 1');
    } catch {
      database = 'down';
    }
    const isHealthy = database === 'ok';
    res.status(isHealthy ? 200 : 503).json({
      status: isHealthy ? 'ok' : 'error',
      database,
      timestamp: new Date().toISOString(),
    });
  };
  app.use('/health', healthHandler);
  app.use('/api/health', healthHandler);

  await app.listen(port, '::');
  logger.log(`API running on http://localhost:${port}/api`);
  logger.log(`CORS origins: ${allowedOrigins.join(', ')}`);
}

bootstrap();
