import { Inject, Injectable, LOG_LEVELS } from '@nestjs/common';
import { MasaProvider } from '@masa/masa.provider';
import { RoseauGateway } from '@referentiel/roseau/roseau.gateway';
import {
  buildPointDeMesure,
  MesuresGraphItemDto,
  PaginatedMesuresResponse,
  PaginationQuery,
  MesuresSortByValue,
  type OuvrageTypeValue,
  mesurePropertyToHeaderMapper,
} from '@lib/dossier';
import { formatDate } from '@lib/shared';

import { CsvGenerator } from '@shared/csv/csv.types';
import {
  MesureFilters,
  SteuWithName,
  SclWithName,
  PointMesure,
  ParametreMesure,
  NomenclatureItem,
} from '@masa/masa.dto';
import { formatNullable } from '@shared/csv/csvFormatters';
import {
  buildCsvColumnsFromPropertyToHeaderMapper,
  type CsvFormattedRow,
} from '@shared/csv/propertyToHeaderCsvColumns';
import { PaginatedExportService } from '@shared/csv/paginatedExport.service';
import { TraceCalls } from '@shared/logger/traceCalls.decorator';
import { EvenementService, ListEvenementSteuOptions } from '../suivi-regulier/evenement/evenement.service';

type OuvrageScope = string[] | 'national';

export interface ListMesuresOptions extends PaginationQuery {
  ouvrageType: OuvrageTypeValue;
  authorizedSteuCdas: string[];
  authorizedSclCdas: string[];
  ouvrageCode: string;
  pmoCdn?: number;
  dateDebut: string;
  dateFin: string;
  parametreCode?: string;
  qualification?: string;
  statut?: string;
  finalite?: string;
  sortBy?: MesuresSortByValue;
  sortOrder?: 'ASC' | 'DESC';
}

@Injectable()
export class MesuresService {
  constructor(
    private readonly masaProvider: MasaProvider,
    @Inject(RoseauGateway) private readonly roseau: RoseauGateway,
    private readonly paginatedExportService: PaginatedExportService,
    @Inject(CsvGenerator) private readonly csvGenerator: CsvGenerator,
    private readonly evenementService: EvenementService,
  ) {}

  @TraceCalls(LOG_LEVELS[2])
  async listMesures(options: ListMesuresOptions): Promise<PaginatedMesuresResponse> {
    const {
      ouvrageType,
      authorizedSteuCdas,
      authorizedSclCdas,
      ouvrageCode,
      pmoCdn,
      parametreCode,
      qualification,
      statut,
      finalite,
      ...rest
    } = options;

    const authorizedCodes = ouvrageType === 'scl' ? authorizedSclCdas : authorizedSteuCdas;
    // Aucun repli sur l'ensemble des ouvrages autorisés si le code est vide ou hors droits.
    if (!ouvrageCode || !authorizedCodes.includes(ouvrageCode)) {
      return { data: [], total: 0, page: rest.page, pageSize: rest.pageSize };
    }

    const filters: MesureFilters = {
      ouvrageType,
      ouvrageDepollutionCodes: ouvrageType === 'steu' ? [ouvrageCode] : [],
      systemeCollecteCodes: ouvrageType === 'scl' ? [ouvrageCode] : [],
      ...(pmoCdn !== undefined ? { pointMesureId: pmoCdn } : {}),
      ...(parametreCode ? { parametreAnalyseCode: parametreCode } : {}),
      ...(qualification ? { resultatAnalyseQualification: qualification } : {}),
      ...(statut ? { resultatAnalyseStatut: statut } : {}),
      ...(finalite ? { analyseFinalite: finalite } : {}),
      ...rest,
    };

    const { data, total } = await this.masaProvider.findMesures(filters);

    return {
      data: data.map((row) => ({ ...row, prelevementDate: row.prelevementDate })),
      total,
      page: rest.page,
      pageSize: rest.pageSize,
    };
  }

  @TraceCalls(LOG_LEVELS[2])
  async getMesuresGraph(options: ListMesuresOptions): Promise<MesuresGraphItemDto[]> {
    const mesureDonneesBrutesRows = await this.paginatedExportService.collectAllRows(async (page, pageSize) => {
      const result = await this.listMesures({ ...options, page, pageSize });
      return { data: result.data, total: result.total };
    });

    if (mesureDonneesBrutesRows.length === 0) {
      return [];
    }

    const evenementByDate = new Map<
      string,
      { typeEvenementCode: string; typeEvenementLibelle: string; commentaire: string | null }
    >();

    const evenementRows = await this.paginatedExportService.collectAllRows(async (page, pageSize) => {
      const startDate = new Date(`${options.dateDebut}T00:00:00+01:00`);
      const endDate = new Date(`${getNextDayAsISODate(options.dateFin)}T00:00:00+01:00`);
      const filtresEvenement: ListEvenementSteuOptions = {
        authorizedSteuCdas: options.authorizedSteuCdas,
        startDate,
        endDate,
        ouvrageDepollutionCode:
          options.ouvrageType === 'steu' ? options.ouvrageCode : mesureDonneesBrutesRows[0].ouvrageDepollutionCode,
        page,
        pageSize,
      };
      const result = await this.evenementService.listEvenementSteu({ ...filtresEvenement, page, pageSize });
      return { data: result.data, total: result.total };
    });

    for (const evt of evenementRows) {
      evenementByDate.set(evt.date, {
        typeEvenementCode: evt.typeEvenementCode,
        typeEvenementLibelle: evt.typeEvenementLibelle,
        commentaire: evt.commentaire,
      });
    }

    return mesureDonneesBrutesRows.map((row) => {
      const dateKey = row.prelevementDate
        ? `${row.prelevementDate.getFullYear()}-${String(row.prelevementDate.getMonth() + 1).padStart(2, '0')}-${String(row.prelevementDate.getDate()).padStart(2, '0')}`
        : null;
      const evt = dateKey ? evenementByDate.get(dateKey) : undefined;
      return {
        ...row,
        typeEvenementCode: evt?.typeEvenementCode ?? null,
        typeEvenementLibelle: evt?.typeEvenementLibelle ?? null,
        commentaire: evt?.commentaire ?? null,
      };
    });
  }

