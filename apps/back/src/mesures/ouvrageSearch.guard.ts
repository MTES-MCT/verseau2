import { type ExecutionContext, Injectable } from '@nestjs/common';
import type { CustomRequest } from '@shared/constants/customRequest';
import { HasUserAccessToOuvragesGuard } from '@shared/guards/hasUserAccessToOuvrages.guard';

@Injectable()
export class OuvrageSearchGuard extends HasUserAccessToOuvragesGuard {
  override async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<CustomRequest>();
    return request.query.scope === 'national' || super.canActivate(context);
  }
}
