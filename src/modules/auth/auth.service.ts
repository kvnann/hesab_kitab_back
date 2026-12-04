import {
  ConflictException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import * as argon2 from 'argon2';
import { createHash, randomBytes } from 'crypto';
import { DataSource, IsNull, MoreThan, Repository } from 'typeorm';
import { setContextUser } from '../../common/logging/request-context';
import { AppConfig } from '../../config/configuration';
import { User } from '../users/entities/user.entity';
import { LoginDto, SignupDto } from './dto/auth.dto';
import { RefreshToken } from './entities/refresh-token.entity';

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresAt: number;
}

export interface AuthResult {
  user: User;
  tokens: AuthTokens;
}

const ARGON2_OPTIONS: argon2.Options = {
  type: argon2.argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
};

const UNKNOWN_USER_HASH =
  '$argon2id$v=19$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService<AppConfig, true>,
    @InjectRepository(User)
    private readonly usersRepository: Repository<User>,
    @InjectRepository(RefreshToken)
    private readonly refreshTokensRepository: Repository<RefreshToken>,
  ) {}

  async signup(dto: SignupDto): Promise<AuthResult> {
    const username = dto.username.toLowerCase();
    const passwordHash = await argon2.hash(dto.password, ARGON2_OPTIONS);

    const user = await this.dataSource.transaction(async (manager) => {
      const existing = await manager.getRepository(User).findOneBy({ username });
      if (existing) {
        throw new ConflictException('This username is already taken');
      }
      return manager.getRepository(User).save(
        manager.getRepository(User).create({
          username,
          passwordHash,
          fullName: dto.fullName.trim(),
          note: dto.note ?? null,
        }),
      );
    });

    setContextUser(user.id);
    this.logger.log({ event: 'signup', userId: user.id }, 'Account created');
    const tokens = await this.issueTokens(user);
    return { user, tokens };
  }

  async verifyCredentials(username: string, password: string): Promise<User | null> {
    const user = await this.usersRepository
      .createQueryBuilder('user')
      .addSelect('user.passwordHash')
      .where('user.username = :username', { username: username.toLowerCase() })
      .getOne();

    const valid = await argon2
      .verify(user?.passwordHash ?? UNKNOWN_USER_HASH, password)
      .catch(() => false);

    return user && valid ? user : null;
  }

  async login(dto: LoginDto): Promise<AuthResult> {
    const user = await this.verifyCredentials(dto.username, dto.password);
    if (!user) {
      this.logger.warn(
        { event: 'login_failed', username: dto.username.toLowerCase().slice(0, 50) },
        'Login failed',
      );
      throw new UnauthorizedException('Invalid username or password');
    }
    setContextUser(user.id);
    this.logger.log({ event: 'login', userId: user.id }, 'Signed in');

    await this.refreshTokensRepository
      .createQueryBuilder()
      .delete()
      .where('user_id = :userId', { userId: user.id })
      .andWhere('(expires_at < now() OR revoked_at IS NOT NULL)')
      .execute();

    const tokens = await this.issueTokens(user);
    return { user, tokens };
  }

  async refresh(rawToken: string): Promise<AuthTokens> {
    const tokenHash = this.hashToken(rawToken);
    const stored = await this.refreshTokensRepository.findOne({
      where: { tokenHash, revokedAt: IsNull(), expiresAt: MoreThan(new Date()) },
      relations: { user: true },
    });
    if (!stored || !stored.user) {
      const known = await this.refreshTokensRepository.findOne({
        where: { tokenHash },
        select: { id: true, userId: true, revokedAt: true },
      });
      if (known?.revokedAt) {
        this.logger.warn(
          { event: 'refresh_token_reused', userId: known.userId },
          'A revoked refresh token was presented again',
        );
      } else {
        this.logger.log({ event: 'refresh_rejected', userId: known?.userId ?? null }, 'Refresh rejected');
      }
      throw new UnauthorizedException('Invalid or expired refresh token');
    }
    setContextUser(stored.user.id);

    stored.revokedAt = new Date();
    await this.refreshTokensRepository.save(stored);

    return this.issueTokens(stored.user);
  }

  async logout(rawToken: string): Promise<void> {
    const tokenHash = this.hashToken(rawToken);
    const result = await this.refreshTokensRepository.update(
      { tokenHash, revokedAt: IsNull() },
      { revokedAt: new Date() },
    );
    this.logger.log({ event: 'logout', revoked: result.affected ?? 0 }, 'Signed out');
  }

  private async issueTokens(user: User): Promise<AuthTokens> {
    const accessToken = await this.jwtService.signAsync({
      sub: user.id,
      username: user.username,
    });
    const decoded = this.jwtService.decode<{ exp: number }>(accessToken);

    const rawRefreshToken = randomBytes(48).toString('base64url');
    const ttlDays = this.configService.get('auth.refreshTtlDays', { infer: true });
    const expiresAt = new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000);
    await this.refreshTokensRepository.save(
      this.refreshTokensRepository.create({
        userId: user.id,
        tokenHash: this.hashToken(rawRefreshToken),
        expiresAt,
      }),
    );

    return {
      accessToken,
      refreshToken: rawRefreshToken,
      accessTokenExpiresAt: decoded.exp,
    };
  }

  private hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }
}
