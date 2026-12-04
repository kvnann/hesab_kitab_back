import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsISO8601,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';

export const CLIENT_LOG_LEVELS = ['error', 'warn', 'info'] as const;
export type ClientLogLevel = (typeof CLIENT_LOG_LEVELS)[number];

export const CLIENT_LOGS_MAX_ENTRIES = 50;

export class ClientLogEntryDto {
  @ApiProperty({ enum: CLIENT_LOG_LEVELS })
  @IsIn(CLIENT_LOG_LEVELS)
  level!: ClientLogLevel;

  @ApiProperty({ maxLength: 64, example: 'draft_upload_failed' })
  @IsString()
  @Matches(/^[a-z][a-z0-9_.]{0,63}$/)
  event!: string;

  @ApiProperty({ maxLength: 500 })
  @IsString()
  @MaxLength(500)
  message!: string;

  @ApiProperty({ description: 'When it happened on the device (ISO 8601)' })
  @IsISO8601()
  at!: string;

  @ApiPropertyOptional({ description: 'X-Request-Id of the API call involved, if any' })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9._-]{8,64}$/)
  requestId?: string;

  @ApiPropertyOptional({ maxLength: 4000 })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  stack?: string;

  @ApiPropertyOptional({
    description: 'Flat key/value details. Only strings, numbers and booleans are kept.',
  })
  @IsOptional()
  @IsObject()
  details?: Record<string, unknown>;
}

export class ClientLogsDto {
  @ApiProperty({ type: [ClientLogEntryDto], maxItems: CLIENT_LOGS_MAX_ENTRIES })
  @IsArray()
  @ArrayMaxSize(CLIENT_LOGS_MAX_ENTRIES)
  @ValidateNested({ each: true })
  @Type(() => ClientLogEntryDto)
  entries!: ClientLogEntryDto[];
}
