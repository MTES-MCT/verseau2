/* eslint-disable @typescript-eslint/unbound-method */
import { Test } from '@nestjs/testing';
import { Readable } from 'node:stream';
import type { INestApplication } from '@nestjs/common';
import { createMock } from '@golevelup/ts-jest';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DepotService } from './depot.service';
import { DepotController } from './depot.controller';
import { DepotAdminController } from './depotAdmin.controller';
import { DepotGateway } from './depot.gateway';
import { DepotUploadService } from './depotUpload.service';
import { DroitsDepotService } from './droitsDepot.service';
import { UserService } from '@user/user.service';
import { DroitsUserService } from '@user/droitsUser.service';
import { HasUserAccessToDepotGuard } from '@authentication/hasUserAccessToDepot.guard';
import { IsAdminGuard } from '@authentication/isAdmin.guard';
import { MeGuard } from '@authentication/me.guard';
import { S3 } from '@s3/s3';
import { LoggerService } from '@shared/logger/logger.service';
import { AntivirusStatus, DepotStatus, DepotStep } from '@lib/dossier';
import { cleanAnalysis } from '../../../test/fixtures/antivirus';
import { DepotEntity } from './depot.entity';
import { DepotError } from './depotError';
import { mapDepotEntityToDepotDto, mapDepotEntityToModel } from './depot.mapper';
import type { DepotModel } from './depot.model';
import { normalizeAntivirusAnalysis } from './antivirusAnalysis.model';

