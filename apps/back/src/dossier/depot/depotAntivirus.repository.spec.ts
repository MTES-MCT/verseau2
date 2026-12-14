/* eslint-disable @typescript-eslint/unbound-method */
import { createMock } from '@golevelup/ts-jest';
import { DataSource, EntityManager } from 'typeorm';
import { AntivirusStatus, DepotStatus, DepotStep } from '@lib/dossier';
import { QueueName, type Queue } from '@queue/queue';
import { DepotEntity } from './depot.entity';
import { AntivirusAnalysisEntity } from './antivirusAnalysis.entity';
import { DepotAntivirusRepository } from './depotAntivirus.repository';
import { DepotError } from './depotError';
import { mapDepotEntityToModel, mapDepotEntityToDepotDto } from './depot.mapper';

describe('DepotAntivirusRepository', () => {
  const filePath = 'processing/frozen.xml';
  const depotId = 'dep_test';
  const job = { depotId, filePath };
  const clean = { filePath, status: AntivirusStatus.CLEAN, retryable: false };

  function setup() {
    const manager = createMock<EntityManager>();
    const dataSource = createMock<DataSource>();
    dataSource.transaction.mockImplementation(async (...args) => {
      const operation = args.find((arg) => typeof arg === 'function');
      if (typeof operation !== 'function') {
        throw new Error('Expected transaction callback');
      }
      return operation(manager);
    });
    const depot = Object.assign(new DepotEntity(), {
      id: depotId,
      path: filePath,
      status: DepotStatus.EN_COURS_DE_TRAITEMENT,
      step: DepotStep.PENDING,
    });
    manager.findOne.mockResolvedValueOnce(depot).mockResolvedValue(null);
    const queue = createMock<Queue>();
    queue.send.mockResolvedValue('job-id');
    const repository = new DepotAntivirusRepository(dataSource, queue);
    return { repository, manager, depot, queue };
  }

  it('normalizes missing evidence as pending in the model and public DTO', () => {
    const { depot } = setup();
    for (const value of [undefined, null]) {
      depot.antivirusAnalysis = value;
      const model = mapDepotEntityToModel(depot);
      expect(model.antivirusAnalysis).toMatchObject({ status: 'pending', filePath: null });
      expect(mapDepotEntityToDepotDto(model).antivirusStatus).toBe('pending');
    }
  });

  it('locks the parent before loading evidence and uses the same transaction for the first save and job', async () => {
    const { repository, manager, queue } = setup();
    manager.query.mockResolvedValue([{ id: 'job-id' }]);
    queue.send.mockImplementation(async (_name, _data, options) => {
      await expect(options?.db?.executeSql('SELECT $1', ['value'])).resolves.toEqual({ rows: [{ id: 'job-id' }] });
      return 'job-id';
    });
    await repository.withLockedDepot(depotId, async ({ depot, saveAnalysis, send }) => {
      expect(depot.antivirusAnalysis?.status).toBe(AntivirusStatus.PENDING);
      await saveAnalysis(clean);
      await send(QueueName.process_file, job);
    });
    expect(manager.findOne).toHaveBeenNthCalledWith(1, DepotEntity, {
      where: { id: depotId },
      lock: { mode: 'pessimistic_write' },
    });
    expect(manager.findOne).toHaveBeenNthCalledWith(2, AntivirusAnalysisEntity, { where: { depotId } });
    expect(manager.save.mock.calls[0][0]).toBeInstanceOf(AntivirusAnalysisEntity);
    expect(manager.save.mock.calls[0][0]).toMatchObject({ depotId, ...clean });
    expect(manager.query).toHaveBeenCalledWith('SELECT $1', ['value']);
  });

  it('updates the existing analysis without losing its primary key', async () => {
    const { repository, manager } = setup();
    const previous = Object.assign(new AntivirusAnalysisEntity(), {
      id: 'av_existing',
      depotId,
      filePath,
      status: AntivirusStatus.ERROR,
      retryable: true,
    });
    manager.findOne.mockResolvedValueOnce(previous);
    await repository.withLockedDepot(depotId, async ({ depot, saveAnalysis }) => {
      expect(depot.antivirusAnalysis?.status).toBe(AntivirusStatus.ERROR);
      await saveAnalysis(clean);
    });
    expect(manager.save.mock.calls[0][0]).toMatchObject({ id: 'av_existing', depotId, ...clean });
  });

  it('records the rejection and step history on the locked depot', async () => {
    const { repository, manager, depot } = setup();
    await repository.withLockedDepot(depotId, ({ rejectDepot }) => rejectDepot(DepotError.ANTIVIRUS_REJECTED));
    expect(manager.save).toHaveBeenCalledWith(depot);
    expect(depot).toMatchObject({
      status: DepotStatus.REJETE,
      step: DepotStep.CONTROLE_FAILED,
      stepHistory: [DepotStep.CONTROLE_FAILED],
      error: DepotError.ANTIVIRUS_REJECTED,
    });
  });

  it('skips the operation when the depot no longer exists', async () => {
    const { repository, manager } = setup();
    manager.findOne.mockReset().mockResolvedValue(null);
    const operation = jest.fn();
    await repository.withLockedDepot(depotId, operation);
    expect(operation).not.toHaveBeenCalled();
  });

  it('aborts the transaction when no job was published', async () => {
    const { repository, queue } = setup();
    queue.send.mockResolvedValueOnce(null);
    await expect(repository.withLockedDepot(depotId, ({ send }) => send(QueueName.process_file, job))).rejects.toThrow(
      'Failed to enqueue process_file',
    );
  });
});
