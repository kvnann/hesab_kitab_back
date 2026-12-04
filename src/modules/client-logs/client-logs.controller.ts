import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AuthenticatedUser,
  CurrentUser,
} from '../../common/decorators/current-user.decorator';
import { ClientLogsService } from './client-logs.service';
import { ClientLogsDto } from './dto/client-log.dto';

@ApiTags('client-logs')
@ApiBearerAuth()
@Controller('client-logs')
export class ClientLogsController {
  constructor(private readonly clientLogsService: ClientLogsService) {}

  @Post()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Report app-side errors and warnings',
    description:
      'The app batches its own errors (crashes, failed requests, failed offline ' +
      'uploads) and sends them here so they land in the server log next to the ' +
      'request they concern. Nothing is stored in the database.',
  })
  report(@CurrentUser() user: AuthenticatedUser, @Body() dto: ClientLogsDto): void {
    this.clientLogsService.record(user.id, dto.entries);
  }
}
