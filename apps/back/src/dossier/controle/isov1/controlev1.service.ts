import { Inject, Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import type { FctAssainissement } from '@lib/parser';
import { ControleError, ControleName, ControleType, ErrorCode, EvenementType } from '@lib/dossier';
import { ControleGateway } from '../controle.gateway';
import { ControleIndividuelWithoutSuccess, ControleMapper } from './controle.mapper';
import { ControleModel } from '../controle.model';
import { LoggerService } from '@shared/logger/logger.service';
import {
  type AnalyseReferenceData,
  type AnalyseReferenceField,
  ControleV1DataFetcherService,
} from './controleV1DataFetcher.service';
import { ItvCdnByRfa, SteuCdnBySandreCda } from '@masa/masa.dto';

@Injectable()
export class ControleV1Service {
  constructor(
    @Inject(ControleGateway) private readonly controleGateway: ControleGateway,
    private readonly controleMapper: ControleMapper,
    private readonly logger: LoggerService,
    private readonly controleV1DataFetcher: ControleV1DataFetcherService,
  ) {
    this.logger.setContext(ControleV1Service.name);
  }

  async execute(
    depotId: string,
    fctAssainissement: FctAssainissement,
    manager?: EntityManager,
  ): Promise<ControleModel[]> {
    const {
      steus,
      itvs,
      validMoSteuLinks,
      validExpSteuLinks,
      existingPmos,
      existingScls,
      validSclAgaLinks,
      analyseData,
      existingSupports,
      tlrefOccurrences,
      existingTlrefs,
      ouvrageAvalCdas,
      intervenantRfas,
      sclCdas,
    } = await this.controleV1DataFetcher.load(fctAssainissement);

    const existingSteus = new Set(steus.map(({ ouvrageDepollutionCode }) => ouvrageDepollutionCode));
    const existingItvs = new Set(itvs.map(({ intervenantSiret }) => intervenantSiret));
    const emetteurRfa = fctAssainissement.scenario.emetteur?.cdIntervenant;
    const verifyTlref = (list: keyof typeof tlrefOccurrences, name: ControleName, error: ErrorCode) =>
      this.verifyReferenceCodes(tlrefOccurrences[list], existingTlrefs.get(list), name, error);

    const tousControles = [
      this.verifySteuExists(fctAssainissement, steus),
      this.verifyMoSteuExists(fctAssainissement, steus, itvs, validMoSteuLinks),
      this.verifyExpSteuExists(fctAssainissement, steus, itvs, validExpSteuLinks),
      this.verifyPmoExists(fctAssainissement, existingPmos),
      this.verifySupExists(fctAssainissement, existingSupports),
      // CTL007: Vérification de l'existence du lieu d'analyse en BdD
      this.verifyAnalyseReference(analyseData, 'inSituAnalyse', ControleName.CTL007, ErrorCode.E2_007),
      // CTL008: Vérification de l'existence du statut de l'analyse en BdD
      this.verifyAnalyseReference(analyseData, 'statutRsAnalyse', ControleName.CTL008, ErrorCode.E2_008),
      // CTL009: Vérification de l'existence de la qualification de l'analyse en BdD
      this.verifyAnalyseReference(analyseData, 'qualRsAnalyse', ControleName.CTL009, ErrorCode.E2_009),
      // CTL010: Vérification de l'existence de la fraction analysée en BdD
      this.verifyAnalyseReference(analyseData, 'cdFractionAnalysee', ControleName.CTL010, ErrorCode.E2_010),
      // CTL011: Vérification de l'existence de la méthode d'analyse en BdD
      this.verifyAnalyseReference(analyseData, 'cdMethode', ControleName.CTL011, ErrorCode.E2_011),
      // CTL012: Vérification de l'existence du paramètre en BdD
      this.verifyAnalyseReference(analyseData, 'cdParametre', ControleName.CTL012, ErrorCode.E2_012),
      // CTL013: Vérification de l'existence de l'unité du paramètre en BdD
      this.verifyAnalyseReference(analyseData, 'cdUniteMesure', ControleName.CTL013, ErrorCode.E2_013),
      this.verifyReferenceCodes(intervenantRfas, existingItvs, ControleName.CTL014, ErrorCode.E2_014),
      // CTL015: Vérification de l'existence de la finalité de l'analyse en BdD
      this.verifyAnalyseReference(analyseData, 'finalite', ControleName.CTL015, ErrorCode.E2_015),
      // CTL016: Vérification de l'existence de l'accréditation de l'analyse en BdD
      this.verifyAnalyseReference(analyseData, 'accreAna', ControleName.CTL016, ErrorCode.E2_016),
      verifyTlref('LREF_61', ControleName.CTL017, ErrorCode.E2_017),
      verifyTlref('LREF_15', ControleName.CTL018, ErrorCode.E2_018),
      this.verifyReferenceCodes(ouvrageAvalCdas, existingSteus, ControleName.CTL019, ErrorCode.E2_019),
      verifyTlref('LREF_46', ControleName.CTL020, ErrorCode.E2_020),
      // CTL021: Vérification de l'existence du code remarque en BdD
      this.verifyAnalyseReference(analyseData, 'cdRemAnalyse', ControleName.CTL021, ErrorCode.E2_021),
      this.verifyReferenceCodes(sclCdas, existingScls, ControleName.CTL022, ErrorCode.E2_022),
      this.verifySystemeCollecteLinkedToAgglomeration(fctAssainissement, validSclAgaLinks),
      verifyTlref('LREF_01', ControleName.CTL024, ErrorCode.E2_024),
      verifyTlref('LREF_09', ControleName.CTL025, ErrorCode.E2_025),
      this.verifyReferenceCodes([emetteurRfa], existingItvs, ControleName.CTL026, ErrorCode.E2_026),
      // this.verifyTypeDeversoirOrageExists(fctAssainissement),
      verifyTlref('LREF_92', ControleName.CTL035, ErrorCode.E2_035),
      verifyTlref('LREF_44', ControleName.CTL036, ErrorCode.E2_036),
    ];
    const createControles = this.controleMapper.mapControlesIndividuelsToCreateControleModel(
      depotId,
      ControleType.CONTROLE_V1,
      tousControles,
    );
    const createdControles = await this.controleGateway.createControles(createControles, manager);
    if (!createdControles.every((controle) => controle.success)) {
      this.logger.log(
        `Validation failed for depot: ${depotId}, number of failed controls: ${createdControles.filter((c) => !c.success)?.length}`,
      );
    } else {
      this.logger.log(`Validation succeeded for depot: ${depotId}`);
    }
    return createdControles;
  }

  private verifyAnalyseReference(
    { analyses, references }: AnalyseReferenceData,
    field: AnalyseReferenceField,
    name: ControleName,
    error: ErrorCode,
  ): ControleIndividuelWithoutSuccess {
    const existing = references.get(field);
    const errors: ControleError[] = [];
    for (const analyse of analyses) {
      const code = analyse[field];
      if (code && !existing?.has(code)) {
        errors.push({ code: error, params: [code], evenementType: EvenementType.ERREUR });
      }
    }
    return { name, errors };
  }

  private verifyReferenceCodes(
    codes: Iterable<string | undefined>,
    existing: Set<string> | undefined,
    name: ControleName,
    error: ErrorCode,
  ): ControleIndividuelWithoutSuccess {
    const errors: ControleError[] = [];
    for (const code of codes) {
      if (code && !existing?.has(code)) {
        errors.push({ code: error, params: [code], evenementType: EvenementType.ERREUR });
      }
    }
    return { name, errors };
  }

  // CTL002: Vérification que l'ouvrage de dépollution (STEU) existe bien dans la table STEU de Roseau
  verifySteuExists(
    fctAssainissement: FctAssainissement,
    steus: SteuCdnBySandreCda[],
  ): ControleIndividuelWithoutSuccess {
    const errors: ControleError[] = [];

    for (const ouvrage of fctAssainissement.ouvrages) {
      const cdOuvrageDepollution = ouvrage.cdOuvrageDepollution;

      if (!cdOuvrageDepollution) {
        continue;
      }

      if (!steuExists(steus, cdOuvrageDepollution)) {
        errors.push({
          code: ErrorCode.E2_003,
          params: [cdOuvrageDepollution],
          evenementType: EvenementType.ERREUR,
        });
      }
    }

    return {
      name: ControleName.CTL002,
      errors: errors,
    };
  }

  // CTL003: Vérification que le maître d'ouvrage de l'ouvrage de dépollution (STEU) existe bien en BdD
  private verifyMoSteuExists(
    fctAssainissement: FctAssainissement,
    steus: SteuCdnBySandreCda[],
    itvs: ItvCdnByRfa[],
    moLinkSet: Set<string>,
  ): ControleIndividuelWithoutSuccess {
    const errors: ControleError[] = [];

    for (const ouvrage of fctAssainissement.ouvrages) {
      const cdOuvrageDepollution = ouvrage.cdOuvrageDepollution;
      const cdIntervenant = ouvrage.maitreOuvrage?.cdIntervenant;

      if (!cdOuvrageDepollution || !cdIntervenant) {
        continue;
      }

      const steu = findSteu(steus, cdOuvrageDepollution);
      if (!steu) {
        continue;
      }

      const itv = findItv(itvs, cdIntervenant);
      if (!itv) {
        errors.push({
          code: ErrorCode.E2_004,
          params: [cdIntervenant],
          evenementType: EvenementType.ERREUR,
        });
        continue;
      }

      if (!moLinkSet.has(`${steu.ouvrageDepollutionId}:${itv.intervenantId}`)) {
        errors.push({
          code: ErrorCode.E2_004,
          params: [cdIntervenant, cdOuvrageDepollution],
          evenementType: EvenementType.ERREUR,
        });
      }
    }

    return {
      name: ControleName.CTL003,
      errors: errors,
    };
  }

  // CTL004: Vérification que l'exploitant de l'ouvrage de dépollution (STEU) existe bien en BdD
  verifyExpSteuExists(
    fctAssainissement: FctAssainissement,
    steus: SteuCdnBySandreCda[],
    itvs: ItvCdnByRfa[],
    expLinkSet: Set<string>,
  ): ControleIndividuelWithoutSuccess {
    const errors: ControleError[] = [];

    for (const ouvrage of fctAssainissement.ouvrages) {
      const cdOuvrageDepollution = ouvrage.cdOuvrageDepollution;
      const cdIntervenant = ouvrage.exploitant?.cdIntervenant;

      if (!cdOuvrageDepollution || !cdIntervenant) {
        continue;
      }

      const steu = findSteu(steus, cdOuvrageDepollution);
      if (!steu) {
        continue;
      }

      const itv = findItv(itvs, cdIntervenant);
      if (!itv) {
        errors.push({
          code: ErrorCode.E2_005,
          params: [cdIntervenant],
          evenementType: EvenementType.ERREUR,
        });
        continue;
      }

      if (!expLinkSet.has(`${steu.ouvrageDepollutionId}:${itv.intervenantId}`)) {
        errors.push({
          code: ErrorCode.E2_005,
          params: [cdIntervenant, cdOuvrageDepollution],
          evenementType: EvenementType.ERREUR,
        });
      }
    }

    return {
      name: ControleName.CTL004,
      errors: errors,
    };
  }

  // CTL005: Vérification de l'existence du point de mesure en BdD
  verifyPmoExists(fctAssainissement: FctAssainissement, pmoSet: Set<string>): ControleIndividuelWithoutSuccess {
    const errors: ControleError[] = [];

    for (const ouvrage of fctAssainissement.ouvrages) {
      const cdOuvrageDepollution = ouvrage.cdOuvrageDepollution;
      if (!cdOuvrageDepollution) {
        continue;
      }

      for (const pmo of ouvrage.pointMesure) {
        const numeroPointMesure = pmo.numeroPointMesure;
        const locGlobalePointMesure = pmo.locGlobalePointMesure;

        if (!locGlobalePointMesure) {
          continue;
        }

        if (!pmoSet.has(`${cdOuvrageDepollution}:${numeroPointMesure}:${locGlobalePointMesure}`)) {
          errors.push({
            code: ErrorCode.E2_033,
            params: [numeroPointMesure, locGlobalePointMesure, cdOuvrageDepollution],
            evenementType: EvenementType.ERREUR,
          });
        }
      }
    }

    return {
      name: ControleName.CTL005,
      errors: errors,
    };
  }

  // CTL006: Vérification de l'existence du support en BdD
  private verifySupExists(
    fctAssainissement: FctAssainissement,
    existingSupports: Set<string>,
  ): ControleIndividuelWithoutSuccess {
    const errors: ControleError[] = [];

    for (const ouvrage of fctAssainissement.ouvrages) {
      for (const pmo of ouvrage.pointMesure) {
        for (const prlvt of pmo.prelevement) {
          if (prlvt.cdSupport && !existingSupports.has(prlvt.cdSupport)) {
            errors.push({
              code: ErrorCode.E2_006,
              params: [prlvt.cdSupport],
              evenementType: EvenementType.ERREUR,
            });
          }
        }
      }
    }

    return {
      name: ControleName.CTL006,
      errors: errors,
    };
  }

  // CTL023: Vérification que système de collecte (SCL) est rattaché à l'agglomération
  verifySystemeCollecteLinkedToAgglomeration(
    fctAssainissement: FctAssainissement,
    sclLinkSet: Set<string>,
  ): ControleIndividuelWithoutSuccess {
    const errors: ControleError[] = [];

    for (const scl of fctAssainissement.systemesCollecte) {
      const cdSystemeCollecte = scl.cdSystemeCollecte;
      if (!cdSystemeCollecte) {
        continue;
      }
      const cdAgglomerationAssainissement = scl.agglomerationAssainissement?.cdAgglomerationAssainissement;
      if (!cdAgglomerationAssainissement) {
        continue;
      }

      if (!sclLinkSet.has(`${cdSystemeCollecte}:${cdAgglomerationAssainissement}`)) {
        errors.push({
          code: ErrorCode.E2_023,
          params: [cdAgglomerationAssainissement, cdSystemeCollecte],
          evenementType: EvenementType.ERREUR,
        });
      }
    }

    return {
      name: ControleName.CTL023,
      errors: errors,
    };
  }

  // // CTL034: Pour les localisations = ('A2','A3','A4','A5','A6','A7','A8'), contrôler que le point de mesure représenté par le couple (<NumeroPointMesure>,<LocGlobalePointMesure>) existe bien dans ROSEAU et qu'il est valide pour la période de dates déposées
  // async verifyTypeDeversoirOrageExists(
  //   // eslint-disable-next-line @typescript-eslint/no-unused-vars
  //   fctAssainissement: FctAssainissement,
  // ): Promise<ControleIndividuelWithoutSuccess> {
  //   const errors: ControleError[] = [];

  //   return {
  //     name: ControleName.CTL034,
  //     errors: errors,
  //   };
  // }
}

function steuExists(steus: SteuCdnBySandreCda[], sandreCda: string): boolean {
  return steus.some((s) => s.ouvrageDepollutionCode === sandreCda);
}

function findSteu(steus: SteuCdnBySandreCda[], sandreCda: string): SteuCdnBySandreCda | undefined {
  return steus.find((s) => s.ouvrageDepollutionCode === sandreCda);
}

function findItv(itvs: ItvCdnByRfa[], rfa: string): ItvCdnByRfa | undefined {
  return itvs.find((i) => i.intervenantSiret === rfa);
}
