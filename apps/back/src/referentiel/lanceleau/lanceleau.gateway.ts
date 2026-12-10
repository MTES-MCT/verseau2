import {
  Agent,
  DroitsOuvragesParIntervenant,
  IntervenantAuth,
  ItvCdnByRfa,
  RolePrincipal,
  VSteuSclItvResult,
} from '@masa/masa.dto';

export interface LanceleauGateway {
  findIntervenantById(itvCdn: number): Promise<IntervenantAuth | null>;
  findItvBatchByRfas(rfas: string[]): Promise<ItvCdnByRfa[]>;
  findExistingSupRfas(rfas: string[]): Promise<Set<string>>;
  findExistingFanRfas(rfas: string[]): Promise<Set<string>>;
  findExistingParRfas(rfas: string[]): Promise<Set<string>>;
  findExistingUrfRfas(rfas: string[]): Promise<Set<string>>;
  hasRole(prCdn: number, roleCdn: number): Promise<boolean>;
  findOrionRolesByPrCdn(prCdn: number): Promise<RolePrincipal[] | null>;
  findAgentByOrionLogin(orionLogin: string): Promise<Agent | null>;
  findVSteuSclItvByCodes(steuCodes: string[], sclCodes: string[]): Promise<VSteuSclItvResult[]>;
  findVSteuSclItvByItvRfa(itvRfa: string): Promise<DroitsOuvragesParIntervenant>;
  findSiretByEmail(email: string): Promise<string | null>;
}

export const LanceleauGateway = Symbol('LanceleauGateway');
