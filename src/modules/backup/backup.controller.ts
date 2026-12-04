import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AuthenticatedUser,
  CurrentUser,
} from '../../common/decorators/current-user.decorator';
import { BackupFile, BackupService, RestoreResult } from './backup.service';

@ApiTags('backup')
@ApiBearerAuth()
@Controller('backup')
export class BackupController {
  constructor(private readonly backupService: BackupService) {}

  @Get()
  @ApiOperation({
    summary: "Export the signed-in user's contacts, wagons and transactions as JSON",
  })
  export(@CurrentUser() user: AuthenticatedUser): Promise<BackupFile> {
    return this.backupService.export(user.id);
  }

  @Post('restore')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Restore an exported backup file into the signed-in, empty account',
  })
  @ApiBody({ description: 'The JSON file produced by GET /backup (version 1, 2 or 3)' })
  restore(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: unknown,
  ): Promise<RestoreResult> {
    return this.backupService.restore(user.id, body);
  }
}
