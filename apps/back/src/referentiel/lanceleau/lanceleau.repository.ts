import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { LanceleauGateway } from './lanceleau.gateway';
import { ItvEntity } from './entities/itv.entity';
import { SupEntity } from './entities/sup.entity';
import { FanEntity } from './entities/fan.entity';
import { ParEntity } from './entities/par.entity';
import { UrfEntity } from './entities/urf.entity';
import { OrionCredentialsEntity } from './entities/orionCredentials.entity';
import { OrionRoleForPrincipalEntity } from './entities/orionRoleForPrincipal.entity';
import { AgEntity } from './entities/ag.entity';
import { VSteuSclItvEntity } from './entities/vSteuSclItv.entity';
import {
  Agent,
  DroitsOuvragesParIntervenant,
  IntervenantAuth,
  ItvCdnByRfa,
  RolePrincipal,
  VSteuSclItvResult,
} from '@masa/masa.dto';

// Les recherches par email utilisateur utilisent le claim Cerbère email comme login Orion, et non comme mail de contact.
@Injectable()
export class LanceleauRepository implements LanceleauGateway {
  constructor(
    @InjectRepository(ItvEntity)
    private readonly itvRepository: Repository<ItvEntity>,
    @InjectRepository(SupEntity)
    private readonly supRepository: Repository<SupEntity>,
    @InjectRepository(FanEntity)
    private readonly fanRepository: Repository<FanEntity>,
    @InjectRepository(ParEntity)
    private readonly parRepository: Repository<ParEntity>,
    @InjectRepository(UrfEntity)
    private readonly urfRepository: Repository<UrfEntity>,
    @InjectRepository(OrionRoleForPrincipalEntity)
    private readonly orionRoleForPrincipalRepository: Repository<OrionRoleForPrincipalEntity>,
    @InjectRepository(AgEntity)
    private readonly agRepository: Repository<AgEntity>,
    @InjectRepository(VSteuSclItvEntity)
    private readonly vSteuSclItvRepository: Repository<VSteuSclItvEntity>,
  ) {}

  async findIntervenantById(itvCdn: number): Promise<IntervenantAuth | null> {
    const itv = await this.itvRepository.findOne({ where: { itvCdn } });
    if (!itv) {
      return null;
    }
    return {
      intervenantId: itv.itvCdn,
      intervenantNom: itv.itvNomLb,
      intervenantSiret: itv.itvRfa,
    };
  }

  async findItvByRfa(itvRfa: string): Promise<ItvEntity | null> {
    return this.itvRepository.findOne({ where: { itvRfa } });
  }

  async findItvBatchByRfas(rfas: string[]): Promise<ItvCdnByRfa[]> {
    if (rfas.length === 0) {
      return [];
    }
    const rows = await this.itvRepository
      .createQueryBuilder('itv')
      .where('itv.itv_rfa IN (:...rfas)', { rfas })
      .getMany();
    return rows.map((itv) => ({ intervenantSiret: itv.itvRfa, intervenantId: itv.itvCdn }));
  }

  async findSupByRfa(supRfa: string): Promise<SupEntity | null> {
    return this.supRepository.findOne({ where: { supRfa } });
  }

  async findExistingSupRfas(rfas: string[]): Promise<Set<string>> {
    if (rfas.length === 0) {
      return new Set();
    }

    // ANY infère le type de sup_rfa. L'ordinalité conserve le code exact du fichier.
    const rows = await this.supRepository.query<{ position: number }[]>(
      `WITH matching AS (
         SELECT sup_rfa FROM lanceleau.sup WHERE sup_rfa = ANY($1)
       )
       SELECT codes.position::int AS position
       FROM unnest($1) WITH ORDINALITY AS codes(rfa, position)
       WHERE EXISTS (SELECT 1 FROM matching WHERE matching.sup_rfa = codes.rfa)`,
      [rfas],
    );
    return new Set(rows.map(({ position }) => rfas[position - 1]));
  }

  async findFanByRfa(fanRfa: string): Promise<FanEntity | null> {
    return this.fanRepository.findOne({ where: { fanRfa } });
  }

  async findParByRfa(parRfa: string): Promise<ParEntity | null> {
    return this.parRepository.findOne({ where: { parRfa } });
  }

  async findUrfByRfa(urfRfa: string): Promise<UrfEntity | null> {
    return this.urfRepository.findOne({ where: { urfRfa } });
  }

  findExistingFanRfas(rfas: string[]): Promise<Set<string>> {
    return this.findExistingRfas('fan', rfas);
  }

  findExistingParRfas(rfas: string[]): Promise<Set<string>> {
    return this.findExistingRfas('par', rfas);
  }

  findExistingUrfRfas(rfas: string[]): Promise<Set<string>> {
    return this.findExistingRfas('urf', rfas);
  }

