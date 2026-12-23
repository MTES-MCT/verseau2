/* eslint-disable @typescript-eslint/unbound-method */
import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { Readable } from 'node:stream';
import { ControleLimitError } from '@dossier/controle/isov1/controle.mapper';
import { ControleMetierProcessorService } from './controleMetierProcessor.service';
import { ControleMetierV2Service } from '@dossier/controle/metierv2/controleMetierV2.service';
import { ControleV1Service } from '@dossier/controle/isov1/controlev1.service';
import { DepotService } from '@dossier/depot/depot.service';
import { ControleGateway } from '@dossier/controle/controle.gateway';
import { S3 } from '@s3/s3';
import { DepotError } from '@dossier/depot/depotError';
import {
  ControleName,
  ControleType,
  ErrorCode,
  EvenementType,
  ControleStatus,
  DepotStep,
  DepotStatus,
  EtapeMetier,
} from '@lib/dossier';
import { QueueGateway, QueueName, RapportDestinataire } from '@queue/queue';
import type { Queue } from '@queue/queue';
import { SharedModule } from '@shared/shared.module';
import { loggerProviderMock } from '@shared/logger/logger.mock';

describe('ControleMetierProcessorService - sequential dispatch', () => {
  let service: ControleMetierProcessorService;
  let mockDataSource: DataSource;
  let mockS3: S3;
  let mockControleV1Service: ControleV1Service;
  let mockControleMetierV2Service: ControleMetierV2Service;
  let mockDepotService: DepotService;
  let mockQueueService: Queue;
  let mockControleGateway: ControleGateway;

  const depotId = 'depot_test_001';
  const filePath = 'test.xml';

  it('rejects control overflows without retry, downstream validation or email', async () => {
    jest.mocked(mockDataSource.transaction).mockRejectedValueOnce(new ControleLimitError());
    await service.process({ depotId, filePath, isFinalAttempt: false });
    expect(mockDepotService.update).toHaveBeenCalledWith(
      depotId,
      expect.objectContaining({
        status: DepotStatus.REJETE,
        error: DepotError.CONTROLE_LIMIT_EXCEEDED,
      }),
    );
    expect(mockQueueService.send).not.toHaveBeenCalled();
  });

  const aControle = (
    overloads: Partial<{ success: boolean; evenementType: EvenementType }> = {},
  ): {
    success: boolean;
    evenementType: EvenementType;
  } => ({
    success: true,
    evenementType: EvenementType.INFORMATION,
    ...overloads,
  });

  beforeEach(async () => {
    mockS3 = {
      downloadStream: jest.fn(),
    } as unknown as S3;

    mockDataSource = {
      transaction: jest.fn(),
    } as unknown as DataSource;

    mockControleV1Service = {
      execute: jest.fn(),
    } as unknown as ControleV1Service;

    mockControleMetierV2Service = {
      execute: jest.fn(),
    } as unknown as ControleMetierV2Service;

    mockDepotService = {
      update: jest.fn().mockResolvedValue({}),
    } as unknown as DepotService;

    mockQueueService = {
      send: jest.fn().mockResolvedValue('job-id'),
      work: jest.fn(),
    };

    mockControleGateway = {
      createControle: jest.fn(),
    } as unknown as ControleGateway;

    const module: TestingModule = await Test.createTestingModule({
      imports: [SharedModule],
      providers: [
        ControleMetierProcessorService,
        { provide: S3, useValue: mockS3 },
        { provide: DataSource, useValue: mockDataSource },
        { provide: ControleV1Service, useValue: mockControleV1Service },
        { provide: ControleMetierV2Service, useValue: mockControleMetierV2Service },
        { provide: DepotService, useValue: mockDepotService },
        { provide: QueueGateway, useValue: mockQueueService },
        { provide: ControleGateway, useValue: mockControleGateway },
        loggerProviderMock,
      ],
    }).compile();

    service = module.get<ControleMetierProcessorService>(ControleMetierProcessorService);

    jest.mocked(mockS3.downloadStream).mockImplementation(() =>
      Promise.resolve({
        stream: Readable.from([Buffer.from('<root/>')]),
        size: 7,
      }),
    );
  });

  describe('when business controls succeed', () => {
    it('dispatches the SANDRE control job', async () => {
      (mockDataSource.transaction as jest.Mock).mockImplementation((callback) =>
        Promise.resolve(
          callback({
            // transaction manager mock - not used directly by the mocked services
          }),
        ),
      );
      (mockControleV1Service.execute as jest.Mock).mockResolvedValue([aControle()]);
      (mockControleMetierV2Service.execute as jest.Mock).mockResolvedValue([aControle()]);

      await service.process({ depotId, filePath });

      expect(mockDepotService.update).toHaveBeenCalledWith(depotId, {
        controleStatus: ControleStatus.SUCCESS,
        step: DepotStep.CONTROLE_COMPLETED,
        etapeMetier: EtapeMetier.CONTROLE_METIER,
      });

      expect(mockQueueService.send).toHaveBeenCalledTimes(1);
      expect(mockQueueService.send).toHaveBeenCalledWith(QueueName.controle_sandre_upload, {
        depotId,
        filePath,
      });
      expect(mockQueueService.send).not.toHaveBeenCalledWith(QueueName.diffusion_rapport, expect.anything());
    });
  });

  describe('when business controls fail', () => {
    it('rejects the depot, sends a rapport to the deposant and does not dispatch SANDRE', async () => {
      (mockDataSource.transaction as jest.Mock).mockImplementation((callback) =>
        Promise.resolve(
          callback({
            // transaction manager mock - not used directly by the mocked services
          }),
        ),
      );
      (mockControleV1Service.execute as jest.Mock).mockResolvedValue([
        aControle({ success: false, evenementType: EvenementType.ERREUR }),
      ]);
      (mockControleMetierV2Service.execute as jest.Mock).mockResolvedValue([aControle()]);

      await service.process({ depotId, filePath });

      expect(mockDepotService.update).toHaveBeenCalledWith(depotId, {
        status: DepotStatus.REJETE,
        controleStatus: ControleStatus.FAILED,
        step: DepotStep.CONTROLE_FAILED,
        etapeMetier: EtapeMetier.CONTROLE_REFERENTIEL,
      });

      expect(mockQueueService.send).toHaveBeenCalledTimes(1);
      expect(mockQueueService.send).toHaveBeenCalledWith(QueueName.diffusion_rapport, {
        depotId,
        destinataires: [RapportDestinataire.DEPOSANT],
      });
      expect(mockQueueService.send).not.toHaveBeenCalledWith(QueueName.controle_sandre_upload, expect.anything());
    });
  });

  describe('when the follow-up enqueue fails', () => {
    it('rejects the depot with a technical error on the final attempt', async () => {
      (mockDataSource.transaction as jest.Mock).mockImplementation((callback) =>
        Promise.resolve(
          callback({
            // transaction manager mock - not used directly by the mocked services
          }),
        ),
      );
      (mockControleV1Service.execute as jest.Mock).mockResolvedValue([aControle()]);
      (mockControleMetierV2Service.execute as jest.Mock).mockResolvedValue([aControle()]);
      (mockControleGateway.createControle as jest.Mock).mockResolvedValue({});
      (mockQueueService.send as jest.Mock).mockRejectedValue(new Error('pg-boss insert failed'));

      await service.process({ depotId, filePath });

      expect(mockControleGateway.createControle).toHaveBeenCalledWith(
        expect.objectContaining({
          error: ErrorCode.E2_999,
          depotId,
        }),
      );

      expect(mockDepotService.update).toHaveBeenCalledWith(depotId, {
        status: DepotStatus.REJETE,
        step: DepotStep.CONTROLE_FAILED,
        controleStatus: ControleStatus.FAILED,
        error: DepotError.CONTROLE_METIER_TECHNICAL_FAILURE,
      });
    });

    it('rethrows without rejecting on a non-final attempt', async () => {
      (mockDataSource.transaction as jest.Mock).mockImplementation((callback) =>
        Promise.resolve(
          callback({
            // transaction manager mock - not used directly by the mocked services
          }),
        ),
      );
      (mockControleV1Service.execute as jest.Mock).mockResolvedValue([aControle()]);
      (mockControleMetierV2Service.execute as jest.Mock).mockResolvedValue([aControle()]);
      const enqueueError = new Error('pg-boss insert failed');
      (mockQueueService.send as jest.Mock).mockRejectedValue(enqueueError);

      await expect(service.process({ depotId, filePath, isFinalAttempt: false })).rejects.toThrow(enqueueError);

      expect(mockControleGateway.createControle).not.toHaveBeenCalled();
      expect(mockDepotService.update).toHaveBeenCalledTimes(2);
      expect(mockDepotService.update).toHaveBeenLastCalledWith(depotId, {
        controleStatus: ControleStatus.SUCCESS,
        step: DepotStep.CONTROLE_COMPLETED,
        etapeMetier: EtapeMetier.CONTROLE_METIER,
      });
    });
  });

  describe('when a technical error occurs', () => {
    it('creates a technical error control and rejects the depot on the final attempt', async () => {
      const testError = new Error('Database connection timeout');

      (mockDataSource.transaction as jest.Mock).mockImplementation((): Promise<never> => {
        throw testError;
      });
      (mockControleGateway.createControle as jest.Mock).mockResolvedValue({});

      await service.process({ depotId, filePath });

      expect(mockControleGateway.createControle).toHaveBeenCalledWith(
        expect.objectContaining({
          name: ControleName.CTL_TECHNICAL_ERROR,
          type: ControleType.CONTROLE_V2,
          success: false,
          evenementType: EvenementType.ERREUR,
          error: ErrorCode.E2_999,
          depotId,
        }),
      );

      expect(mockDepotService.update).toHaveBeenCalledWith(depotId, {
        status: DepotStatus.REJETE,
        step: DepotStep.CONTROLE_FAILED,
        controleStatus: ControleStatus.FAILED,
        error: DepotError.CONTROLE_METIER_TECHNICAL_FAILURE,
      });

      expect(mockQueueService.send).not.toHaveBeenCalled();
    });

    it('rethrows without persisting an error control or rejecting the depot when a retry remains', async () => {
      const testError = new Error('S3 connection reset');

      (mockDataSource.transaction as jest.Mock).mockImplementation((): Promise<never> => {
        throw testError;
      });

      await expect(service.process({ depotId, filePath, isFinalAttempt: false })).rejects.toThrow(testError);

      expect(mockControleGateway.createControle).not.toHaveBeenCalled();
      expect(mockDepotService.update).toHaveBeenCalledTimes(1);
      expect(mockDepotService.update).toHaveBeenCalledWith(depotId, {
        status: DepotStatus.EN_COURS_DE_TRAITEMENT,
        step: DepotStep.CONTROLE_IN_PROGRESS,
      });
      expect(mockQueueService.send).not.toHaveBeenCalled();
    });
  });
});
