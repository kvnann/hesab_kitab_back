import {
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as argon2 from 'argon2';
import { DataSource, Repository } from 'typeorm';
import { ChangePasswordDto, UpdateUserDto } from './dto/user.dto';
import { User } from './entities/user.entity';

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(User)
    private readonly usersRepository: Repository<User>,
  ) {}

  async findById(id: string): Promise<User> {
    const user = await this.usersRepository.findOneBy({ id });
    if (!user) throw new NotFoundException('User not found');
    return user;
  }

  async update(id: string, dto: UpdateUserDto): Promise<User> {
    const user = await this.findById(id);
    if (dto.fullName !== undefined) user.fullName = dto.fullName.trim();
    if (dto.note !== undefined) user.note = dto.note;
    return this.usersRepository.save(user);
  }

  async changePassword(id: string, dto: ChangePasswordDto): Promise<void> {
    const user = await this.usersRepository
      .createQueryBuilder('user')
      .addSelect('user.passwordHash')
      .where('user.id = :id', { id })
      .getOne();
    if (!user) throw new NotFoundException('User not found');

    const valid = await argon2.verify(user.passwordHash, dto.currentPassword);
    if (!valid) {
      this.logger.warn({ event: 'password_change_rejected', userId: id }, 'Password change rejected');
      throw new UnauthorizedException('Current password is incorrect');
    }

    user.passwordHash = await argon2.hash(dto.newPassword, {
      type: argon2.argon2id,
      memoryCost: 19456,
      timeCost: 2,
      parallelism: 1,
    });
    await this.usersRepository.save(user);
    this.logger.log({ event: 'password_changed', userId: id }, 'Password changed');
  }

  /**
   * Deletes the account and everything it owns. Its change history goes too, in
   * the same DB transaction: the privacy policy promises that deleting the
   * account deletes its data. Only the log line below (ids and counts, no
   * content) remains.
   */
  async remove(id: string): Promise<void> {
    const counts = await this.dataSource.transaction(async (manager) => {
      const result = await manager.getRepository(User).delete({ id });
      if (!result.affected) throw new NotFoundException('User not found');
      const history: unknown[] = await manager.query(
        `DELETE FROM "audit_logs" WHERE "user_id" = $1 RETURNING "id"`,
        [id],
      );
      return { historyRows: history.length };
    });
    this.logger.warn(
      { event: 'account_deleted', userId: id, historyRowsDeleted: counts.historyRows },
      'Account deleted',
    );
  }
}
