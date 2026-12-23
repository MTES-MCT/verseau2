import { ControleError, ControleIndividuel, ControleType } from '@lib/dossier';
import { Injectable } from '@nestjs/common';
import { CreateControleModel } from '../controle.model';

export type ControleIndividuelWithoutSuccess = Omit<ControleIndividuel, 'success'>;
export class ControleLimitError extends Error {}

@Injectable()
export class ControleMapper {
  constructor() {}

  mapControlesIndividuelsToCreateControleModel(
    depotId: string,
    type: ControleType,
    controlesIndividuels: ControleIndividuelWithoutSuccess[],
  ): CreateControleModel[] {
    // Each V1/V2 result becomes both a database row and an entry in the buffered PDF.
    let rows = 0;
    let chars = 0;
    for (const control of controlesIndividuels) {
      rows += Math.max(1, control.errors.length);
      if (rows > 2_000) {
        throw new ControleLimitError('Too many control results');
      }
      for (const error of control.errors) {
        for (const param of error?.params ?? []) {
          chars += String(param).length;
          if (chars > 100_000) {
            throw new ControleLimitError('Control parameters too large');
          }
        }
      }
    }
    return controlesIndividuels
      .map((controleIndividuel: ControleIndividuelWithoutSuccess) => {
        if (controleIndividuel.errors.length === 0) {
          return {
            depotId: depotId,
            name: controleIndividuel.name,
            type: type,
            success: controleIndividuel.errors.length === 0,
          };
        } else {
          const controlesWithError: CreateControleModel[] = controleIndividuel.errors
            .filter((error: ControleError) => !!error)
            .map((error: ControleError) => {
              return {
                depotId: depotId,
                name: controleIndividuel.name,
                type: type,
                success: controleIndividuel.errors.length === 0,
                error: error.code,
                errorParams: error.params,
                evenementType: error.evenementType,
              };
            });
          return controlesWithError;
        }
      })
      .flat();
  }
}