describe('user and admin original XML HTTP download gates', () => {
  const path = 'depots/dep_1/file.xml';
  const buffer = Buffer.from('<root/>');
  const depot = { id: 'dep_1', path, nomOriginalFichier: 'bilan.xml' } as DepotModel;
  const xmlRoutes = ['/depot/dep_1/xml', '/admin/depot/dep_1/xml'];
  const gateway = createMock<DepotGateway>();
  const s3 = createMock<S3>();
  let app: INestApplication<App>;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [DepotController, DepotAdminController],
      providers: [
        DepotService,
        { provide: DepotGateway, useValue: gateway },
        { provide: S3, useValue: s3 },
        { provide: LoggerService, useValue: createMock<LoggerService>() },
        { provide: DepotUploadService, useValue: createMock<DepotUploadService>() },
        { provide: DroitsDepotService, useValue: createMock<DroitsDepotService>() },
        { provide: UserService, useValue: createMock<UserService>() },
        { provide: DroitsUserService, useValue: createMock<DroitsUserService>() },
      ],
    })
      .overrideGuard(HasUserAccessToDepotGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(IsAdminGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(MeGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = module.createNestApplication();
    await app.init();
  });
  afterAll(() => app?.close());
  beforeEach(() => {
    jest.clearAllMocks();
    s3.downloadStream.mockImplementation(() =>
      Promise.resolve({ stream: Readable.from([buffer]), size: buffer.length }),
    );
  });

  it.each(['/depot/dep_1/rapport', '/admin/depot/dep_1/rapport'])('streams a PDF at %s', async (url) => {
    gateway.findDepotById.mockResolvedValue({ ...depot, rapportPath: 'report.pdf' });
    const pdf = Buffer.from('%PDF-1.7');
    s3.downloadStream.mockResolvedValueOnce({ stream: Readable.from([pdf]), size: pdf.length });
    const response = await request(app.getHttpServer()).get(url).expect(200);
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(response.headers['content-type']).toBe('application/pdf');
    expect(response.body).toEqual(pdf);
    expect(s3.downloadStream).toHaveBeenCalledWith('report.pdf', expect.any(AbortSignal));
    expect(s3.download).not.toHaveBeenCalled();
  });

  it.each([undefined, AntivirusStatus.PENDING, AntivirusStatus.INFECTED, AntivirusStatus.ERROR])(
    'both endpoints deny %s before S3 GET, regardless of authorization',
    async (status) => {
      const blockedDepot = mapDepotEntityToModel(
        Object.assign(new DepotEntity(), depot, {
          antivirusAnalysis: status ? { ...cleanAnalysis(depot.id, path), status } : undefined,
        }),
      );
      gateway.findDepotById.mockResolvedValue(blockedDepot);
      expect(mapDepotEntityToDepotDto(blockedDepot).xmlDownloadAvailable).toBe(false);
      for (const url of xmlRoutes) {
        await request(app.getHttpServer()).get(url).expect(403);
      }
      expect(s3.download).not.toHaveBeenCalled();
      expect(s3.downloadStream).not.toHaveBeenCalled();
    },
  );

  it.each([AntivirusStatus.CLEAN, AntivirusStatus.IGNORED])(
    '%s permits both attachment endpoints with no-store',
    async (status) => {
      gateway.findDepotById.mockResolvedValue({
        ...depot,
        antivirusAnalysis: { ...cleanAnalysis(depot.id, path), status },
      });
      for (const url of xmlRoutes) {
        const response = await request(app.getHttpServer()).get(url).expect(200);
        expect(response.headers['cache-control']).toBe('private, no-store');
        expect(response.headers['content-disposition']).toContain('attachment');
        expect(response.text).toBe(buffer.toString());
      }
    },
  );

  it('serves historical XML through both routes and reports legacy_unverified in the DTO', async () => {
    const historicalDepot = mapDepotEntityToModel(
      Object.assign(new DepotEntity(), depot, {
        antivirusAnalysis: {
          ...normalizeAntivirusAnalysis(depot.id),
          filePath: path,
          status: AntivirusStatus.LEGACY_UNVERIFIED,
        },
      }),
    );
    gateway.findDepotById.mockResolvedValue(historicalDepot);

    expect(mapDepotEntityToDepotDto(historicalDepot)).toMatchObject({
      antivirusStatus: AntivirusStatus.LEGACY_UNVERIFIED,
      xmlDownloadAvailable: true,
    });
    for (const url of xmlRoutes) {
      const response = await request(app.getHttpServer()).get(url).expect(200);
      expect(response.text).toBe(buffer.toString());
    }
  });

  it('denies a new antivirus rejection without a persisted analysis', async () => {
    const rejectedDepot = mapDepotEntityToModel(
      Object.assign(new DepotEntity(), depot, {
        status: DepotStatus.REJETE,
        step: DepotStep.CONTROLE_FAILED,
        stepHistory: [DepotStep.UPLOADING_TO_S3, DepotStep.PENDING, DepotStep.CONTROLE_FAILED],
        error: DepotError.ANTIVIRUS_TECHNICAL_FAILURE,
        antivirusAnalysis: null,
      }),
    );
    gateway.findDepotById.mockResolvedValue(rejectedDepot);

    expect(mapDepotEntityToDepotDto(rejectedDepot)).toMatchObject({
      antivirusStatus: AntivirusStatus.PENDING,
      xmlDownloadAvailable: false,
    });
    for (const url of xmlRoutes) {
      await request(app.getHttpServer()).get(url).expect(403);
    }
    expect(s3.download).not.toHaveBeenCalled();
    expect(s3.downloadStream).not.toHaveBeenCalled();
  });

  it('uses the saved clean verdict without revalidating the downloaded bytes', async () => {
    gateway.findDepotById.mockResolvedValue({
      ...depot,
      antivirusAnalysis: cleanAnalysis(depot.id, path),
    });
    const downloaded = Buffer.from('<downloaded/>');
    s3.downloadStream.mockImplementation(() =>
      Promise.resolve({ stream: Readable.from([downloaded]), size: downloaded.length }),
    );
    for (const url of xmlRoutes) {
      const response = await request(app.getHttpServer()).get(url).expect(200);
      expect(response.text).toBe(downloaded.toString());
    }
  });

  it('does not allow a verdict for another object to authorize the current XML', async () => {
    const changedDepot = { ...depot, antivirusAnalysis: cleanAnalysis(depot.id, 'processing/old.xml') };
    gateway.findDepotById.mockResolvedValue(changedDepot);
    expect(mapDepotEntityToDepotDto(changedDepot).xmlDownloadAvailable).toBe(false);
    for (const url of xmlRoutes) {
      await request(app.getHttpServer()).get(url).expect(403);
    }
    expect(s3.download).not.toHaveBeenCalled();
    expect(s3.downloadStream).not.toHaveBeenCalled();
  });
});
