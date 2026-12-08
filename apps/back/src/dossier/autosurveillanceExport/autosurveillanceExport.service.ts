import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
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
import {
  AutosurveillanceExportGateway,
  EXPORT_TTL_MS,
  type ExportForm,
  type ExportOwner,
} from './autosurveillanceExport.gateway';
import { getVerseauExportBaseUrl, isVerseauExportMock } from './verseauExport.config';

@Injectable()
export class AutosurveillanceExportService {
  constructor(
    @Inject(AutosurveillanceExportGateway) private readonly jobs: AutosurveillanceExportGateway,
    @Inject(S3) private readonly s3: S3,
    private readonly config: ConfigService,
    private readonly masa: MasaProvider,
    @Inject(UserGateway) private readonly users: UserGateway,
  ) {}

  async list(
    req: CustomRequest,
    { page, pageSize }: RouteQuery<typeof listAutosurveillanceExports>,
  ): Promise<RouteResponse<typeof listAutosurveillanceExports>> {
    const access = await this.currentAccess(req);
    const [jobs, total] = await this.jobs.listOwned({
      ...access,
      steuCodes: req.authorizedSteuCdas ?? [],
      sclCodes: req.authorizedSclCdas ?? [],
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
    if (!isVerseauExportMock(this.config)) {
      getVerseauExportBaseUrl(this.config);
    }
    const { owner, agCdn, canExportQualified } = await this.currentAccess(req);
    this.checkFormAccess(req, form, canExportQualified);

    const now = new Date();
    const job = await this.jobs.reserve(
      {
        id: randomUUID(),
        owner,
        requestId,
        form: { ...form, agCdn },
        expiresAt: new Date(now.getTime() + EXPORT_TTL_MS),
      },
      now,
    );
    const { agCdn: reservedAgCdn, ...reservedForm } = job.form;
    if (!isDeepStrictEqual(reservedForm, form)) {
      throw new ConflictException('Cette demande d’export a déjà été utilisée avec des critères différents.');
    }
    if (reservedAgCdn !== agCdn) {
      throw new ConflictException(
        'Le rattachement de cette demande ne peut pas être confirmé. Créez une nouvelle demande.',
      );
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
    return { stream: await this.s3.downloadStream(file.objectKey, signal), filename: file.filename, type: file.type };
  }

  private async findAccessibleJob(req: CustomRequest, exportId: string) {
    const { owner, agCdn, canExportQualified } = await this.currentAccess(req);
    const job = await this.jobs.findOwned(exportId, owner, new Date());
    if (!job || (job.form.agCdn !== undefined && job.form.agCdn !== agCdn)) {
      throw new NotFoundException('Demande d’export introuvable.');
    }
    this.checkFormAccess(req, job.form, canExportQualified);
    return job;
  }

  private async currentAccess(req: CustomRequest): Promise<{
    owner: ExportOwner;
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
      owner: { cerbereId, itvCdn, principalId: agent.principalIdentifiant },
      agCdn: agent.agCdn,
      canExportQualified: roles.has(ROLE.EXPERT_BASSIN_VERSEAU) || roles.has(ROLE.EXPERT_NATIONAL_VERSEAU),
    };
  }

  private checkFormAccess(req: CustomRequest, form: ExportForm, canExportQualified: boolean): void {
    const steu = new Set(req.authorizedSteuCdas);
    const scl = new Set(req.authorizedSclCdas);
    if (!form.ouvrages.every(({ typeOuvrage, codeSandre }) => (typeOuvrage === 'steu' ? steu : scl).has(codeSandre))) {
      throw new ForbiddenException('Vous n’avez pas accès à tous les ouvrages sélectionnés.');
    }
    if (form.typeFlux === 'qualifie' && !canExportQualified) {
      throw new ForbiddenException('Votre compte Verseau ne permet pas l’export de données qualifiées.');
    }
  }
}
