import { Inject, Injectable } from '@nestjs/common';
import type { Analyse, FctAssainissement } from '@lib/parser';
import { MasaProvider } from '@masa/masa.provider';
import { ItvCdnByRfa, SteuCdnBySandreCda } from '@masa/masa.dto';
import { RoseauGateway } from '@referentiel/roseau/roseau.gateway';
import { LanceleauGateway } from '@referentiel/lanceleau/lanceleau.gateway';

const analyseTlrefLists = [
  ['inSituAnalyse', 'LREF_43'],
  ['statutRsAnalyse', 'LREF_20'],
  ['qualRsAnalyse', 'LREF_18'],
  ['cdMethode', 'LREF_45'],
  ['finalite', 'LREF_17'],
  ['accreAna', 'LREF_44'],
  ['cdRemAnalyse', 'LREF_21'],
] as const satisfies readonly [keyof Analyse, string][];

export type AnalyseReferenceField =
  (typeof analyseTlrefLists)[number][0] | 'cdFractionAnalysee' | 'cdParametre' | 'cdUniteMesure';

export interface AnalyseReferenceData {
  analyses: Analyse[];
  references: Map<AnalyseReferenceField, Set<string>>;
}

export interface ControleV1MasaData {
  steus: SteuCdnBySandreCda[];
  itvs: ItvCdnByRfa[];
  validExpSteuLinks: Set<string>;
  existingPmos: Set<string>;
  validSclAgaLinks: Set<string>;
}

@Injectable()
export class ControleV1DataFetcherService {
  constructor(
    private readonly masaProvider: MasaProvider,
    @Inject(RoseauGateway) private readonly roseauGateway: RoseauGateway,
    @Inject(LanceleauGateway) private readonly lanceleauGateway: LanceleauGateway,
  ) {}

  async load(
    fctAssainissement: FctAssainissement,
  ): Promise<ControleV1MasaData & { analyseData: AnalyseReferenceData; existingSupports: Set<string> }> {
    const [masaData, analyseData, existingSupports] = await Promise.all([
      this.loadMasaData(fctAssainissement),
      this.loadAnalyseReferences(fctAssainissement),
      this.loadSupportReferences(fctAssainissement),
    ]);
    return { ...masaData, analyseData, existingSupports };
  }

  private loadSupportReferences(fctAssainissement: FctAssainissement): Promise<Set<string>> {
    const codes = new Set<string>();
    for (const ouvrage of fctAssainissement.ouvrages) {
      for (const pmo of ouvrage.pointMesure) {
        for (const { cdSupport } of pmo.prelevement) {
          if (cdSupport) {
            codes.add(cdSupport);
          }
        }
      }
    }
    return this.lanceleauGateway.findExistingSupRfas([...codes]);
  }

  // Préchargement batch des données MASA (CTL002, CTL004, CTL005, CTL023)
  // Un seul appel par type de données pour tout le fichier, en parallèle.
  // Quand l'API REST MASA sera disponible, seul MasaProvider changera.
  private async loadMasaData(fctAssainissement: FctAssainissement): Promise<ControleV1MasaData> {
    const steuCdas = this.extractSteuCdas(fctAssainissement);
    const exploitantRfas = this.extractExploitantRfas(fctAssainissement);
    const [steus, itvs] = await Promise.all([
      this.masaProvider.findSteuBatchBySandreCdas(steuCdas),
      this.masaProvider.findItvBatchByRfas(exploitantRfas),
    ]);

    // Les liens CxnAdm dépendent des steuCdn/itvCdn récupérés ci-dessus
    const pmoQueries = this.extractPmoQueries(fctAssainissement);
    const sclLinks = this.extractSclLinks(fctAssainissement);
    const expLinks = this.extractExpLinks(fctAssainissement, steus, itvs);
    const [existingPmos, validSclAgaLinks, validExpSteuLinks] = await Promise.all([
      this.masaProvider.checkPmoExistenceBatch(pmoQueries),
      this.masaProvider.checkSclAgglomerationLinksBatch(sclLinks),
      this.masaProvider.checkExpSteuLinksBatch(expLinks),
    ]);

    return {
      steus,
      itvs,
      validExpSteuLinks,
      existingPmos,
      validSclAgaLinks,
    };
  }