  private async findExistingRfas(table: 'fan' | 'par' | 'urf', rfas: string[]): Promise<Set<string>> {
    if (rfas.length === 0) {
      return new Set();
    }

    // ANY infère le type de la colonne du référentiel (bpchar en production).
    // L'ordinalité conserve le code exact du fichier.
    const repository = { fan: this.fanRepository, par: this.parRepository, urf: this.urfRepository }[table];
    const rows = await repository.query<{ position: number }[]>(
      `WITH matching AS (
         SELECT ${table}_rfa FROM lanceleau.${table} WHERE ${table}_rfa = ANY($1)
       )
       SELECT codes.position::int AS position
       FROM unnest($1) WITH ORDINALITY AS codes(rfa, position)
       WHERE EXISTS (SELECT 1 FROM matching WHERE matching.${table}_rfa = codes.rfa)`,
      [rfas],
    );
    return new Set(rows.map(({ position }) => rfas[position - 1]));
  }

  async hasRole(prCdn: number, roleCdn: number): Promise<boolean> {
    const role = await this.orionRoleForPrincipalRepository.findOne({ where: { prCdn, roleCdn } });
    return !!role;
  }

  async findOrionRolesByPrCdn(prCdn: number): Promise<RolePrincipal[] | null> {
    const roles = await this.orionRoleForPrincipalRepository.find({ where: { prCdn } });
    return roles.map((r) => ({
      principalIdentifiant: r.prCdn,
      roleOrionId: r.roleCdn,
    }));
  }

  async findAgentByOrionLogin(orionLogin: string): Promise<Agent | null> {
    const { raw, entities } = await this.buildAgentByOrionLoginQuery(orionLogin).getRawAndEntities();

    // TypeORM peut regrouper plusieurs lignes jointes sous la même entité AG.
    if (raw.length > 1) {
      throw new Error('DUPLICATE_LOGIN');
    }
    const [ag] = entities;
    if (!ag) {
      return null;
    }
    return {
      intervenantId: ag.itvCdn,
      principalIdentifiant: ag.prCdn,
      mail: ag.agMailLb?.trim() || null,
      nom: ag.agNomLb?.trim() || null,
      prenom: ag.agPrenomLb?.trim() || null,
    };
  }

  private mapVSteuSclItvEntityToResult(entity: VSteuSclItvEntity): VSteuSclItvResult {
    return {
      ouvrageDepollutionCode: entity.steuCda,
      systemeCollecteCode: entity.sclCda,
      maitreOuvrageSiret: entity.moItvRfa,
      prestataireAutosurveillanceSiret: entity.satItvRfa,
      agenceEauSiret: entity.aeItvRfa,
    };
  }

  async findVSteuSclItvByCodes(steuCodes: string[], sclCodes: string[]): Promise<VSteuSclItvResult[]> {
    if (steuCodes.length === 0 && sclCodes.length === 0) {
      return [];
    }

    const qb = this.vSteuSclItvRepository.createQueryBuilder('v');

    if (steuCodes.length > 0 && sclCodes.length > 0) {
      qb.where('v.steuCda IN (:...steuCodes) OR v.sclCda IN (:...sclCodes)', { steuCodes, sclCodes });
    } else if (steuCodes.length > 0) {
      qb.where('v.steuCda IN (:...steuCodes)', { steuCodes });
    } else {
      qb.where('v.sclCda IN (:...sclCodes)', { sclCodes });
    }

    const entities = await qb.getMany();
    return entities.map((e) => this.mapVSteuSclItvEntityToResult(e));
  }

  async findVSteuSclItvByItvRfa(itvRfa: string): Promise<DroitsOuvragesParIntervenant> {
    const droits = await this.vSteuSclItvRepository
      .createQueryBuilder('v')
      .select(
        `COALESCE(
          array_agg(DISTINCT v.steuCda ORDER BY v.steuCda) FILTER (WHERE v.steuCda <> ''),
          ARRAY[]::text[]
        )`,
        'ouvrageDepollutionCodes',
      )
      .addSelect(
        `COALESCE(
          array_agg(DISTINCT v.sclCda ORDER BY v.sclCda) FILTER (WHERE v.sclCda <> ''),
          ARRAY[]::text[]
        )`,
        'systemeCollecteCodes',
      )
      .where('v.moItvRfa = :itvRfa OR v.satItvRfa = :itvRfa OR v.aeItvRfa = :itvRfa', { itvRfa })
      .getRawOne<DroitsOuvragesParIntervenant>();

    return droits ?? { ouvrageDepollutionCodes: [], systemeCollecteCodes: [] };
  }

  async findSiretByEmail(email: string): Promise<string | null> {
    // Un agent sans intervenant doit aussi compter dans la détection d'un login ambigu.
    const rows = await this.buildAgentByOrionLoginQuery(email)
      .leftJoin(ItvEntity, 'itv', 'itv.itv_cdn = ag.itv_cdn')
      .select('itv.itv_rfa', 'itvRfa')
      .getRawMany<{ itvRfa: string | null }>();
    if (rows.length > 1) {
      throw new Error('DUPLICATE_LOGIN');
    }
    return rows[0]?.itvRfa ?? null;
  }

  private buildAgentByOrionLoginQuery(orionLogin: string) {
    return this.agRepository
      .createQueryBuilder('ag')
      .innerJoin(OrionCredentialsEntity, 'oc', 'ag.pr_cdn = oc.pr_cdn')
      .where('LOWER(TRIM(oc.login_lb)) = LOWER(:orionLogin)', { orionLogin: orionLogin.trim() })
      .limit(2);
  }
}