  @TraceCalls(LOG_LEVELS[2])
  async exportMesuresCsv(options: ListMesuresOptions): Promise<string> {
    const rows = await this.paginatedExportService.collectAllRows(async (page, pageSize) => {
      const result = await this.listMesures({ ...options, page, pageSize });
      return { data: result.data, total: result.total };
    });

    const formattedRows: CsvFormattedRow[] = rows.map((row) => ({
      prelevementDate: formatDate(row.prelevementDate),
      pointMesure: buildPointDeMesure(row),
      pointMesureLocalisationCode: formatNullable(row.pointMesureLocalisationCode),
      parametre: row.parametreNomCourt ?? row.parametreAnalyseCode,
      resultatAnalyseValeur: formatNullable(row.resultatAnalyseValeur),
      uniteMesureSymbole: formatNullable(row.uniteMesureSymbole),
      resultatAnalyseQualification: formatNullable(row.resultatAnalyseQualification),
      analyseFinalite: formatNullable(row.analyseFinalite),
      resultatAnalyseStatut: formatNullable(row.resultatAnalyseStatut),
    }));

    return this.csvGenerator.generate(
      buildCsvColumnsFromPropertyToHeaderMapper(mesurePropertyToHeaderMapper),
      formattedRows,
    );
  }

  @TraceCalls(LOG_LEVELS[2])
  async listOuvrages(scope: OuvrageScope, search?: string): Promise<SteuWithName[]> {
    if (!search) {
      return scope === 'national' || !scope.length ? [] : this.masaProvider.findSteuWithNamesBySandreCdas(scope);
    }
    const term = search.trim();
    if (term.length < 2) {
      return [];
    }
    if (scope === 'national') {
      const rows = await this.roseau.searchOuvrages('steu', term);
      return rows.map(({ codeSandre, nom }) => ({ ouvrageDepollutionCode: codeSandre, ouvrageDepollutionNom: nom }));
    }
    return scope.length ? this.masaProvider.findSteuWithNamesBySandreCdasAndLabel(scope, term) : [];
  }

  @TraceCalls(LOG_LEVELS[2])
  async listSystemesCollecte(scope: OuvrageScope, search?: string): Promise<SclWithName[]> {
    if (!search) {
      return scope === 'national' || !scope.length ? [] : this.masaProvider.findSclWithNamesBySandreCdas(scope);
    }
    const term = search.trim();
    if (term.length < 2) {
      return [];
    }
    if (scope === 'national') {
      const rows = await this.roseau.searchOuvrages('scl', term);
      return rows.map(({ codeSandre, nom }) => ({ systemeCollecteCode: codeSandre, systemeCollecteNom: nom }));
    }
    return scope.length ? this.masaProvider.findSclWithNamesBySandreCdasAndLabel(scope, term) : [];
  }

  @TraceCalls(LOG_LEVELS[2])
  async listPointsMesure(
    authorizedSteuCdas: string[],
    authorizedSclCdas: string[],
    ouvrageType: OuvrageTypeValue,
    ouvrageCode: string,
    filters?: { localisationCodes?: string[] },
  ): Promise<PointMesure[]> {
    if (ouvrageType === 'scl') {
      if (!authorizedSclCdas.includes(ouvrageCode)) {
        return [];
      }
    } else {
      if (!authorizedSteuCdas.includes(ouvrageCode)) {
        return [];
      }
    }

    return this.masaProvider.findPointsMesureByOuvrage(ouvrageType, ouvrageCode, filters);
  }

  @TraceCalls(LOG_LEVELS[2])
  async listParametresMesure(
    authorizedSteuCdas: string[],
    authorizedSclCdas: string[],
    ouvrageType: OuvrageTypeValue,
    ouvrageCode: string,
    pmoCdn?: number,
  ): Promise<ParametreMesure[]> {
    if (ouvrageType === 'scl') {
      if (!authorizedSclCdas.includes(ouvrageCode)) {
        return [];
      }
    } else {
      if (!authorizedSteuCdas.includes(ouvrageCode)) {
        return [];
      }
    }

    return this.masaProvider.findParametresByOuvrageAndPmo(ouvrageType, ouvrageCode, pmoCdn);
  }

  async listFinalites(): Promise<NomenclatureItem[]> {
    return this.masaProvider.findFinalites();
  }

  async listStatuts(): Promise<NomenclatureItem[]> {
    return this.masaProvider.findStatuts();
  }

  async listQualifications(): Promise<NomenclatureItem[]> {
    return this.masaProvider.findQualifications();
  }
}

function getNextDayAsISODate(value: string): string {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}
