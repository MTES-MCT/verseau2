/* eslint-disable @typescript-eslint/unbound-method */
import { Test, TestingModule } from '@nestjs/testing';
import { SftpAgentVerseauProcessorService } from './sftpAgentVerseauProcessor.service';
import { AgentVerseauClient } from '@infra/agentVerseauClient/agentVerseauClient';
import { S3 } from '@s3/s3';
import { DepotService } from '@dossier/depot/depot.service';
import { LoggerService } from '@shared/logger/logger.service';
import { DepotStatus, DepotStep, EtapeMetier } from '@lib/dossier';
import { setContactInXml } from '@lib/parser';
import { MasaProvider } from '@masa/masa.provider';
import { createMock, DeepMocked } from '@golevelup/ts-jest';

jest.mock('@lib/parser', () => ({
  setContactInXml: jest.fn(
    (xml: string, contact: Parameters<typeof setContactInXml>[1]) =>
      `${xml}<!-- added ${contact.nomContact} / ${contact.melContact} -->`,
  ),
}));

describe('SftpAgentVerseauProcessorService', () => {
  let service: SftpAgentVerseauProcessorService;
  let mockAgentVerseauClient: AgentVerseauClient;
  let mockS3: S3;
  let mockDepotService: DepotService;
  let mockMasaProvider: DeepMocked<MasaProvider>;
  let logger: LoggerService;

  beforeEach(async () => {
    jest.clearAllMocks();
    logger = {
      log: jest.fn(),
      error: jest.fn(),
      warn: jest.fn(),
      debug: jest.fn(),
      verbose: jest.fn(),
      setContext: jest.fn(),
    } as unknown as LoggerService;
    mockAgentVerseauClient = {
      send: jest.fn().mockResolvedValue(undefined),
    };

    mockS3 = {
      download: jest.fn().mockResolvedValue(Buffer.from('<xml></xml>')),
    } as unknown as S3;

    mockDepotService = {
      update: jest.fn().mockResolvedValue({}),
      findDepotByIdWithUser: jest.fn().mockResolvedValue({
        id: 'depot-1',
        path: 'depots/depot-1/file.xml',
        nomOriginalFichier: 'test.xml',
        userId: 'user-1',
        user: { email: 'user@example.com', nom: 'Cerbere', prenom: 'Contact' },
      }),
    } as unknown as DepotService;

    mockMasaProvider = createMock<MasaProvider>();
    mockMasaProvider.findAgentByOrionLogin.mockResolvedValue({
      agCdn: 700,
      principalIdentifiant: 1000,
      intervenantId: 100,
      nom: 'Doe',
      prenom: 'John',
      mail: 'contact-ag@example.com',
    });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SftpAgentVerseauProcessorService,
        { provide: AgentVerseauClient, useValue: mockAgentVerseauClient },
        { provide: S3, useValue: mockS3 },
        { provide: DepotService, useValue: mockDepotService },
        { provide: MasaProvider, useValue: mockMasaProvider },
        {
          provide: LoggerService,
          useValue: logger,
        },
      ],
    }).compile();

    module.useLogger(false);
    service = module.get<SftpAgentVerseauProcessorService>(SftpAgentVerseauProcessorService);
  });

  it('should download, modify XML with user name, and send to SFTP', async () => {
    const depotId = 'depot-1';
    const filePath = 's3/path.xml';
    const originalXml = '<xml></xml>';
    (mockS3.download as jest.Mock).mockResolvedValue(Buffer.from(originalXml));

    await service.process({ depotId, filePath });

    expect(mockDepotService.update).toHaveBeenCalledWith(depotId, {
      status: DepotStatus.EN_COURS_DE_TRAITEMENT,
      step: DepotStep.SFTP_IN_PROGRESS,
      etapeMetier: EtapeMetier.FINALISATION_IMPORT,
    });

    expect(mockDepotService.findDepotByIdWithUser).toHaveBeenCalledWith(depotId);
    expect(mockMasaProvider.findAgentByOrionLogin).toHaveBeenCalledWith('user@example.com');
    expect(setContactInXml).toHaveBeenCalledWith(originalXml, {
      nomContact: 'DOE John',
      melContact: 'contact-ag@example.com',
    });

    const expectedXml = `${originalXml}<!-- added DOE John / contact-ag@example.com -->`;
    expect(mockAgentVerseauClient.send).toHaveBeenNthCalledWith(1, Buffer.from(expectedXml), 'depot-1_test.xml');
    expect(mockAgentVerseauClient.send).toHaveBeenNthCalledWith(2, Buffer.alloc(0), 'depot-1_test.xml.ack');

    expect(mockDepotService.update).toHaveBeenCalledWith(depotId, {
      step: DepotStep.SFTP_COMPLETED,
    });
  });

  it('keeps the original remote filename when the S3 path uses an opaque deposit key', async () => {
    (mockDepotService.findDepotByIdWithUser as jest.Mock).mockResolvedValue({
      id: 'dep_1',
      path: 'depots/dep_1/file.xml',
      nomOriginalFichier: 'données été.xml',
      userId: 'user-1',
      user: { email: 'user@example.com' },
    });

    await service.process({ depotId: 'dep_1', filePath: 'depots/dep_1/file.xml' });

    expect(mockS3.download).toHaveBeenCalledWith('depots/dep_1/file.xml');
    expect(mockAgentVerseauClient.send).toHaveBeenNthCalledWith(1, expect.any(Buffer), 'dep_1_données été.xml');
    expect(mockAgentVerseauClient.send).toHaveBeenNthCalledWith(2, Buffer.alloc(0), 'dep_1_données été.xml.ack');
  });

  it('should fail without sending files if no user is found', async () => {
    const depotId = 'depot-1';
    const filePath = 's3/path.xml';
    const originalXml = '<xml></xml>';
    (mockDepotService.findDepotByIdWithUser as jest.Mock).mockResolvedValue({
      id: 'depot-1',
      path: 'remote/path.xml',
      user: null,
    });
    (mockS3.download as jest.Mock).mockResolvedValue(Buffer.from(originalXml));

    await expect(service.process({ depotId, filePath })).rejects.toThrow(
      'Depot with id depot-1 has no associated user email',
    );

    expect(setContactInXml).not.toHaveBeenCalled();
    expect(mockAgentVerseauClient.send).not.toHaveBeenCalled();
    expect(mockDepotService.update).toHaveBeenCalledWith(depotId, {
      status: DepotStatus.REJETE,
      step: DepotStep.SFTP_FAILED,
    });
  });

  it.each([
    ['missing', null],
    ['without last name', { nom: null, prenom: 'John' }],
    ['without first name', { nom: 'Doe', prenom: null }],
    ['with blank last name', { nom: '  ', prenom: 'John' }],
    ['with blank first name', { nom: 'Doe', prenom: '  ' }],
  ])('should fail without sending files when AG contact is %s', async (_label, contact) => {
    mockMasaProvider.findAgentByOrionLogin.mockResolvedValue(
      contact
        ? {
            ...contact,
            agCdn: 700,
            principalIdentifiant: 1000,
            intervenantId: 100,
            mail: 'contact-ag@example.com',
          }
        : null,
    );

    await expect(service.process({ depotId: 'depot-1', filePath: 's3/path.xml' })).rejects.toThrow(
      'AG contact is missing or incomplete for depot depot-1',
    );

    expect(setContactInXml).not.toHaveBeenCalled();
    expect(mockAgentVerseauClient.send).not.toHaveBeenCalled();
    expect(mockDepotService.update).toHaveBeenCalledWith('depot-1', {
      status: DepotStatus.REJETE,
      step: DepotStep.SFTP_FAILED,
    });
  });

  it.each([null, ''])('sends the file when the AG name is complete even if the email is %j', async (mail) => {
    mockMasaProvider.findAgentByOrionLogin.mockResolvedValue({
      agCdn: 700,
      principalIdentifiant: 1000,
      intervenantId: 100,
      nom: '  Doe  ',
      prenom: '  John  ',
      mail,
    });

    await service.process({ depotId: 'depot-1', filePath: 's3/path.xml' });

    expect(setContactInXml).toHaveBeenCalledWith('<xml></xml>', { nomContact: 'DOE John', melContact: mail });
    expect(mockAgentVerseauClient.send).toHaveBeenCalledTimes(2);
    expect(mockDepotService.update).toHaveBeenCalledWith('depot-1', { step: DepotStep.SFTP_COMPLETED });
  });

  it('should handle errors and update depot status to REJETE', async () => {
    const depotId = 'depot-1';
    const filePath = 's3/path.xml';
    const error = new Error('SFTP Error');
    (mockAgentVerseauClient.send as jest.Mock).mockRejectedValue(error);

    await expect(service.process({ depotId, filePath })).rejects.toThrow('SFTP Error');

    expect(logger.log).toHaveBeenCalledWith('Failed to process file', { depotId, errorMessage: error.message });
    expect(logger.debug).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();

    expect(mockDepotService.update).toHaveBeenCalledWith(depotId, {
      status: DepotStatus.REJETE,
      step: DepotStep.SFTP_FAILED,
    });
  });
});
