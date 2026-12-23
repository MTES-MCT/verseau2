import { ControleName, ControleType, ErrorCode } from '@lib/dossier';
import { ControleLimitError, ControleMapper } from './controle.mapper';

describe('ControleMapper resource limits', () => {
  const map = (count: number, param: string) =>
    new ControleMapper().mapControlesIndividuelsToCreateControleModel('dep_1', ControleType.CONTROLE_V1, [
      {
        name: ControleName.CTL002,
        errors: Array.from({ length: count }, () => ({ code: ErrorCode.E2_005, params: [param] })),
      },
    ]);

  it('accepts the boundary and rejects excess results without dropping failures', () => {
    expect(map(2_000, 'code')).toHaveLength(2_000);
    expect(() => map(2_001, 'code')).toThrow(ControleLimitError);
    expect(() => map(101, 'x'.repeat(1000))).toThrow(ControleLimitError);
  });
});
