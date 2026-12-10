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

@Injectable()
export class ControleV1DataFetcherService {
  constructor(
    private readonly masaProvider: MasaProvider,
    @Inject(RoseauGateway) private readonly roseauGateway: RoseauGateway,
    @Inject(LanceleauGateway) private readonly lanceleauGateway: LanceleauGateway,
  ) {}

  async load(fctAssainissement: FctAssainissement) {
    const rejets = fctAssainissement.ouvrages.flatMap((ouvrage) => ouvrage.valeurCaracteristiqueRejets ?? []);
    const ouvrageAvalCdas = rejets.map(({ destination }) => destination.cdOuvrageAval).filter(Boolean);
    const tlrefOccurrences = this.collectTlrefOccurrences(fctAssainissement, rejets);
    const [ouvrageData, referenceData, existingSupports] = await Promise.all([
      this.loadOuvrageData(fctAssainissement, ouvrageAvalCdas),
      this.loadReferences(fctAssainissement, tlrefOccurrences),
      this.loadSupportReferences(fctAssainissement),
    ]);
    return { ...ouvrageData, ...referenceData, ouvrageAvalCdas, tlrefOccurrences, existingSupports };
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

  private async loadOuvrageData(fctAssainissement: FctAssainissement, ouvrageAvalCdas: string[]) {
    const steuCdas = new Set(ouvrageAvalCdas);
    const intervenantRfas = new Set<string>();
    const emetteurRfa = fctAssainissement.scenario.emetteur?.cdIntervenant;
    if (emetteurRfa) {
      intervenantRfas.add(emetteurRfa);
    }
    for (const ouvrage of fctAssainissement.ouvrages) {
      if (ouvrage.cdOuvrageDepollution) {
        steuCdas.add(ouvrage.cdOuvrageDepollution);
      }
      if (ouvrage.maitreOuvrage?.cdIntervenant) {
        intervenantRfas.add(ouvrage.maitreOuvrage.cdIntervenant);
      }
      if (ouvrage.exploitant?.cdIntervenant) {
        intervenantRfas.add(ouvrage.exploitant.cdIntervenant);
      }
    }
    const sclCdas = new Set(fctAssainissement.systemesCollecte.map((scl) => scl.cdSystemeCollecte).filter(Boolean));
    const { references, exploitantLinks } = this.loadMasaData(fctAssainissement, [...steuCdas], [...intervenantRfas]);
    const [masaReferences, validExpSteuLinks, scls, validMoSteuLinks] = await Promise.all([
      references,
      exploitantLinks,
      this.roseauGateway.findSclsBySandreCdas([...sclCdas]),
      references.then(({ steus, itvs }) =>
        this.roseauGateway.checkMoSteuLinksBatch(
          this.extractSteuItvLinks(fctAssainissement, steus, itvs, 'maitreOuvrage'),
        ),
      ),
    ]);

    return {
      ...masaReferences,
      intervenantRfas,
      sclCdas,
      existingScls: new Set(scls.map((scl) => scl.systemeCollecteCode)),
      validMoSteuLinks,
      validExpSteuLinks,
    };
  }

  private loadMasaData(fctAssainissement: FctAssainissement, steuCdas: string[], intervenantRfas: string[]) {
    const references = Promise.all([
      this.masaProvider.findSteuBatchBySandreCdas(steuCdas),
      this.masaProvider.findItvBatchByRfas(intervenantRfas),
      this.masaProvider.checkPmoExistenceBatch(this.extractPmoQueries(fctAssainissement)),
      this.masaProvider.checkSclAgglomerationLinksBatch(this.extractSclLinks(fctAssainissement)),
    ]).then(([steus, itvs, existingPmos, validSclAgaLinks]) => ({ steus, itvs, existingPmos, validSclAgaLinks }));

    const exploitantLinks = references.then(({ steus, itvs }) =>
      this.masaProvider.checkExpSteuLinksBatch(this.extractSteuItvLinks(fctAssainissement, steus, itvs, 'exploitant')),
    );
    return { references, exploitantLinks };
  }

  private collectTlrefOccurrences(
    { ouvrages, systemesCollecte }: FctAssainissement,
    rejets: NonNullable<FctAssainissement['ouvrages'][number]['valeurCaracteristiqueRejets']>,
  ) {
    const conformites: string[] = [];
    const accreditations: string[] = [];
    for (const ouvrage of [...ouvrages, ...systemesCollecte]) {
      for (const pmo of ouvrage.pointMesure) {
        for (const prelevement of pmo.prelevement) {
          if (prelevement.accrePrlvt) {
            accreditations.push(prelevement.accrePrlvt);
          }
        }
      }
    }
    for (const scl of systemesCollecte) {
      for (const pmo of scl.pointMesure) {
        for (const prelevement of pmo.prelevement) {
          if (prelevement.conformitePrlvt) {
            conformites.push(prelevement.conformitePrlvt);
          }
        }
      }
    }

    return {
      LREF_61: rejets.map((rejet) => rejet.periodeCalcul).filter(Boolean),
      LREF_15: rejets.map(({ destination }) => destination.typeOuvrageAval).filter(Boolean),
      LREF_46: ouvrages
        .flatMap((ouvrage) => ouvrage.evenOuvragesAssainissement ?? [])
        .map((evenement) => evenement.typeEvenOuvrageAssainissement)
        .filter(Boolean),
      LREF_01: ouvrages.map((ouvrage) => ouvrage.typeOuvrageDepollution).filter(Boolean),
      LREF_09: ouvrages.map((ouvrage) => ouvrage.natureSystTraitementEauxUsees).filter(Boolean),
      LREF_92: conformites,
      LREF_44: accreditations,
    };
  }

  private async loadReferences(
    fctAssainissement: FctAssainissement,
    tlrefOccurrences: Record<string, (string | undefined)[]>,
  ) {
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

    const codesByList = new Map(
      Object.entries(tlrefOccurrences).map(([list, codes]) => [
        list,
        new Set(codes.filter((code): code is string => !!code)),
      ]),
    );
    for (const [field, list] of analyseTlrefLists) {
      codesByList.set(list, new Set([...(codesByList.get(list) ?? []), ...distinctCodes(field)]));
    }
    const tlrefCodes = [...codesByList].flatMap(([trlRfa, codes]) =>
      [...codes].map((tlrefEltCda) => ({ trlRfa, tlrefEltCda })),
    );
    const [tlrefs, fractions, parametres, unites] = await Promise.all([
      this.roseauGateway.findExistingTlrefCodes(tlrefCodes),
      this.lanceleauGateway.findExistingFanRfas(distinctCodes('cdFractionAnalysee')),
      this.lanceleauGateway.findExistingParRfas(distinctCodes('cdParametre')),
      this.lanceleauGateway.findExistingUrfRfas(distinctCodes('cdUniteMesure')),
    ]);

    const existingTlrefs = new Map<string, Set<string>>([...codesByList.keys()].map((list) => [list, new Set()]));
    for (const { trlRfa, tlrefEltCda } of tlrefs) {
      existingTlrefs.get(trlRfa)?.add(tlrefEltCda);
    }
    const references = new Map<AnalyseReferenceField, Set<string>>([
      ['cdFractionAnalysee', fractions],
      ['cdParametre', parametres],
      ['cdUniteMesure', unites],
    ]);
    for (const [field, list] of analyseTlrefLists) {
      references.set(field, existingTlrefs.get(list) ?? new Set());
    }
    const analyseData: AnalyseReferenceData = { analyses, references };
    return { analyseData, existingTlrefs };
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

  private extractSteuItvLinks(
    fctAssainissement: FctAssainissement,
    steus: SteuCdnBySandreCda[],
    itvs: ItvCdnByRfa[],
    role: 'maitreOuvrage' | 'exploitant',
  ): { steuCdn: number; itvCdn: number }[] {
    const links = new Map<string, { steuCdn: number; itvCdn: number }>();
    for (const ouvrage of fctAssainissement.ouvrages) {
      const steu = steus.find((s) => s.ouvrageDepollutionCode === ouvrage.cdOuvrageDepollution);
      const itv = itvs.find((i) => i.intervenantSiret === ouvrage[role]?.cdIntervenant);
      if (steu && itv) {
        const { ouvrageDepollutionId: steuCdn } = steu;
        const { intervenantId: itvCdn } = itv;
        links.set(`${steuCdn}:${itvCdn}`, { steuCdn, itvCdn });
      }
    }
    return [...links.values()];
  }
}
