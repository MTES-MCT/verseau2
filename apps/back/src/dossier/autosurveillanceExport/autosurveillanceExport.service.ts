import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { isDeepStrictEqual } from 'node:util';
import type {
  RouteBody,
  RouteQuery,
  RouteResponse,
  getAutosurveillanceExportStatus,
  listAutosurveillanceExports,
  submitAutosurveillanceExport,
} from '@lib/dossier';
import { MasaProvider } from '@masa/masa.provider';
import { S3 } from '@s3/s3';
import type { CustomRequest } from '@shared/constants/customRequest';
import { UserGateway } from '@user/user.gateway';
import { ROLE, VERSEAU_AUTHORIZED_ROLES } from '@user/user.model';
import { AutosurveillanceExportGateway, EXPORT_TTL_MS, type ExportForm } from './autosurveillanceExport.gateway';

@Injectable()
export class AutosurveillanceExportService {
  constructor(
    @Inject(AutosurveillanceExportGateway) private readonly jobs: AutosurveillanceExportGateway,
    @Inject(S3) private readonly s3: S3,
    private readonly masa: MasaProvider,
    @Inject(UserGateway) private readonly users: UserGateway,
  ) {}

  async list(
    req: CustomRequest,
    { page, pageSize }: RouteQuery<typeof listAutosurveillanceExports>,
  ): Promise<RouteResponse<typeof listAutosurveillanceExports>> {
    const { userId, canExportQualified } = await this.currentAccess(req);
    const [jobs, total] = await this.jobs.listOwned({
      userId,
      canExportQualified,
      now: new Date(),
      page,
      pageSize,
    });

    return {
      data: jobs.map(({ id, form, status, expiresAt }) => ({
        exportId: id,
        libelle: form.libelle,
        dateDebutPeriode: form.dateDebutPeriode,
        dateFinPeriode: form.dateFinPeriode,
        status,
        expiresAt: expiresAt.toISOString(),
      })),
      total,
      page,
      pageSize,
    };
  }

  async submit(
    req: CustomRequest,
    { requestId, ...form }: RouteBody<typeof submitAutosurveillanceExport>,
  ): Promise<RouteResponse<typeof submitAutosurveillanceExport>> {
    const { userId, agCdn, canExportQualified } = await this.currentAccess(req);
    this.checkFluxAccess(form, canExportQualified);
    await this.validateOuvrages(form.ouvrages);

    const now = new Date();
    const job = await this.jobs.reserve(
      {
        userId,
        requestId,
        form: { ...form, agCdn },
        expiresAt: new Date(now.getTime() + EXPORT_TTL_MS),
      },
      now,
    );
    const { agCdn: _reservedAgCdn, ...reservedForm } = job.form;
    if (!isDeepStrictEqual(reservedForm, form)) {
      throw new ConflictException('Cette demande d’export a déjà été utilisée avec des critères différents.');
    }
    return { exportId: job.id };
  }

  async getStatus(
    req: CustomRequest,
    exportId: string,
  ): Promise<RouteResponse<typeof getAutosurveillanceExportStatus>> {
    const job = await this.findAccessibleJob(req, exportId);
    return { exportId: job.id, status: job.status };
  }

  async download(req: CustomRequest, exportId: string, signal: AbortSignal) {
    const { status, file } = await this.findAccessibleJob(req, exportId);
    if (status !== 'ready' || !file) {
      throw new ConflictException('Le fichier d’export n’est pas disponible.');
    }
    const { stream } = await this.s3.downloadStream(file.objectKey, signal);
    return { stream, filename: file.filename, type: file.type };
  }

  private async findAccessibleJob(req: CustomRequest, exportId: string) {
    const { userId, canExportQualified } = await this.currentAccess(req);
    const job = await this.jobs.findOwned(exportId, userId, new Date());
    if (!job) {
      throw new NotFoundException('Demande d’export introuvable.');
    }
    this.checkFluxAccess(job.form, canExportQualified);
    return job;
  }

  async currentAccess(req: CustomRequest): Promise<{
    userId: string;
    agCdn: number;
    canExportQualified: boolean;
  }> {
    const { cerbereId, itvCdn } = req.user;
    const user = await this.users.findBySub(cerbereId);
    if (!user?.email?.trim()) {
      throw new ForbiddenException('Votre compte Verseau n’est pas associé à un agent.');
    }
    const agent = await this.masa.findAgentByOrionLogin(user.email).catch((error: unknown) => {
      if (error instanceof Error && error.message === 'DUPLICATE_LOGIN') {
        throw new ForbiddenException('Votre compte Verseau est associé à plusieurs agents.');
      }
      throw error;
    });
    if (!agent) {
      throw new ForbiddenException('Votre compte Verseau n’est pas associé à un agent.');
    }
    if (!agent.mail?.trim() || itvCdn === null || agent.intervenantId !== itvCdn) {
      throw new ForbiddenException('Votre rattachement Verseau ne permet pas cet export.');
    }
    if (!Number.isSafeInteger(agent.agCdn) || agent.agCdn <= 0) {
      throw new ForbiddenException('Aucun code AG valide n’est associé à votre compte Verseau.');
    }
    const roles = new Set(
      (await this.masa.findRolesByPrCdn(agent.principalIdentifiant))?.map(({ roleOrionId }) => roleOrionId),
    );
    if (!VERSEAU_AUTHORIZED_ROLES.some((role) => roles.has(role))) {
      throw new ForbiddenException('Votre compte Verseau ne permet pas cet export.');
    }

    return {
      userId: user.id,
      agCdn: agent.agCdn,
      canExportQualified: roles.has(ROLE.EXPERT_BASSIN_VERSEAU) || roles.has(ROLE.EXPERT_NATIONAL_VERSEAU),
    };
  }

  private async validateOuvrages(ouvrages: ExportForm['ouvrages']): Promise<void> {
    const steuCodes = ouvrages.filter((o) => o.typeOuvrage === 'steu').map((o) => o.codeSandre);
    const sclCodes = ouvrages.filter((o) => o.typeOuvrage === 'scl').map((o) => o.codeSandre);
    const [steus, scls] = await Promise.all([
      this.masa.findSteuBatchBySandreCdas(steuCodes),
      this.masa.findSclBatchBySandreCdas(sclCodes),
    ]);
    const steu = new Set(steus.map((row) => row.ouvrageDepollutionCode));
    const scl = new Set(scls.map((row) => row.systemeCollecteCode));
    if (!steuCodes.every((code) => steu.has(code)) || !sclCodes.every((code) => scl.has(code))) {
      throw new BadRequestException('Un ouvrage sélectionné est inconnu pour ce type d’ouvrage.');
    }
  }

  private checkFluxAccess(form: ExportForm, canExportQualified: boolean): void {
    if (form.typeFlux === 'qualifie' && !canExportQualified) {
      throw new ForbiddenException('Votre compte Verseau ne permet pas l’export de données qualifiées.');
    }
  }
}
