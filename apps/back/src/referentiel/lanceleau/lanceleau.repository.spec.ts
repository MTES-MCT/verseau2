/* eslint-disable @typescript-eslint/unbound-method */
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { createMock, DeepMocked } from '@golevelup/ts-jest';
import type { SelectQueryBuilder } from 'typeorm';
import { LanceleauRepository } from './lanceleau.repository';
import { ItvEntity } from './entities/itv.entity';
import { SupEntity } from './entities/sup.entity';
import { FanEntity } from './entities/fan.entity';
import { ParEntity } from './entities/par.entity';
import { UrfEntity } from './entities/urf.entity';
import { OrionCredentialsEntity } from './entities/orionCredentials.entity';
import { OrionRoleForPrincipalEntity } from './entities/orionRoleForPrincipal.entity';
import { AgEntity } from './entities/ag.entity';
import { VSteuSclItvEntity } from './entities/vSteuSclItv.entity';

describe('LanceleauRepository', () => {
  let repository: LanceleauRepository;
  let agQueryBuilder: DeepMocked<SelectQueryBuilder<AgEntity>>;

  beforeEach(async () => {
    agQueryBuilder = createMock<SelectQueryBuilder<AgEntity>>();
    agQueryBuilder.innerJoin.mockReturnThis();
    agQueryBuilder.leftJoin.mockReturnThis();
    agQueryBuilder.where.mockReturnThis();
    agQueryBuilder.select.mockReturnThis();
    agQueryBuilder.limit.mockReturnThis();
    const agRepository = createMock<Repository<AgEntity>>();
    agRepository.createQueryBuilder.mockReturnValue(agQueryBuilder);

    const emptyRepository = {};
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        LanceleauRepository,
        { provide: getRepositoryToken(ItvEntity), useValue: emptyRepository },
        { provide: getRepositoryToken(SupEntity), useValue: emptyRepository },
        { provide: getRepositoryToken(FanEntity), useValue: emptyRepository },
        { provide: getRepositoryToken(ParEntity), useValue: emptyRepository },
        { provide: getRepositoryToken(UrfEntity), useValue: emptyRepository },
        { provide: getRepositoryToken(OrionRoleForPrincipalEntity), useValue: emptyRepository },
        { provide: getRepositoryToken(AgEntity), useValue: agRepository },
        { provide: getRepositoryToken(VSteuSclItvEntity), useValue: emptyRepository },
      ],
    }).compile();

    repository = module.get(LanceleauRepository);
  });

  it('should find an agent by matching the Cerbère email against the Orion login', async () => {
    agQueryBuilder.getRawAndEntities.mockResolvedValue({
      raw: [{ ag_pr_cdn: 1000 }],
      entities: [
        createMock<AgEntity>({
          agCdn: 700,
          itvCdn: 100,
          prCdn: 1000,
          agMailLb: '  contact-ag@example.com  ',
          agNomLb: '  Doe  ',
          agPrenomLb: '  John  ',
        }),
      ],
    });

    await expect(repository.findAgentByOrionLogin('  User@Example.com  ')).resolves.toEqual({
      agCdn: 700,
      intervenantId: 100,
      principalIdentifiant: 1000,
      mail: 'contact-ag@example.com',
      nom: 'Doe',
      prenom: 'John',
    });

    expect(agQueryBuilder.innerJoin).toHaveBeenCalledWith(OrionCredentialsEntity, 'oc', 'ag.pr_cdn = oc.pr_cdn');
    expect(agQueryBuilder.where).toHaveBeenCalledWith('LOWER(TRIM(oc.login_lb)) = LOWER(:orionLogin)', {
      orionLogin: 'User@Example.com',
    });
  });

  it('should return null when no agent matches the Orion login', async () => {
    agQueryBuilder.getRawAndEntities.mockResolvedValue({ raw: [], entities: [] });

    await expect(repository.findAgentByOrionLogin('unknown@example.com')).resolves.toBeNull();
  });

  it('should throw DUPLICATE_LOGIN when joined rows map to the same agent', async () => {
    const row = { ag_pr_cdn: 1000 };
    agQueryBuilder.getRawAndEntities.mockResolvedValue({
      raw: [row, row],
      entities: [createMock<AgEntity>({ prCdn: 1000 })],
    });

    await expect(repository.findAgentByOrionLogin('user@example.com')).rejects.toThrow('DUPLICATE_LOGIN');
  });

  it('should find a SIRET by matching the Cerbère email against the Orion login', async () => {
    agQueryBuilder.getRawMany.mockResolvedValue([{ itvRfa: '12345678901234' }]);

    await expect(repository.findSiretByEmail('  User@Example.com  ')).resolves.toBe('12345678901234');

    expect(agQueryBuilder.leftJoin).toHaveBeenCalledWith(ItvEntity, 'itv', 'itv.itv_cdn = ag.itv_cdn');
    expect(agQueryBuilder.where).toHaveBeenCalledWith('LOWER(TRIM(oc.login_lb)) = LOWER(:orionLogin)', {
      orionLogin: 'User@Example.com',
    });
  });

  it('should return null when no SIRET matches the Cerbère email', async () => {
    agQueryBuilder.getRawMany.mockResolvedValue([]);

    await expect(repository.findSiretByEmail('unknown@example.com')).resolves.toBeNull();
  });

  it.each([null, '', '  '])('normalizes empty AG contact fields (%j) without hiding the agent', async (value) => {
    agQueryBuilder.getRawAndEntities.mockResolvedValue({
      raw: [{ ag_pr_cdn: 1000 }],
      entities: [
        createMock<AgEntity>({
          agCdn: 700,
          itvCdn: 100,
          prCdn: 1000,
          agMailLb: value,
          agNomLb: value,
          agPrenomLb: value,
        }),
      ],
    });

    await expect(repository.findAgentByOrionLogin('user@example.com')).resolves.toEqual({
      agCdn: 700,
      intervenantId: 100,
      principalIdentifiant: 1000,
      mail: null,
      nom: null,
      prenom: null,
    });
  });
});