  private async loadAnalyseReferences(fctAssainissement: FctAssainissement): Promise<AnalyseReferenceData> {
    const analyses = fctAssainissement.ouvrages.flatMap((ouvrage) =>
      ouvrage.pointMesure.flatMap((pmo) => pmo.prelevement.flatMap((prelevement) => prelevement.analyse)),
    );
    const distinctCodes = (field: AnalyseReferenceField) => {
      const codes = new Set<string>();
      for (const analyse of analyses) {
        const code = analyse[field];
        if (code) {
          codes.add(code);
        }
      }
      return [...codes];
    };

    const tlrefCodes = analyseTlrefLists.flatMap(([field, trlRfa]) =>
      distinctCodes(field).map((tlrefEltCda) => ({ trlRfa, tlrefEltCda })),
    );
    const [tlrefs, fractions, parametres, unites] = await Promise.all([
      this.roseauGateway.findExistingTlrefCodes(tlrefCodes),
      this.lanceleauGateway.findExistingFanRfas(distinctCodes('cdFractionAnalysee')),
      this.lanceleauGateway.findExistingParRfas(distinctCodes('cdParametre')),
      this.lanceleauGateway.findExistingUrfRfas(distinctCodes('cdUniteMesure')),
    ]);

    const references = new Map<AnalyseReferenceField, Set<string>>([
      ['cdFractionAnalysee', fractions],
      ['cdParametre', parametres],
      ['cdUniteMesure', unites],
    ]);
    for (const [field, list] of analyseTlrefLists) {
      references.set(
        field,
        new Set(tlrefs.filter(({ trlRfa }) => trlRfa === list).map(({ tlrefEltCda }) => tlrefEltCda)),
      );
    }
    return { analyses, references };
  }

  private extractSteuCdas(fctAssainissement: FctAssainissement): string[] {
    return fctAssainissement.ouvrages.map((o) => o.cdOuvrageDepollution).filter((cda): cda is string => !!cda);
  }

  private extractExploitantRfas(fctAssainissement: FctAssainissement): string[] {
    return fctAssainissement.ouvrages.map((o) => o.exploitant?.cdIntervenant).filter((rfa): rfa is string => !!rfa);
  }

  private extractPmoQueries(
    fctAssainissement: FctAssainissement,
  ): { cdSteu: string; numPmo: string; locPoint: string }[] {
    return fctAssainissement.ouvrages.flatMap((ouvrage) => {
      const cdSteu = ouvrage.cdOuvrageDepollution;
      if (!cdSteu) {
        return [];
      }
      return ouvrage.pointMesure
        .filter((pmo) => !!pmo.locGlobalePointMesure)
        .map((pmo) => ({ cdSteu, numPmo: pmo.numeroPointMesure, locPoint: pmo.locGlobalePointMesure as string }));
    });
  }

  private extractSclLinks(fctAssainissement: FctAssainissement): { cdScl: string; cdAga: string }[] {
    return fctAssainissement.systemesCollecte.flatMap((scl) => {
      const cdScl = scl.cdSystemeCollecte;
      const cdAga = scl.agglomerationAssainissement?.cdAgglomerationAssainissement;
      if (!cdScl || !cdAga) {
        return [];
      }
      return [{ cdScl, cdAga }];
    });
  }

  private extractExpLinks(
    fctAssainissement: FctAssainissement,
    steus: SteuCdnBySandreCda[],
    itvs: ItvCdnByRfa[],
  ): { steuCdn: number; itvCdn: number }[] {
    return fctAssainissement.ouvrages.flatMap((ouvrage) => {
      const steu = steus.find((s) => s.ouvrageDepollutionCode === ouvrage.cdOuvrageDepollution);
      const itv = itvs.find((i) => i.intervenantSiret === ouvrage.exploitant?.cdIntervenant);
      if (!steu || !itv) {
        return [];
      }
      return [{ steuCdn: steu.ouvrageDepollutionId, itvCdn: itv.intervenantId }];
    });
  }
}
