import { act, renderHook } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as api from '../api/depot';
import { triggerFileDownload } from '../helper/fileDownload';
import { useRapportAndXmlDownload } from './useRapportAndXmlDownload';

vi.mock('../api/depot', () => ({
  downloadRapport: vi.fn(),
  downloadXml: vi.fn(),
  downloadAdminRapport: vi.fn(),
  downloadAdminXml: vi.fn(),
}));
vi.mock('../helper/fileDownload', () => ({ triggerFileDownload: vi.fn() }));

describe('XML download fail-closed UI guard', () => {
  beforeEach(() => vi.clearAllMocks());
  it.each([false, true])('requires download availability even when called directly (admin=%s)', async (admin) => {
    const { result } = renderHook(() => useRapportAndXmlDownload(admin));
    for (const available of [undefined, false]) {
      await act(async () => result.current.handleDownloadXml('dep_1', 'original.xml', available));
      expect(result.current.downloadError).toContain('antivirus non validé');
    }
    expect(api.downloadXml).not.toHaveBeenCalled();
    expect(api.downloadAdminXml).not.toHaveBeenCalled();
    expect(triggerFileDownload).not.toHaveBeenCalled();
  });
  it.each([false, true])('routes an available download to the appropriate endpoint (admin=%s)', async (admin) => {
    const blob = new Blob(['<xml/>']);
    vi.mocked(api.downloadXml).mockResolvedValue(blob);
    vi.mocked(api.downloadAdminXml).mockResolvedValue(blob);
    const { result } = renderHook(() => useRapportAndXmlDownload(admin));
    await act(async () => result.current.handleDownloadXml('dep_1', 'original.xml', true));
    expect(admin ? api.downloadAdminXml : api.downloadXml).toHaveBeenCalledWith('dep_1');
    expect(triggerFileDownload).toHaveBeenCalledWith(blob, 'original.xml');
  });
});
