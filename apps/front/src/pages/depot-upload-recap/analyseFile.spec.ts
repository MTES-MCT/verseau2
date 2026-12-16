// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { analyseFile } from './analyseFile';

it('preserves UTF-8 across chunks and reports consumed bytes before returning the review', async () => {
  const start = '<FctAssain><Scenario><CodeScenario>FCT_ASSAIN</CodeScenario><VersionScenario>4</VersionScenario>';
  const sender = '<Emetteur><NomIntervenant>';
  const padding = ' '.repeat(256 * 1024 - start.length - sender.length - 1);
  const xml = `${start}${padding}${sender}Émetteur</NomIntervenant></Emetteur></Scenario>
    <OuvrageDepollution><CdOuvrageDepollution>123</CdOuvrageDepollution>
      <PointMesure><Prlvt><Analyse><Parametre><CdParametre>1098</CdParametre></Parametre></Analyse></Prlvt></PointMesure>
    </OuvrageDepollution>${' '.repeat(256 * 1024)}</FctAssain>`;
  const file = new File([xml], 'test.xml');
  const progress: number[] = [];
  const result = await analyseFile(file, (percent) => progress.push(percent));
  expect(progress).toEqual([49, 99, 100]);
  expect(result).toMatchObject({
    scenario: { emetteur: { nomIntervenant: 'Émetteur' } },
    cdOuvrageDepollutionList: ['123'],
    totalAnalyses: 1,
    params: ['1098'],
    isFluxQualifie: true,
  });
});

it('rejects truncated XML without reporting completion', async () => {
  const progress = vi.fn();
  await expect(analyseFile(new File(['<FctAssain>'], 'bad.xml'), progress)).rejects.toThrow();
  expect(progress).not.toHaveBeenCalledWith(100);
});
