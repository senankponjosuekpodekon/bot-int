import { Body, Controller, Post, Req, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { AuthService } from './auth.service';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import type { Request, Response } from 'express';
import { REFRESH_COOKIE, clearAuthCookies, isCookieMode, readCookie, setAuthCookies } from './auth-cookies';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  /** Sets the httpOnly cookies. In cookie mode (web app) the tokens are NOT returned in the body. */
  private respond<T extends { access_token?: string; refresh_token?: string }>(req: Request, res: Response, tokens: T) {
    if (!tokens) return tokens;
    setAuthCookies(res, tokens);
    if (isCookieMode(req)) {
      const { access_token: _a, refresh_token: _r, ...safe } = tokens as any;
      return safe;
    }
    return tokens;
  }

  private tokenFromCookieOrBody(req: Request, dto: RefreshTokenDto): string | undefined {
    return dto?.refreshToken || readCookie(req, REFRESH_COOKIE);
  }

  @Post('register')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @ApiOperation({ summary: 'Register a new tenant + user' })
  @ApiResponse({ status: 201, description: 'Tenant and user created' })
  @ApiResponse({ status: 409, description: 'Email already exists' })
  async register(@Body() dto: RegisterDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const tokens = await this.authService.register(dto);
    return this.respond(req, res, tokens as any);
  }

  @Post('login')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiOperation({ summary: 'Login and get JWT tokens' })
  @ApiResponse({ status: 200, description: 'Returns access + refresh tokens' })
  @ApiResponse({ status: 401, description: 'Invalid credentials' })
  async login(@Body() dto: LoginDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const tokens = await this.authService.login(dto);
    return this.respond(req, res, tokens as any);
  }

  @Post('refresh')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  @ApiOperation({ summary: 'Refresh access token' })
  @ApiResponse({ status: 200, description: 'Returns new access token' })
  @ApiResponse({ status: 401, description: 'Invalid refresh token' })
  async refresh(
    @Body() dto: RefreshTokenDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const tokens = await this.authService.refresh({
      refreshToken: this.tokenFromCookieOrBody(req, dto) as string,
    });
    return this.respond(req, res, tokens as any);
  }

  @Post('logout')
  @ApiOperation({ summary: 'Logout and invalidate refresh token' })
  @ApiResponse({ status: 200, description: 'Logged out successfully' })
  async logout(
    @Body() dto: RefreshTokenDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.authService.logout({
      refreshToken: this.tokenFromCookieOrBody(req, dto) as string,
    });
    clearAuthCookies(res);
    return result;
  }
}
