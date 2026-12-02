import {
  CanActivate,
  type ExecutionContext,
  ForbiddenException,
  HttpStatus,
  Injectable,
  LOG_LEVELS,
} from '@nestjs/common';
import { NO_AUTHORIZED_OUVRAGES } from '@lib/shared';
import { MasaProvider } from '@masa/masa.provider';
import { LoggerService } from '@shared/logger/logger.service';
import { CustomRequest } from '@shared/constants/customRequest';
import { TraceCalls } from '@shared/logger/traceCalls.decorator';

// TODO : refactor en un guard et un middleware (AttachOuvragesInterceptor)
@Injectable()
export class HasUserAccessToOuvragesGuard implements CanActivate {
  constructor(
    private readonly logger: LoggerService,
    private readonly masaProvider: MasaProvider,
  ) {
    this.logger.setContext('HasUserAccessToOuvragesGuard');
  }

  @TraceCalls(LOG_LEVELS[2])
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<CustomRequest>();
    const { itvCdn } = request.user;

    if (itvCdn === null) {
      this.logger.warn('User has no itvCdn — access to ouvrages denied');
      throw new ForbiddenException('User is not linked to an intervenant');
    }

    const intervenant = await this.masaProvider.findIntervenantById(itvCdn);

    if (!intervenant?.intervenantSiret) {
      this.logger.warn('No intervenant or intervenantSiret found for user', { itvCdn });
      throw new ForbiddenException('User intervenant not found');
    }

    const { ouvrageDepollutionCodes, systemeCollecteCodes } = await this.masaProvider.findVSteuSclItvByItvRfa(
      intervenant.intervenantSiret,
    );

    if (ouvrageDepollutionCodes.length === 0 && systemeCollecteCodes.length === 0) {
      this.logger.warn('User has no authorized ouvrages', { itvCdn, intervenantSiret: intervenant.intervenantSiret });
      throw new ForbiddenException({
        statusCode: HttpStatus.FORBIDDEN,
        message: 'User has no authorized ouvrages',
        error: 'Forbidden',
        code: NO_AUTHORIZED_OUVRAGES,
      });
    }

    request.authorizedSteuCdas = [...ouvrageDepollutionCodes];
    request.authorizedSclCdas = [...systemeCollecteCodes];

    return true;
  }
}
